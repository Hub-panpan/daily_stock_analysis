"""Sector money-flow ranking: daily snapshots, inflow streaks and B1/B2 join."""
import json
import logging
import threading
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from src.config import get_config

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_last_empty_fetch = 0.0
_EMPTY_RETRY_SECONDS = 120
_KINDS = ("industry", "concept")
_PERIODS = {"today": ("main_net", "main_pct"), "d5": ("net5", "pct5"), "d10": ("net10", "pct10")}
_REFRESH_MINUTES = 30


def folder() -> Path:
    path = Path(get_config().database_path).parent / "cache" / "sector_moneyflow"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _now():
    return datetime.now(ZoneInfo("Asia/Shanghai"))


def _snapshot_file(day: str) -> Path:
    return folder() / f"{day}.json"


def _fetch_snapshot(day: str) -> dict:
    from data_provider import sector_moneyflow as provider

    from src.config import get_config
    if get_config().enable_eastmoney_patch:
        from src.patches.eastmoney_patch import eastmoney_patch
        eastmoney_patch()
    payload: dict = {"day": day, "fetched": _now().isoformat(timespec="seconds")}
    for kind in _KINDS:
        try:
            payload[kind] = provider.fetch_rank(kind)
        except Exception as exc:
            logger.info("Money-flow fetch failed for %s: %s", kind, exc)
            payload[kind] = []
    path = _snapshot_file(day)
    if not any(payload[kind] for kind in _KINDS) and path.exists():
        try:
            previous = json.loads(path.read_text())
            if any(previous.get(kind) for kind in _KINDS):
                return previous  # keep the last good data for today
        except (OSError, json.JSONDecodeError):
            pass
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False))
    temp.replace(path)
    return payload


def _latest_snapshot() -> tuple[dict, str] | tuple[None, None]:
    """Most recent non-empty snapshot file, for fallback when live fetch fails."""
    for snapshot_day in reversed(_history_days()):
        try:
            payload = json.loads(_snapshot_file(snapshot_day).read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if any(payload.get(kind) for kind in _KINDS):
            return payload, snapshot_day
    return None, None


def _current_snapshot() -> tuple[dict, bool]:
    """Latest snapshot, refreshed when older than the intraday TTL.

    Empty payloads never enjoy the TTL: they are retried (throttled by a short
    negative cache) so a rate-limited fetch self-heals as soon as possible.
    """
    global _last_empty_fetch
    day = _now().date().isoformat()
    path = _snapshot_file(day)
    if path.exists():
        try:
            payload = json.loads(path.read_text())
            fetched = datetime.fromisoformat(payload.get("fetched") or "")
            age = (_now() - fetched).total_seconds() / 60
            if age < _REFRESH_MINUTES and any(payload.get(kind) for kind in _KINDS):
                return payload, False
        except (ValueError, TypeError, json.JSONDecodeError):
            pass
    if time.monotonic() - _last_empty_fetch < _EMPTY_RETRY_SECONDS:
        fallback, fallback_day = _latest_snapshot()
        if fallback and fallback_day != day:
            return fallback, False
        payload = _fetch_snapshot(day)
        return payload, any(payload.get(kind) for kind in _KINDS)
    payload = _fetch_snapshot(day)
    if not any(payload.get(kind) for kind in _KINDS):
        _last_empty_fetch = time.monotonic()
        fallback, fallback_day = _latest_snapshot()
        if fallback and fallback_day != day:
            return fallback, False
    return payload, True


def _history_days(limit: int = 30) -> list[str]:
    return sorted(p.stem for p in folder().glob("*.json"))[-limit:]


def _streaks(day: str) -> dict[str, int]:
    """Consecutive local snapshot days with positive main net inflow, per code.

    Walks snapshots from newest to oldest; days accumulate while inflow is
    positive and the first non-positive or missing day stops the count, so the
    streak keeps the days already accumulated from newer sessions.
    """
    streaks: dict[str, int] = {}
    broken: set[str] = set()
    for snapshot_day in reversed(_history_days()):
        if snapshot_day >= day:
            continue
        try:
            payload = json.loads(_snapshot_file(snapshot_day).read_text())
        except (OSError, json.JSONDecodeError):
            continue
        seen: set[str] = set()
        for kind in _KINDS:
            for row in payload.get(kind) or []:
                key = kind + row.get("code", "")
                seen.add(key)
                if key in broken:
                    continue
                net = row.get("main_net")
                if net is not None and net > 0:
                    streaks[key] = streaks.get(key, 0) + 1
                else:
                    broken.add(key)
        for key in streaks.keys() | broken:
            if key not in seen:
                broken.add(key)
    return streaks


def _signals(kind: str) -> tuple[dict[str, list[str]], str | None]:
    """Latest-day B1/B2 signals per sector name from the local TDX scan."""
    try:
        from src.services.sector_scan import read

        state = read("summary")
        latest = state["days"][-1] if state.get("days") else None
        out: dict[str, list[str]] = {}
        for row in state.get("results") or []:
            if row.get("kind") != kind:
                continue
            day_signals = [event["signal"] for event in row.get("events") or [] if event["day"] == latest]
            if day_signals:
                out[row["name"]] = day_signals
        return out, latest
    except Exception:
        return {}, None


def rank(kind: str, period: str = "today") -> dict:
    if kind not in _KINDS:
        raise ValueError(f"Unsupported sector kind: {kind}")
    if period not in _PERIODS:
        raise ValueError(f"Unsupported period: {period}")
    net_field, pct_field = _PERIODS[period]
    with _lock:
        snapshot, refreshed = _current_snapshot()
    rows = snapshot.get(kind) or []
    stale = not rows or snapshot["day"] != _now().date().isoformat()
    streaks = _streaks(snapshot["day"])
    signals, scan_day = _signals(kind)
    from src.services.sector_board_map import resolve

    items = []
    for row in sorted(rows, key=lambda item: item.get(net_field) or 0, reverse=True):
        board = resolve(row["name"], kind) or {}
        items.append(dict(
            code=row["code"],
            name=row["name"],
            change=row.get("change"),
            net=row.get(net_field),
            pct=row.get(pct_field),
            streak=streaks.get(kind + row["code"]),
            leader=row.get("leader"),
            leader_change=row.get("leader_change"),
            source=row.get("source") or "eastmoney",
            tdx_code=board.get("code"),
            tdx_name=board.get("name"),
            tdx_kind=board.get("kind"),
            signals=signals.get(row["name"], []) or signals.get(board.get("name") or "", []),
        ))
    return dict(day=snapshot["day"], fetched=snapshot.get("fetched"), period=period,
                items=items, stale=stale, scan_day=scan_day,
                scanned=bool(scan_day))
