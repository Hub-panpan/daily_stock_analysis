"""Completed-session refresh for the A-share universe and persisted watchlist."""
from __future__ import annotations

import copy
import json
import math
import logging
import re
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, or_, select

import pandas as pd
import requests

from data_provider.baostock_fetcher import BaostockFetcher
from data_provider.efinance_fetcher import EfinanceFetcher

from data_provider import DataFetcherManager
from data_provider.base import ETF_PREFIXES, _is_etf_code
from data_provider.yfinance_fetcher import YfinanceFetcher
from data_provider.tencent_fetcher import TencentFetcher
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
    with db.get_session() as session:
        # Include seeded ETFs even when absent from the liquid stock snapshot.
        etf_ranges = []
        for prefix in ETF_PREFIXES:
            start = ("sh" if prefix.startswith("5") else "sz") + prefix
            etf_ranges.append(StockDaily.canonical_id.between(start.ljust(8, "0"), start.ljust(8, "9")))
        identities.update(session.scalars(
            select(StockDaily.canonical_id).where(or_(*etf_ranges)).distinct()
        ))
        if not identities:
            return []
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
    unseeded: bool = False


def _prepare_items(db, config, target):
    # Freeze the persisted watchlist once; never mutate the shared Config object.
    config = copy.copy(config)
    config.refresh_stock_list()
    now = datetime.now(timezone.utc)
    cn_target = min(target, get_effective_trading_date("cn", current_time=now))
    calendar_ok = infer_market_phase("cn", current_time=now) != MarketPhase.UNKNOWN
    items = {
        identity: DailyUpdateItem(identity, code, latest, cn_target)
        for identity, code, latest in (_stale_symbols(db, cn_target) if calendar_ok else [])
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
            ))
            items[identity] = DailyUpdateItem(
                identity, code, latest or completed - timedelta(days=120), completed, True, error,
                unseeded=latest is None,
            )
    return list(items.values())


def _sina_closes(symbols, target):
    response = requests.get(
        "https://hq.sinajs.cn/list=" + ",".join(symbols),
        headers={"Referer": "https://finance.sina.com.cn/"}, timeout=8,
    )
    response.raise_for_status()
    quotes = {}
    matches = re.findall(r'var hq_str_([a-z]{2}[0-9]{6})="([^"]+)"',
                         response.content.decode("gb18030", "replace"))
    counts = Counter(identity for identity, _ in matches)
    for identity, raw in matches:
        if counts[identity] != 1:
            continue
        fields = raw.split(",")
        if identity not in symbols or len(fields) < 32 or fields[30] != str(target):
            continue
        try:
            stamp = datetime.strptime(fields[31], "%H:%M:%S")
            if stamp.hour < 15:
                continue
            opening, prev, close, high, low, volume, amount = (
                float(fields[i]) for i in (1, 2, 3, 4, 5, 8, 9)
            )
        except ValueError:
            continue
        row = dict(date=target, open=opening, high=high, low=low, close=close, volume=volume, amount=amount)
        if (_valid_daily_bar(row) and volume > 0 and amount > 0 and math.isfinite(amount)
                and prev > 0 and math.isfinite(prev)):
            row["pct_chg"] = round((close / prev - 1) * 100, 4)
            quotes[identity] = (prev, row)
    return quotes


