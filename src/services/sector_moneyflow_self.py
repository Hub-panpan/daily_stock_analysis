"""Self-computed Tongdaxin board money-flow ranking.

Aggregates the whole-market per-stock money flow (Sina source, see
``data_provider.stock_moneyflow``) onto the local Tongdaxin board universe
(industry 612 / concept 269). Ranking rows are TDX boards themselves, so the
detail drill-down works at all three levels and B1/B2 signals join by board
code directly, without any name mapping.

Per-stock snapshots are cached per calendar day; board rows for any day are
recomputed on the fly from those snapshots, so inflow streaks and 5/10-day
aggregates accumulate automatically as history builds up.
"""
import json
import logging
import threading
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from src.config import get_config

logger = logging.getLogger(__name__)
_lock = threading.RLock()
_boards_cache: tuple[str, list[dict]] | None = None
_last_failed_fetch = 0.0
_FAIL_RETRY_SECONDS = 120
_KINDS = ("industry", "concept")
_REFRESH_MINUTES = 30


def folder() -> Path:
    path = Path(get_config().database_path).parent / "cache" / "sector_moneyflow_self"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _now():
    return datetime.now(ZoneInfo("Asia/Shanghai"))


def _stocks_file(day: str) -> Path:
    return folder() / f"{day}-stocks.json"


def _boards_file(day: str) -> Path:
    return folder() / f"{day}-boards.json"


def _fetch_stocks(day: str) -> dict:
    from data_provider.stock_moneyflow import fetch_all

    payload = {"day": day, "fetched": _now().isoformat(timespec="seconds"), "stocks": fetch_all()}
    path = _stocks_file(day)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False))
    temp.replace(path)
    return payload


def _current_stocks(day: str) -> tuple[dict, bool]:
    """Today's per-stock snapshot, refreshed after the intraday TTL expires."""
    path = _stocks_file(day)
    if path.exists():
        try:
            payload = json.loads(path.read_text())
            fetched = datetime.fromisoformat(payload.get("fetched") or "")
            if (_now() - fetched).total_seconds() / 60 < _REFRESH_MINUTES and payload.get("stocks"):
                return payload, False
        except (ValueError, TypeError, json.JSONDecodeError):
            pass
    with _lock:
        global _last_failed_fetch
        if time.monotonic() - _last_failed_fetch < _FAIL_RETRY_SECONDS:
            return {"day": day, "fetched": None, "stocks": {}}, False
        try:
            return _fetch_stocks(day), True
        except Exception as exc:
            logger.info("Self money-flow fetch failed: %s", exc)
            _last_failed_fetch = time.monotonic()
            # fall back to the freshest earlier snapshot so the page keeps data
            for other in reversed(_history_days()):
                try:
                    return json.loads(_stocks_file(other).read_text()), False
                except (OSError, json.JSONDecodeError):
                    continue
            return {"day": day, "fetched": None, "stocks": {}}, False


def _boards(day: str) -> list[dict]:
    """TDX industry/concept boards with member stock lists, cached per day."""
    global _boards_cache
    with _lock:
        if _boards_cache and _boards_cache[0] == day:
            return _boards_cache[1]
        path = _boards_file(day)
        if path.exists():
            try:
                boards = json.loads(path.read_text())
                _boards_cache = (day, boards)
                return boards
            except (json.JSONDecodeError, OSError):
                pass
        from data_provider.tdx_sectors import directory

        boards = [
            dict(code=board["code"], name=board["name"], kind=board["kind"], stocks=board["stocks"])
            for board in directory().values()
            if board["kind"] in _KINDS
        ]
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(boards, ensure_ascii=False))
        temp.replace(path)
        _boards_cache = (day, boards)
        return boards


def _history_days(limit: int = 60) -> list[str]:
    return sorted(p.name.split("-stocks")[0] for p in folder().glob("*-stocks.json"))[-limit:]


def stock_boards(code: str) -> dict:
    """Resolve a stock to its local TDX industry (levelled) and concept boards."""
    from src.services import sector_tree

    industry_depths = sector_tree.depths("industry")
    concept_depths = sector_tree.depths("concept")
    industry: list[dict] = []
    concept: list[dict] = []
    for board in _boards(_now().date().isoformat()):
        if code not in board["stocks"]:
            continue
        depths = industry_depths if board["kind"] == "industry" else concept_depths
        item = dict(code=board["code"], name=board["name"], level=depths.get(board["code"]))
        (industry if board["kind"] == "industry" else concept).append(item)
    industry.sort(key=lambda x: (x["level"] if x["level"] is not None else 9, x["code"]))
    concept.sort(key=lambda x: x["code"])
    return dict(code=code, industry=industry, concept=concept)


