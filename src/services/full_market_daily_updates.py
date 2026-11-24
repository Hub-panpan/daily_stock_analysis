"""Completed-session incremental refresh for locally stored A-share daily bars."""
from __future__ import annotations

import json
import logging
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

from data_provider.yfinance_fetcher import YfinanceFetcher
from src.config import get_config
from src.core.trading_calendar import get_effective_trading_date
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
    prefixes = ("600", "601", "603", "605", "000", "001", "002", "300", "301", "688")
    for row in payload["data"]:
        code = str(row[code_idx]).zfill(6)
        if code.startswith(prefixes) and float(row[amount_idx] or 0) > 0:
            identity = db._derive_canonical_id(code)
            if identity:
                identities.add(identity)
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


def _fetch_symbol(item: tuple[str, str, date], *, target: date, interval: float):
    canonical_id, code, latest_date = item
    provider = YfinanceFetcher()
    for attempt in range(2):
        _wait_for_request_slot(interval)
        try:
            frame = provider.get_daily_data(
                code,
                start_date=str(latest_date - timedelta(days=5)),
                end_date=str(target),
            )
            if frame is not None and not frame.empty and str(frame["date"].max())[:10] == str(target):
                return item, frame, provider.name, None
            reason = "missing_latest_bar"
        except Exception as exc:  # noqa: BLE001 - one symbol must not abort the market batch.
            reason = type(exc).__name__
        time.sleep(1 + attempt)
    return item, None, provider.name, reason


def refresh_full_market_daily(db=None, *, target: date | None = None) -> dict[str, Any]:
    """Incrementally update every locally seeded A-share to the completed session."""
    if not _RUN_LOCK.acquire(blocking=False):
        return {"status": "running"}
    try:
        db = db or DatabaseManager.get_instance()
        config = get_config()
        target = target or get_effective_trading_date("cn")
        items = _stale_symbols(db, target)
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
                pool.submit(_fetch_symbol, item, target=target, interval=interval): item
                for item in items
            }
            for completed, future in enumerate(as_completed(pending), start=1):
                (canonical_id, code, _), frame, provider, error = future.result()
                if frame is None:
                    failures[error or "unknown"] += 1
                else:
                    inserted += db.save_daily_data(
                        frame,
                        code,
                        data_source=provider,
                        canonical_id=canonical_id,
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
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    def claim(session):
        state = session.get(IndexBoardUpdateState, STATE_KEY)
        if not force and state:
            if state.completed_target and state.completed_target >= target:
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
        result = refresh_full_market_daily(db, target=target)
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
