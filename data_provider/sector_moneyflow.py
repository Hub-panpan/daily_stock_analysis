"""Sector money-flow ranking (industry / concept boards).

Primary source is Eastmoney's delayed-quote host (push2delay) with a realtime
host fallback; when Eastmoney drops connections (its WAF intermittently closes
TLS sessions for rate-limited IPs), the Sina board money-flow ranking is used
as a last-resort fallback with a reduced field set.
"""
import logging
import time
from typing import Any

import requests

logger = logging.getLogger(__name__)

API = "https://push2delay.eastmoney.com/api/qt/clist/get"
API_FALLBACK = "https://push2.eastmoney.com/api/qt/clist/get"
HOSTS = (API, API_FALLBACK)
EM_ATTEMPTS = 3          # rounds over both hosts before giving up
EM_RETRY_SLEEP = 2.0

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    "Referer": "https://quote.eastmoney.com/",
}
SINA_HEADERS = {
    "User-Agent": HEADERS["User-Agent"],
    "Referer": "https://vip.stock.finance.sina.com.cn/moneyflow/",
}
SINA_API = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_bkzj_bk"
SINA_FENLEI = {"industry": 0, "concept": 1}  # sina: 0 = its own industry set, 1 = concept

FS = {"industry": "m:90+t:2", "concept": "m:90+t:3"}
FIELDS = "f12,f14,f3,f62,f128,f136,f140,f164,f165,f174,f175,f184"
PAGE_SIZE = 100
MAX_PAGES = 20


def _number(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if result == result else None


def _percent(value: Any) -> float | None:
    """Sina ratios are decimal fractions (0.100204 = 10.02%)."""
    number = _number(value)
    return None if number is None else number * 100


def _em_get_json(params: dict) -> dict:
    last_exc: Exception | None = None
    for attempt in range(EM_ATTEMPTS):
        for host in HOSTS:
            try:
                response = requests.get(host, params=params, headers=HEADERS, timeout=10)
                response.raise_for_status()
                return response.json()
            except requests.RequestException as exc:
                last_exc = exc
                logger.info("Sector moneyflow host %s failed: %s", host, exc)
        if attempt < EM_ATTEMPTS - 1:
            time.sleep(EM_RETRY_SLEEP)
    raise last_exc or RuntimeError("All Eastmoney hosts failed")


def fetch_rank(kind: str) -> list[dict[str, Any]]:
    """Fetch the money-flow ranking for industry or concept boards.

    Rows are sorted by net inflow (descending) and narrow boards only: broad
    hotspots (融资融券, 沪股通, sub-level industries…) are dropped via the
    shared board filter. Falls back to the Sina ranking when Eastmoney is
    unreachable; Sina rows carry source="sina" and lack 5/10-day figures.
    """
    if kind not in FS:
        raise ValueError(f"Unsupported sector kind: {kind}")
    try:
        items = _fetch_rank_eastmoney(kind)
    except Exception as exc:
        logger.warning("Eastmoney moneyflow failed (%s), falling back to Sina", exc)
        items = _fetch_rank_sina(kind)
    if not items:
        raise ValueError("Empty money-flow ranking")
    return items


def _fetch_rank_eastmoney(kind: str) -> list[dict[str, Any]]:
    from data_provider.board_rankings import is_broad_hotspot_board

    raw: list[dict[str, Any]] = []
    for page in range(1, MAX_PAGES + 1):
        payload = _em_get_json({
            "pn": page, "pz": PAGE_SIZE, "po": 1, "np": 1, "fltt": 2, "invt": 2,
            "fid": "f62", "fs": FS[kind], "fields": FIELDS,
        }).get("data") or {}
        diff = payload.get("diff") or []
        raw.extend(item for item in diff if isinstance(item, dict))
        total = int(payload.get("total") or 0)
        if not diff or len(raw) >= total:
            break

    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw:
        name = str(row.get("f14") or "").strip()
        code = str(row.get("f12") or "").strip()
        if not name or not code or code in seen or is_broad_hotspot_board(name):
            continue
        seen.add(code)
        items.append(dict(
            code=code,
            name=name,
            change=_number(row.get("f3")),
            main_net=_number(row.get("f62")),
            main_pct=_number(row.get("f184")),
            net5=_number(row.get("f164")),
            pct5=_number(row.get("f165")),
            net10=_number(row.get("f174")),
            pct10=_number(row.get("f175")),
            leader=str(row.get("f128") or "").strip() or None,
            leader_code=str(row.get("f140") or "").strip() or None,
            leader_change=_number(row.get("f136")),
            source="eastmoney",
        ))
    return items


def _fetch_rank_sina(kind: str) -> list[dict[str, Any]]:
    """Sina board money-flow ranking as an Eastmoney outage fallback.

    Sina has no per-board main-force split or 5/10-day aggregates, so those
    fields stay None (the UI renders them as "—") and ``main_net`` carries the
    full net inflow instead. Industry names follow Sina's own classification,
    so the name-based B1/B2 signal join may match fewer boards than usual.
    """
    from data_provider.board_rankings import is_broad_hotspot_board

    raw: list[dict[str, Any]] = []
    for page in range(1, 6):
        response = requests.get(SINA_API, params={
            "page": page, "num": PAGE_SIZE, "sort": "netamount", "asc": 0,
            "fenlei": SINA_FENLEI[kind],
        }, headers=SINA_HEADERS, timeout=10)
        response.raise_for_status()
        data = response.json() or []
        if not isinstance(data, list) or not data:
            break
        raw.extend(item for item in data if isinstance(item, dict))
        if len(data) < PAGE_SIZE:
            break

    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw:
        name = str(row.get("name") or "").strip()
        code = str(row.get("category") or "").strip()
        if not name or not code or code in seen or is_broad_hotspot_board(name):
            continue
        seen.add(code)
        items.append(dict(
            code=code,
            name=name,
            change=_percent(row.get("avg_changeratio")),
            main_net=_number(row.get("netamount")),
            main_pct=_percent(row.get("ratioamount")),
            net5=None,
            pct5=None,
            net10=None,
            pct10=None,
            leader=str(row.get("ts_name") or "").strip() or None,
            leader_code=str(row.get("ts_symbol") or "").strip() or None,
            leader_change=_percent(row.get("ts_changeratio")),
            source="sina",
        ))
    return items