def _save_sina_closes(db, items, target, interval):
    """Only use a snapshot for a single missing session with a matching prior close."""
    from src.core.trading_calendar import get_trading_dates

    calendar = get_trading_dates("cn", target - timedelta(days=20), target)
    if calendar is None or len(calendar) < 2 or calendar[-1].date() != target:
        return set()
    previous = calendar[-2].date()
    eligible = {i.canonical_id: i for i in items if not i.error and i.target == target
                and i.latest == previous and i.canonical_id.startswith(("sh", "sz", "bj"))}
    if not eligible:
        return set()
    history = {}
    with db.get_session() as session:
        rows = session.execute(select(StockDaily.canonical_id, StockDaily.date, StockDaily.close,
                                      StockDaily.volume).where(
            StockDaily.date.between(target - timedelta(days=50), previous),
        ).order_by(StockDaily.date, StockDaily.updated_at, StockDaily.id))
        for row in rows:
            if row.canonical_id in eligible:
                history.setdefault(row.canonical_id, {})[row.date] = row
    saved = set()
    symbols = list(eligible)
    for offset in range(0, len(symbols), 100):
        _wait_for_request_slot(interval)
        try:
            quotes = _sina_closes(symbols[offset:offset + 100], target)
        except requests.RequestException as exc:
            logger.warning("Sina close batch failed type=%s", type(exc).__name__)
            continue
        for identity, (prev, row) in quotes.items():
            prior = list(history.get(identity, {}).values())
            if (not prior or prior[-1].date != previous
                    or not math.isclose(prior[-1].close or 0, prev, abs_tol=.00049)):
                continue
            closes = [r.close for r in prior if r.close] + [row["close"]]
            for n in (5, 10, 20):
                row[f"ma{n}"] = round(sum(closes[-n:]) / len(closes[-n:]), 2)
            volumes = [r.volume for r in prior[-5:] if r.volume is not None]
            row["volume_ratio"] = round(row["volume"] * len(volumes) / sum(volumes), 2) if sum(volumes) else 1.
            if db.save_daily_data(pd.DataFrame([row]), eligible[identity].code, data_source="SinaClose",
                                  canonical_id=identity, insert_only=True):
                saved.add(identity)
    return saved


class _SinaDaily:
    name = "SinaDaily"

    def get_daily_data(self, code, *, start_date, end_date):
        from src.services.screening.daily import _fetch_daily_sina

        start = date.fromisoformat(start_date)
        count = max(35, (date.today() - start).days + 1)
        frame = _fetch_daily_sina(code, lookback_days=count)
        frame["pct_chg"] = frame["close"].pct_change(fill_method=None) * 100
        for n in (5, 10, 20):
            frame[f"ma{n}"] = frame["close"].rolling(n, min_periods=1).mean().round(2)
        avg = frame["volume"].rolling(5, min_periods=1).mean().shift(1)
        frame["volume_ratio"] = (frame["volume"] / avg.where(avg > 0)).fillna(1).round(2)
        return frame.loc[frame["date"].between(start_date, end_date)]


