"""TDX completed-session sector studies. No trading or notification side effects."""
import zipfile
import json
import logging
import tempfile
import threading
from datetime import datetime, date
from pathlib import Path
from zoneinfo import ZoneInfo

from data_provider import tdx_sectors as tdx
from src.data.stock_index_loader import get_index_stock_name
from sqlalchemy import select

from src.config import get_config
from src.services.sector_board import analyze, window_start
from src.storage import get_db, MarketSeriesDaily

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_start = "2024-09-24"
_periods = (5, 10, 20, 30)


def folder():
    path = Path(get_config().database_path).parent / "cache" / "sector_scan" / "tdx"
    path.mkdir(parents=True, exist_ok=True)
    return path


def sessions():
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    with get_db().get_session() as db:
        dates = db.scalars(select(MarketSeriesDaily.date).where(
            MarketSeriesDaily.series_key == "amv", MarketSeriesDaily.date >= date(2024, 1, 1),
            MarketSeriesDaily.date <= now.date()).order_by(MarketSeriesDaily.date)).all()
    return [str(d) for d in dates if d < now.date() or now.hour >= 16]


def study(rows):
    events = []
    for i, row in enumerate(rows):
        if row["date"] < _start:
            continue
        for signal in row["signals"]:
            returns = {str(n): round(100 * (rows[i + n]["close"] / rows[i + 1]["open"] - 1), 4)
                       for n in _periods if i + n < len(rows)}
            events.append(dict(day=row["date"], signal=signal, returns=returns))
    return events


def read(key):
    with zipfile.ZipFile(folder() / "snapshot.zip") as archive:
        return json.loads(archive.read(key))


def snapshot(kind, code=None):
    if not (folder() / "snapshot.zip").exists():
        return dict(items=[], stale=True)
    summary = read("summary")
    latest = sessions()
    stale = not latest or summary["days"][-1] != latest[-1] or (folder() / "error").exists()
    if code:
        return dict(items=read(f"{kind}-{code}"), stale=stale)
    return dict(items=[b for b in summary["catalog"] if b["kind"] == kind], stale=stale)


def scan(days):
    root = folder()
    cutoff = window_start(date.fromisoformat(days[-1])).isoformat()
    days = [day for day in days if day >= cutoff]
    boards = tdx.directory()
    state = dict(days=days, total=len(boards), results=[], failed=[], catalog=[],
                 fetched=datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat())
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as temp:
        path = Path(temp.name)
    try:
        with tdx.daily_files(boards) as fetch, zipfile.ZipFile(
                path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
            for code, item in boards.items():
                board = {k: item[k] for k in ("kind", "code", "name")}
                state["catalog"].append(board)
                key = f"{item['kind']}-{code}"
                archive.writestr("members-" + key, json.dumps(dict(
                    stocks=item["stocks"], complete=item["complete"], day=days[-1], fetched=state["fetched"])))
                try:
                    rows = analyze(tdx.bars(fetch(code), days))
                except (KeyError, ValueError) as exc:
                    logger.info("Excluded sector %s: %s", code, exc)
                    state["failed"].append(board)
                    continue
                archive.writestr(key, json.dumps(rows, allow_nan=False))
                state["results"].append(dict(board, start=rows[113]["date"] if len(rows) >= 114 else None,
                                             events=study(rows)))
            if len(state["results"]) < len(boards) * 0.9:
                raise ValueError("TDX archive incomplete or not yet updated")
            archive.writestr("summary", json.dumps(state, allow_nan=False))
        path.replace(root / "snapshot.zip")
        return state
    finally:
        path.unlink(missing_ok=True)


def run():
    try:
        days = sessions()
        if not days or days[-1] < _start:
            raise RuntimeError("Missing completed AMV sessions")
        scan(days)
    except Exception:
        logger.exception("Sector scan interrupted")
        (folder() / "error").touch()
    finally:
        _lock.release()


def start():
    if not _lock.acquire(blocking=False):
        return False
    try:
        (folder() / "error").unlink(missing_ok=True)
        threading.Thread(target=run, name="sector-scan", daemon=True).start()
    except Exception:
        _lock.release()
        raise
    return True


def report(kind, day=None):
    path = folder() / "snapshot.zip"
    state = read("summary") if path.exists() else dict(days=[], total=0, results=[], failed=[])
    days = state["days"]
    selected = day or (days[-1] if days else None)
    if day and day not in days:
        raise ValueError("Invalid session")
    scoped = [r for r in state["results"] if r["kind"] == kind and r["start"]]
    matches = []
    stats = []
    counts = {}
    for rule in ("B1", "B2"):
        events = []
        for row in scoped:
            for event in row["events"]:
                if event["signal"] != rule:
                    continue
                events.append(event)
                counts[event["day"]] = counts.get(event["day"], 0) + 1
                if event["day"] == selected:
                    matches.append(dict(code=row["code"], name=row["name"], **event))
        for n in _periods:
            values = [e["returns"][str(n)] for e in events if str(n) in e["returns"]]
            count = len(values)
            stats.append(dict(signal=rule, period=n, count=count,
                              win=100 * sum(v > 0 for v in values) / count if count else None,
                              mean=sum(values) / count if count else None))
    return dict(days=days, day=selected, counts=counts, matches=matches, stats=stats,
                running=_lock.locked(), error=(folder() / "error").exists(),
                total=state["total"], done=len(state["results"]), failed=state["failed"],
                eligible=sum(r["start"] <= selected for r in scoped))


def members(kind, code):
    from src.services.rule_screening_service import _version
    from src.storage import RuleDaily

    roster = read(f"members-{kind}-{code}")
    stocks = roster["stocks"]
    day = date.fromisoformat(roster["day"])
    identities = [("sh" if c.startswith("6") else "bj" if c.startswith(("4", "8", "92")) else "sz") + c
                  for c in stocks]
    with get_db().get_session() as db:
        records = db.execute(select(RuleDaily.identity, RuleDaily.detail).where(
            RuleDaily.day == day, RuleDaily.version == _version(), RuleDaily.identity.in_(identities))).all()
    details = {key[2:]: info for key, info in records}
    items = []
    for c in stocks:
        name = get_index_stock_name(c) or c
        info = details.get(c, {})
        rules = {r["name"]: r["status"] for r in info.get("rules", [])}
        items.append(dict(code=c, name=name, change=info.get("change"),
                          signals=[k[2:] for k in ("规则B1", "规则B2") if rules.get(k) == "matched"],
                          verified=all(rules.get(k) in ("matched", "unmatched") for k in ("规则B1", "规则B2"))))
    latest = sessions()
    return dict(items=sorted(items, key=lambda x: not x["signals"]), day=str(day),
                page=None, complete=roster["complete"], stale=not latest or latest[-1] != str(day),
                fetched=roster["fetched"])
