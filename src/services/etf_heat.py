"""THS ETF attention snapshots, independent from trading sessions and strategy signals."""
import logging
import math
import re
import threading
from datetime import date, datetime, timedelta
from time import monotonic
from zoneinfo import ZoneInfo

import requests

from src.services import etf_board as cache

logger = logging.getLogger(__name__)
# Public pool identifiers used by the five ETF tabs in THS Top Rank.
POOLS = {
    "hotRank": "347c9f28-8a67-48a7-8c05-380ff8e595c7",
    "t0": "fa2c6ba4-c243-4057-af9a-3dfe2d98d73b",
    "twenty": "8dfbaf18-9408-331a-93cd-1b2174e64619",
    "cross": "8c2b110c-8913-4fc0-bd31-0d298e9d2ff2",
    "commodity": "847cee32-8433-4d62-b379-833410f600c1",
}
_BASE = "https://fund.10jqka.com.cn/quotation/"
_HEAT = "ths-hot-data-day-attention-rate"
_lock = threading.Lock()
_zone = ZoneInfo("Asia/Shanghai")


def _post(session, path, payload):
    response = session.post(_BASE + path, json=payload, timeout=(3, 6))
    response.raise_for_status()
    body = response.json()
    if str(body["status_code"]) != "0":
        raise ValueError("THS ranking unavailable")
    return body["data"]


def fetch(session, kind):
    fields = ["etfName", "subMarket", "tradeCode"]
    pool = _post(session, "fund_pool/v2/query", {
        "businessPoolKey": POOLS[kind], "custom": {"fieldList": fields, "offset": 0, "limit": 10000}})
    columns = [field["type"] for field in pool["indexes"]]
    market, code = columns.index("subMarket"), columns.index("tradeCode")
    symbols = {f"{r[market]}:{r[code]}": r[code] for r in pool["itemList"]}
    names = {r[code]: r[columns.index("etfName")] for r in pool["itemList"]}
    if not symbols or len(symbols) != int(pool["total"]):
        raise ValueError("Incomplete ETF pool")
    data = _post(session, "temp/data_api/fetch/v1/specific_data", {
        "code_selectors": {"include": [{"type": "stock_code", "values": list(symbols)}]},
        "indexes": [{"index_id": "price_change_ratio_pct"}, {"index_id": _HEAT}],
        "sort": [{"idx": 1, "order": "desc"}], "page_info": {"page_begin": 0, "page_size": 100}})
    index = [field["index_id"] for field in data["indexes"]].index(_HEAT)
    rows = {}
    previous = math.inf
    for rank, item in enumerate(data["data"], 1):
        symbol = item["code"]
        code = symbols[symbol]
        value = float({v["idx"]: v["value"] for v in item["values"]}[index])
        if (not re.fullmatch(r"(20:5|36:1)[0-9]{5}", symbol) or code in rows
                or not math.isfinite(value) or not 0 <= value <= previous):
            raise ValueError("Invalid ETF ranking")
        rows[code] = {"rank": rank, "heat": value, "name": names[code]}
        previous = value
    if len(rows) != min(100, len(symbols)):
        raise ValueError("Truncated ETF ranking")
    return {"size": len(symbols), "rows": rows}


def refresh():
    """Only called by the manual ETF refresh endpoint, including repeated clicks."""
    with _lock, requests.Session() as session:
        session.headers.update({"Referer": "https://eq.10jqka.com.cn/", "Source-Id": "ths-hot-list"})
        now = datetime.now(_zone)
        key = "heat-" + str(now.date())
        today = cache.read(key)
        failed = []
        started = monotonic()
        for kind in POOLS:
            try:
                if monotonic() - started > 30:
                    raise TimeoutError("ETF ranking refresh budget exceeded")
                board = fetch(session, kind)
                today[kind] = dict(board, captured=now.isoformat(timespec="minutes"))
                cache.write(key, today)
            except (OSError, ValueError, IndexError, KeyError, TypeError, requests.RequestException) as exc:
                logger.warning("ETF ranking unavailable for %s: %s", kind, type(exc).__name__)
                failed.append(kind)
        return failed


def rankings(day=None):
    """Historical requests use exactly that date. Latest views may show a labelled fallback."""
    target = day or datetime.now(_zone).date()
    result = {}
    for path in sorted(cache._path("").parent.glob("heat-????-??-??.json"), reverse=True):
        stamp = path.stem[5:]
        if stamp > str(target) or (day and stamp != str(day)):
            continue
        for kind, board in cache.read(path.stem).items():
            if kind not in POOLS or kind in result:
                continue
            result[kind] = dict(board, stale=stamp != str(target))
        if len(result) == len(POOLS) or day:
            break
    history = {}
    for kind, board in result.items():
        captured = date.fromisoformat(board["captured"][:10])
        prior = []
        for i in range(1, 5):
            key = "heat-" + str(captured - timedelta(days=i))
            if key not in history:
                history[key] = cache.read(key)
            prior.append(history[key].get(kind, {}).get("rows"))
        for code, row in board["rows"].items():
            yesterday = (prior[0] or {}).get(code)
            row["move"] = yesterday["rank"] - row["rank"] if yesterday else None
            row["new"] = bool(prior[0] and not yesterday)
            row["trend"] = [(r or {}).get(code, {}).get("heat") for r in reversed(prior)] + [row["heat"]]
            streak = 1
            for previous in prior:
                if not previous or code not in previous:
                    break
                streak += 1
            row["streak"] = streak
    return result