def _fetch_symbol(item: DailyUpdateItem, *, interval: float, db=None):
    if item.error:
        logger.warning("Daily update skipped code=%s reason=%s", item.code, item.error)
        return item, None, "", item.error
    source = ""
    mainland = item.canonical_id.startswith(("sh", "sz", "bj"))
    managed = not mainland or item.unseeded
    providers = ((DataFetcherManager, DataFetcherManager) if managed else
                 (_SinaDaily, EfinanceFetcher, BaostockFetcher, TencentFetcher, YfinanceFetcher))
    for factory in providers:
        _wait_for_request_slot(interval)
        try:
            provider = factory()
            code = item.code if managed else item.canonical_id[2:]
            if factory is YfinanceFetcher:
                suffix = {"sh": "SS", "sz": "SZ", "bj": "BJ"}[item.canonical_id[:2]]
                code = f"{code}.{suffix}"
            result = provider.get_daily_data(
                code, start_date=str(item.latest - timedelta(days=5)), end_date=str(item.target),
            )
            if managed:
                frame, source = result
            else:
                frame, source = result, provider.name
            if frame is not None and not frame.empty:
                dates = pd.to_datetime(frame["date"]).dt.date
                frame = frame.loc[dates <= item.target].copy()
                if mainland:
                    frame = _quality_checked_frame(frame)
                    frame = frame.loc[frame["volume"] > 0]
                    if (factory is YfinanceFetcher or source == "YfinanceFetcher") and item.canonical_id.startswith("sz"):
                        ordered = frame.sort_values("date")
                        if len(ordered) < 2 or math.isclose(
                            ordered.iloc[-1]["open"], ordered.iloc[-2]["open"], abs_tol=.00049,
                        ):
                            reason = "unconfirmed_yahoo_open"
                            continue
                completed = frame.loc[pd.to_datetime(frame["date"]).dt.date == item.target, "close"]
                if any(pd.notna(value) and math.isfinite(float(value)) and float(value) > 0
                       for value in completed):
                    if db is not None and mainland and not item.unseeded:
                        if not _anchor_matches(db, item.canonical_id, frame, item.latest + timedelta(days=1)):
                            reason = "adjustment_mismatch"
                            continue
                        frame = frame.loc[pd.to_datetime(frame["date"]).dt.date > item.latest]
                    return item, frame, source, None
            reason = "missing_latest_bar"
        except Exception as exc:  # noqa: BLE001 - isolate individual symbols.
            reason = type(exc).__name__
            logger.debug("Daily provider failed code=%s provider=%s type=%s", item.code, factory, reason)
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
        saved = _save_sina_closes(db, items, target, interval)
        updated = inserted = len(saved)
        failures: Counter[str] = Counter()
        logger.info("[FullMarketDaily] target=%s stale=%d workers=%d", target, len(items), workers)
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="full-market-daily") as pool:
            pending = {
                pool.submit(_fetch_symbol, item, interval=interval, db=db): item
                for item in items if item.canonical_id not in saved
            }
            for completed, future in enumerate(as_completed(pending), start=1):
                try:
                    item, frame, provider, error = future.result()
                except Exception as exc:
                    failures[type(exc).__name__] += 1
                    logger.warning("Daily fetch failed code=%s type=%s", pending[future].code, type(exc).__name__)
                    continue
                if frame is None:
                    failures[error or "unknown"] += 1
                else:
                    inserted += db.save_daily_data(
                        frame,
                        item.code,
                        data_source=provider,
                        canonical_id=item.canonical_id,
                        insert_only=not item.watchlist or item.canonical_id.startswith(("sh", "sz", "bj")),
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
        attempt = session.get(IndexBoardUpdateState, "daily_attempt")
        if not force and state:
            if state.completed_target and state.completed_target >= target and not items and not state.error:
                return {"status": "current", "target": str(target), "error": state.error}
            if (attempt and attempt.completed_target == target and state.last_attempt
                    and now - state.last_attempt < timedelta(minutes=30)):
                return {"status": "retry_later", "target": str(target), "error": state.error}
        attempt = attempt or IndexBoardUpdateState(key="daily_attempt")
        attempt.completed_target = target
        session.add(attempt)
        state = state or IndexBoardUpdateState(key=STATE_KEY)
        state.last_attempt = now
        session.add(state)
        return None

    skipped = db._run_write_transaction("claim full-market daily refresh", claim)
    if skipped:
        return skipped
    try:
        started = time.monotonic()
        result = refresh_full_market_daily(db, target=target, _items=items)
        if result["status"] == "running":
            return result
        quality = _maintain_recent_sessions(db, target, items)
        result["quality"] = quality
        result["elapsed_seconds"] = round(time.monotonic() - started, 1)
        if quality["inserted"] or quality["corrected"] or quality["pending"]:
            result["status"] = "completed"
        error = None
        if result.get("failed") or quality["pending"]:
            error = f"{result['failed']} symbols failed; {quality['pending']} require review"
    except Exception as exc:
        logger.exception("Full-market daily update failed")
        result = {"status": "failed", "target": str(target), "error": type(exc).__name__}
        error = str(exc)[:300]

    def finish(session):
        state = session.get(IndexBoardUpdateState, STATE_KEY)
        state.last_attempt = datetime.now(timezone.utc).replace(tzinfo=None)
        if result.get("status") in {"current", "completed"} and not error:
            state.completed_target = target
        state.error = error

    db._run_write_transaction("record full-market daily refresh", finish)
    return result


def _valid_daily_bar(row):
    try:
        prices = [float(row[key]) for key in ("open", "high", "low", "close")]
        volume = float(row["volume"])
    except (TypeError, ValueError, KeyError):
        return False
    opening, high, low, close = prices
    return (all(math.isfinite(value) and value > 0 for value in prices)
            and low <= min(opening, close) <= max(opening, close) <= high
            and math.isfinite(volume) and volume >= 0)


def _quality_checked_frame(frame):
    dates = pd.to_datetime(frame["date"]).dt.date
    unique = frame.loc[~dates.duplicated(keep=False)]
    return unique.loc[[_valid_daily_bar(row) for row in unique.to_dict("records")]]


def daily_quality(db=None, *, code=None, target=None):
    """Review recent sessions for locally observed mainland symbols."""
    from src.core.trading_calendar import get_trading_dates

    db = db or DatabaseManager.get_instance()
    now = datetime.now(timezone.utc)
    end = get_effective_trading_date("cn", current_time=now)
    if target is not None:
        end = min(end, target)
    calendar = get_trading_dates("cn", end - timedelta(days=30), end)
    if (calendar is None or len(calendar) < 5 or calendar[-1].date() != end
            or infer_market_phase("cn", current_time=now) == MarketPhase.UNKNOWN):
        raise ValueError("calendar_unavailable")
    days = [day.date() for day in calendar[-5:]]
    query = select(StockDaily.code, StockDaily.canonical_id, StockDaily.date, StockDaily.open,
                   StockDaily.high, StockDaily.low, StockDaily.close, StockDaily.volume).where(
        StockDaily.date.between(end - timedelta(days=30), end))
    if code:
        query = query.where(StockDaily.canonical_id == parse_analysis_target(code).canonical_id)
    by_code = {}
    with db.get_session() as session:
        for row in session.execute(query).mappings():
            identity = row["canonical_id"] or ""
            symbol = identity[2:]
            if (identity[:2] not in {"sh", "sz", "bj"} or len(symbol) != 6 or not symbol.isdigit()
                    or row["code"] not in {symbol, symbol + "." + identity[:2].upper()}):
                continue
            history = by_code.setdefault(symbol, {})
            history[row["date"]] = history.get(row["date"], True) and _valid_daily_bar(row)
    totals = {"stock": 0, "etf": 0}
    issues = []
    for symbol, rows in sorted(by_code.items()):
        kind = "etf" if _is_etf_code(symbol) else "stock"
        totals[kind] += 1
        first = min(rows)
        missing = [d for d in days if d >= first and d not in rows]
        invalid = [d for d in days if rows.get(d) is False]
        if missing or invalid:
            issues.append(dict(code=symbol, kind=kind, latest=max(rows), missing=missing, invalid=invalid))
    return dict(start=days[0], end=end, totals=totals, issues=issues)


def repair_daily_gaps(code, db=None):
    """Recheck before writing. Suspensions may legitimately remain unresolved."""
    db = db or DatabaseManager.get_instance()
    report = daily_quality(db, code=code)
    gaps = report["issues"][0]["missing"] if report["issues"] else []
    if not gaps:
        return {"inserted": 0, "source": None}
    identity = parse_analysis_target(code).canonical_id
    item = DailyUpdateItem(identity, code, min(gaps) - timedelta(days=35), max(gaps), True)
    interval = max(.2, float(getattr(get_config(), "full_market_daily_request_interval_seconds", .65)))
    _, frame, source, error = _fetch_symbol(item, interval=interval)
    if error or frame is None:
        return {"inserted": 0, "source": source, "error": error or "unavailable"}
    if not _anchor_matches(db, identity, frame, min(gaps)):
        return {"inserted": 0, "source": source, "error": "adjustment_mismatch"}
    dates = pd.to_datetime(frame["date"]).dt.date
    valid = _quality_checked_frame(frame.loc[dates.isin(gaps)])
    count = db.save_daily_data(valid, code, data_source=source, canonical_id=identity,
                               insert_only=True) if not valid.empty else 0
    return {"inserted": count, "source": source}


def _correct_prices(db, identity, frame, source):
    """Only repair malformed ranges when independent close and volume agree."""
    bars = {pd.Timestamp(row["date"]).date(): row for row in frame.to_dict("records")}

    def write(session):
        corrected = 0
        rows = session.scalars(select(StockDaily).where(
            StockDaily.canonical_id == identity, StockDaily.date.in_(bars),
        ).with_for_update())
        for row in rows:
            quote = bars[row.date]
            if _valid_daily_bar(vars(row)) or source in (row.data_source or ""):
                continue
            if not row.close or not row.volume or row.volume <= 0:
                continue
            if not math.isclose(row.close, float(quote["close"]), rel_tol=1e-7):
                continue
            if not math.isclose(row.volume, float(quote["volume"]), rel_tol=.001):
                continue
            if not quote["low"] <= row.close <= quote["high"]:
                continue
            row.open, row.high, row.low = quote["open"], quote["high"], quote["low"]
            row.data_source = f"{row.data_source or 'Unknown'}+{source}"[:50]
            corrected += 1
        return corrected

    return db._run_write_transaction("repair verified daily price ranges", write)


def _anchor_matches(db, identity, frame, before):
    """Avoid joining a differently adjusted history to the stored series."""
    with db.get_session() as session:
        previous = session.execute(select(StockDaily.date, StockDaily.close).where(
            StockDaily.canonical_id == identity, StockDaily.date < before,
        ).order_by(StockDaily.date.desc()).limit(1)).first()
    if not previous or not previous.close:
        return False
    matches = frame.loc[pd.to_datetime(frame["date"]).dt.date == previous.date, "close"]
    return len(matches) == 1 and math.isclose(previous.close, float(matches.iloc[0]), rel_tol=1e-7)


def _maintain_recent_sessions(db, target, items):
    report = daily_quality(db, target=target)
    attempted = {item.canonical_id for item in items}
    inserted = corrected = 0
    interval = max(.2, float(getattr(get_config(), "full_market_daily_request_interval_seconds", .65)))
    for issue in report["issues"]:
        code = issue["code"]
        identity = parse_analysis_target(code).canonical_id
        missing = set(issue["missing"])
        if identity in attempted and report["end"] in missing:
            missing.discard(report["end"])
        dates = missing.union(issue["invalid"])
        if not dates:
            continue
        try:
            item = DailyUpdateItem(identity, code, min(dates) - timedelta(days=35), max(dates))
            _, frame, source, _ = _fetch_symbol(item, interval=interval)
            if frame is None or frame.empty:
                continue
            valid = _quality_checked_frame(frame)
            valid = valid.loc[valid["volume"] > 0]
            observed = pd.to_datetime(valid["date"]).dt.date
            gaps = valid.loc[observed.isin(missing)]
            if not gaps.empty and _anchor_matches(db, identity, valid, min(missing)):
                inserted += db.save_daily_data(
                    gaps, code, data_source=source, canonical_id=identity, insert_only=True,
                )
            invalid = valid.loc[observed.isin(issue["invalid"])]
            if not invalid.empty:
                corrected += _correct_prices(db, identity, invalid, source)
        except Exception as exc:
            logger.warning("Daily quality repair failed code=%s type=%s", code, type(exc).__name__)
    if inserted or corrected:
        report = daily_quality(db, target=target)
    return {
        "inserted": inserted, "corrected": corrected, "pending": len(report["issues"]),
        "missing": sum(len(row["missing"]) for row in report["issues"]),
        "invalid": sum(len(row["invalid"]) for row in report["issues"]),
        "etfs": report["totals"]["etf"],
    }