def _rows_for(day: str, kind: str) -> list[dict]:
    """Aggregate per-stock money flow onto TDX boards for one day."""
    path = _stocks_file(day)
    if not path.exists():
        return []
    try:
        stocks = json.loads(path.read_text()).get("stocks") or {}
    except (OSError, json.JSONDecodeError):
        return []
    try:
        from src.services.sector_tree import depths

        level_of = depths(kind)
    except Exception:
        level_of = {}
    rows = []
    for board in _boards(day):
        if board["kind"] != kind:
            continue
        net = main = amount = weighted = 0.0
        count = 0
        leader_name, leader_change = None, None
        for code in board["stocks"]:
            stock = stocks.get(code)
            if not stock:
                continue
            count += 1
            net += stock.get("net") or 0.0
            main += stock.get("main") or 0.0
            amount += stock.get("amount") or 0.0
            change = stock.get("change")
            if change is not None:
                weighted += change * (stock.get("amount") or 0.0)
                if leader_change is None or change > leader_change:
                    leader_name, leader_change = stock.get("name"), change
        if not count:
            continue
        rows.append(dict(
            code=board["code"],
            name=board["name"],
            level=level_of.get(board["code"], 0),
            change=round(weighted / amount, 6) if amount else None,
            net=round(net),
            main=round(main),
            amount=round(amount),
            pct=round(net / amount, 6) if amount else None,
            leader=leader_name,
            leader_change=leader_change,
            stock_count=count,
        ))
    return rows


def _signals(kind: str) -> tuple[dict[str, list[str]], str | None]:
    """Latest-day B1/B2 signals per TDX board code from the local scan."""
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
                out[row.get("code", "")] = day_signals
        return out, latest
    except Exception:
        return {}, None


def _streaks(day: str, kind: str) -> dict[str, int]:
    """Consecutive snapshot days with positive main net inflow, per board code."""
    streaks: dict[str, int] = {}
    broken: set[str] = set()
    for snapshot_day in reversed(_history_days()):
        if snapshot_day >= day:
            continue
        seen: set[str] = set()
        for row in _rows_for(snapshot_day, kind):
            code = row["code"]
            seen.add(code)
            if code in broken:
                continue
            if row["main"] and row["main"] > 0:
                streaks[code] = streaks.get(code, 0) + 1
            else:
                broken.add(code)
        for code in streaks.keys() | broken:
            if code not in seen:
                broken.add(code)
    return streaks


def rank(kind: str, period: str = "today") -> dict:
    if kind not in _KINDS:
        raise ValueError(f"Unsupported sector kind: {kind}")
    if period not in ("today", "d5", "d10"):
        raise ValueError(f"Unsupported period: {period}")
    today = _now().date().isoformat()
    stocks, refreshed = _current_stocks(today)
    snapshot_day = stocks.get("day") or today
    stale = not stocks.get("stocks") or snapshot_day != today
    signals, scan_day = _signals(kind)
    streaks = _streaks(snapshot_day, kind)

    rows = _rows_for(snapshot_day, kind)
    span_used = 1
    if period != "today":
        span = 5 if period == "d5" else 10
        history = [d for d in _history_days() if d < snapshot_day][-span:] + [snapshot_day]
        rows = _aggregate_span(history, kind)
        span_used = len(history)

    items = []
    for row in sorted(rows, key=lambda item: item.get("net") or 0, reverse=True):
        items.append(dict(
            code=row["code"],
            name=row["name"],
            level=row.get("level", 0),
            change=row.get("change"),
            net=row.get("net"),
            pct=row.get("pct"),
            streak=streaks.get(row["code"]),
            leader=row.get("leader"),
            leader_change=row.get("leader_change"),
            stock_count=row.get("stock_count"),
            source="tdx-self",
            signals=signals.get(row["code"], []),
        ))
    return dict(day=snapshot_day, fetched=stocks.get("fetched"), period=period,
                items=items, stale=stale, scan_day=scan_day,
                source="tdx-self", span_used=span_used)


def _aggregate_span(days: list[str], kind: str) -> list[dict]:
    """Sum net/main across snapshot days; display fields come from the newest day.

    净占比 = 各日净流入之和 ÷ 各日成交额之和，避免日间成交规模差异带来的偏差。
    """
    per_day: list[dict[str, dict]] = []
    for day in days:
        per_day.append({row["code"]: row for row in _rows_for(day, kind)})
    merged: dict[str, dict] = {}
    for by_code in reversed(per_day):  # newest day first：保留展示字段
        for code, row in by_code.items():
            if code not in merged:
                merged[code] = dict(row)
                merged[code]["net"] = row.get("net") or 0
                merged[code]["main"] = row.get("main") or 0
    for code, slot in merged.items():
        net_sum = main_sum = amount_sum = 0.0
        for by_code in per_day:
            row = by_code.get(code)
            if not row:
                continue
            net_sum += row.get("net") or 0
            main_sum += row.get("main") or 0
            amount_sum += row.get("amount") or 0
        slot["net"] = round(net_sum)
        slot["main"] = round(main_sum)
        slot["pct"] = round(net_sum / amount_sum, 6) if amount_sum else None
    return list(merged.values())
