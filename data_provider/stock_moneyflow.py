# -*- coding: utf-8 -*-
"""Whole-market per-stock money flow from Sina.

A single paginated list endpoint (``MoneyFlow.ssl_bkzj_ssggzj`` without a board
filter) streams every A-share stock in ~22 requests and a couple of seconds.
Each row carries total net inflow plus a super-large-order bucket (``r0_net``),
so the self-computed Tongdaxin board ranking can aggregate a main-force style
metric locally instead of relying on third-party board classifications.
"""
from __future__ import annotations

import logging
from typing import Any

import requests

logger = logging.getLogger(__name__)

API = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_bkzj_ssggzj"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
    ),
    "Referer": "https://vip.stock.finance.sina.com.cn/moneyflow/",
}
PAGE_SIZE = 300
MAX_PAGES = 40

# A股个股（主板/创业板/科创板/北交所），剔除 ETF、债券、回购等基金类代码
_PREFIXES = {
    "sh": ("600", "601", "603", "605", "688", "689"),
    "sz": ("000", "001", "002", "003", "300", "301"),
    "bj": ("43", "83", "87", "92"),
}


def _is_stock(symbol: str) -> bool:
    market, code = symbol[:2], symbol[2:]
    return any(code.startswith(prefix) for prefix in _PREFIXES.get(market, ()))


def _float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def fetch_all() -> dict[str, dict]:
    """Return ``{6-digit code: row}`` for all listed A-share stocks.

    Row fields: ``name``/``change``(ratio)/``net``(total net inflow) /
    ``main``(super-large-order net)/``amount``/``turnover``/``pct``(net/amount).
    """
    session = requests.Session()
    session.headers.update(HEADERS)
    out: dict[str, dict] = {}
    for page in range(1, MAX_PAGES + 1):
        response = session.get(API, params={"page": page, "num": PAGE_SIZE, "fenlei": 0}, timeout=15)
        response.raise_for_status()
        rows = response.json()
        if not isinstance(rows, list) or not rows:
            break
        for row in rows:
            symbol = row.get("symbol") or ""
            if not _is_stock(symbol):
                continue
            out[symbol[2:]] = dict(
                name=row.get("name"),
                change=_float(row.get("changeratio")),
                net=_float(row.get("netamount")),
                main=_float(row.get("r0_net")),
                amount=_float(row.get("amount")),
                turnover=_float(row.get("turnover")),
                pct=_float(row.get("ratioamount")),
            )
        if len(rows) < PAGE_SIZE:
            break
    logger.info("Sina stock money flow fetched: %d stocks", len(out))
    return out
