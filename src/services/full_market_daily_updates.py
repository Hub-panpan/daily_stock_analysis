"""Completed-session refresh for the A-share universe and persisted watchlist."""
from __future__ import annotations

import copy
import json
import math
import logging
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

import pandas as pd

from data_provider import DataFetcherManager
from data_provider.yfinance_fetcher import YfinanceFetcher
from src.config import get_config
from src.core.trading_calendar import (
    MarketPhase, get_effective_trading_date, get_market_for_stock, infer_market_phase,
)
from src.services.stock_list_parser import ParseStatus, parse_analysis_target
from src.storage import DatabaseManager, IndexBoardUpdateState, StockDaily

logger = logging.getLogger(__name__)

STATE_KEY = "full_market_daily"
_RUN_LOCK = threading.Lock()
_REQUEST_LOCK = threading.Lock()
_NEXT_REQUEST_AT = 0.0


def _candidate_identities(db: DatabaseManager) -> set[str]:
    """Read the same liquid A-share universe used by the screening snapshot."""
    path = Path("data/screening/snapshot.last_good.json")
    if not path.exists():
        logger.warning("Full-market daily update skipped: screening snapshot missing")
        return set()
    payload = json.loads(path.read_text(encoding="utf-8"))["frame"]
    columns = payload["columns"]
    code_idx = columns.index("code")
    amount_idx = columns.index("amount")
    identities: set[str] = set()
    for row in payload["data"]:
        code = str(row[code_idx]).zfill(6)
        parsed = parse_analysis_target(code)
        if (parsed.asset_type == ParseStatus.STOCK and parsed.exchange in {"SH", "SZ", "BJ"}
                and float(row[amount_idx] or 0) > 0):
            identities.add(parsed.canonical_id)
    return identities


def _stale_symbols(db: DatabaseManager, target: date) -> list[tuple[str, str, date]]:
    identities = _candidate_identities(db)
    if not identities:
        return []
    with db.get_session() as session:
        latest = (
            select(StockDaily.canonical_id, func.max(StockDaily.date).label("latest"))
            .where(StockDaily.canonical_id.in_(identities))
            .group_by(StockDaily.canonical_id)
            .subquery()
        )
        rows = session.execute(
            select(StockDaily.canonical_id, StockDaily.code, latest.c.latest)
            .join(
                latest,
                (latest.c.canonical_id == StockDaily.canonical_id)
                & (latest.c.latest == StockDaily.date),
            )
            .where(latest.c.latest < target)
            .order_by(StockDaily.canonical_id)
        ).all()
    # A defensive de-duplication for databases that contain duplicate latest rows.
    return list({row[0]: (row[0], row[1], row[2]) for row in rows}.values())


def _wait_for_request_slot(interval_seconds: float) -> None:
    global _NEXT_REQUEST_AT
    while True:
        with _REQUEST_LOCK:
            delay = _NEXT_REQUEST_AT - time.monotonic()
            if delay <= 0:
                _NEXT_REQUEST_AT = time.monotonic() + interval_seconds
                return
        time.sleep(min(1.0, delay))


@dataclass(frozen=True)
class DailyUpdateItem:
    canonical_id: str
    code: str
    latest: date
    target: date
    watchlist: bool = False
    error: str | None = None


def _prepare_items(db, config, target):
    # Freeze the persisted watchlist once; never mutate the shared Config object.
    config = copy.copy(config)
    config.refresh_stock_list()
    now = datetime.now(timezone.utc)
    cn_target = min(target, get_effective_trading_date("cn", current_time=now))
    items = {
        identity: DailyUpdateItem(identity, code, latest, cn_target)
        for identity, code, latest in _stale_symbols(db, cn_target)
    }
    targets = {}
    with db.get_session() as session:
        for code in config.stock_list:
            parsed = parse_analysis_target(code)
            if parsed.asset_type == ParseStatus.UNSUPPORTED:
                items[code] = DailyUpdateItem(
                    code, code, target - timedelta(days=120), target, True, "unsupported_target",
                )
                continue
            identity = parsed.canonical_id
            market = ({"SH": "cn", "SZ": "cn", "BJ": "cn", "HK": "hk", "US": "us"}
                      .get(parsed.exchange) or get_market_for_stock(code))
            if market not in targets:
                phase = infer_market_phase(market, current_time=now)
                targets[market] = (
                    (cn_target if market == "cn" else
                     get_effective_trading_date(market, current_time=now)),
                    "calendar_unavailable" if phase == MarketPhase.UNKNOWN else None,
                )
            completed, error = targets[market]
            # Check the actual target bar, not only MAX(date): a partial/future
            # bar must not hide a missing completed session or be used as close.
            close = session.scalar(select(StockDaily.close).where(
                StockDaily.canonical_id == identity, StockDaily.date == completed,
                StockDaily.close > 0,
            ).limit(1))
            if close is not None and math.isfinite(close) and not error:
                items.pop(identity, None)
                continue
            latest = session.scalar(select(func.max(StockDaily.date)).where(
                StockDaily.canonical_id == identity, StockDaily.date < completed,
            )) or completed - timedelta(days=120)
            items[identity] = DailyUpdateItem(identity, code, latest, completed, True, error)
    return list(items.values())


def _fetch_symbol(item: DailyUpdateItem, *, interval: float):
    if item.error:
        logger.warning("Daily update skipped code=%s reason=%s", item.code, item.error)
        return item, None, "", item.error
    provider = DataFetcherManager() if item.watchlist else YfinanceFetcher()
    source = ""
    for attempt in range(2):
        _wait_for_request_slot(interval)
        try:
            # Use the parser's exchange for the bulk Yahoo path as well: bare
            # 605xxx / 003xxx must not fall through provider-specific guesses.
            code = item.code
            if not item.watchlist:
                parsed = parse_analysis_target(code)
                suffix = {"SH": "SS", "SZ": "SZ", "BJ": "BJ"}[parsed.exchange]
                code = f"{parsed.normalized_code or code.split('.')[0]}.{suffix}"
            result = provider.get_daily_data(
                code, start_date=str(item.latest - timedelta(days=5)), end_date=str(item.target),
            )
            if item.watchlist:
                frame, source = result
            else:
                frame, source = result, provider.name
            if frame is not None and not frame.empty:
                dates = pd.to_datetime(frame["date"]).dt.date
                frame = frame.loc[dates <= item.target].copy()
                completed = frame.loc[pd.to_datetime(frame["date"]).dt.date == item.target, "close"]
                if any(pd.notna(value) and math.isfinite(float(value)) and float(value) > 0
                       for value in completed):
                    return item, frame, source, None
            reason = "missing_latest_bar"
        except Exception as exc:  # noqa: BLE001 - isolate individual symbols.
            reason = type(exc).__name__
        time.sleep(1 + attempt)
    logger.warning("Daily update failed code=%s target=%s reason=%s", item.code, item.target, reason)
    return item, None, source, reason


def refresh_full_market_daily(db=None, *, target: date | None = None, _items=None) -> dict[str, Any]:
    """Incrementally update every locally seeded A-share to the completed session."""
    if not _RUN_LOCK.acquire(blocking=False):
        return {"status": "running"}
    try:
        db = db or DatabaseManager.get_instance()
        config = get_config()
        target = target or get_effective_trading_date("cn")
        items = _prepare_items(db, config, target) if _items is None else _items
        if not items:
            return {"status": "current", "target": str(target), "total": 0, "updated": 0, "failed": 0}

        workers = max(1, min(3, int(getattr(config, "full_market_daily_update_workers", 3))))
        interval = max(0.2, float(getattr(config, "full_market_daily_request_interval_seconds", 0.65)))
        started = time.monotonic()
        updated = 0
        inserted = 0
        failures: Counter[str] = Counter()
        logger.info("[FullMarketDaily] target=%s stale=%d workers=%d", target, len(items), workers)
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="full-market-daily") as pool:
            pending = {
                pool.submit(_fetch_symbol, item, interval=interval): item
                for item in items
            }
            for completed, future in enumerate(as_completed(pending), start=1):
                item, frame, provider, error = future.result()
                if frame is None:
                    failures[error or "unknown"] += 1
                else:
                    inserted += db.save_daily_data(
                        frame,
                        item.code,
                        data_source=provider,
                        canonical_id=item.canonical_id,
                    )
                    updated += 1
                if completed % 250 == 0:
                    logger.info(
                        "[FullMarketDaily] progress=%d/%d updated=%d failed=%d",
                        completed,
                        len(items),
                        updated,
                        sum(failures.values()),
                    )
        result = {
            "status": "completed",
            "target": str(target),
            "total": len(items),
            "updated": updated,
            "inserted": inserted,
            "failed": sum(failures.values()),
            "failures": dict(failures),
            "elapsed_seconds": round(time.monotonic() - started, 1),
        }
        logger.info("[FullMarketDaily] completed result=%s", result)
        return result
    finally:
        _RUN_LOCK.release()


def ensure_full_market_daily_current(db=None, *, target: date | None = None, force=False) -> dict[str, Any]:
    """Claim and run one full-market update per completed trading session."""
    db = db or DatabaseManager.get_instance()
    target = target or get_effective_trading_date("cn")
    items = _prepare_items(db, get_config(), target)
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    def claim(session):
        state = session.get(IndexBoardUpdateState, STATE_KEY)
        if not force and state:
            if state.completed_target and state.completed_target >= target and not items:
                return {"status": "current", "target": str(target), "error": state.error}
            if state.last_attempt and now - state.last_attempt < timedelta(minutes=30):
                return {"status": "retry_later", "target": str(target), "error": state.error}
        state = state or IndexBoardUpdateState(key=STATE_KEY)
        state.last_attempt = now
        session.add(state)
        return None

    skipped = db._run_write_transaction("claim full-market daily refresh", claim)
    if skipped:
        return skipped
    try:
        result = refresh_full_market_daily(db, target=target, _items=items)
        error = None if not result.get("failed") else f"{result['failed']} symbols failed"
    except Exception as exc:
        logger.exception("Full-market daily update failed")
        result = {"status": "failed", "target": str(target), "error": type(exc).__name__}
        error = str(exc)[:300]

    def finish(session):
        state = session.get(IndexBoardUpdateState, STATE_KEY)
        if result.get("status") == "current" or (
            result.get("status") == "completed" and not result.get("failed")
        ):
            state.completed_target = target
        state.error = error

    db._run_write_transaction("record full-market daily refresh", finish)
    return result
