"""Supplementary public data for the ETF board. No network calls on page reads."""
import io
import logging
import math
from zipfile import BadZipFile

import requests

logger = logging.getLogger(__name__)


def index_names(provider):
    if provider == "cni":
        response = requests.get("https://www.cnindex.com.cn/index/indexList",
                                params=dict(channelCode=-1, rows=5000, pageNum=1), timeout=(4, 12))
        response.raise_for_status()
        return {r["indexcode"]: r["indexname"] for r in response.json()["data"]["rows"]
                if r.get("indexcode") and r.get("indexname")}
    from openpyxl import load_workbook
    response = requests.post("https://www.csindex.com.cn/csindex-home/exportExcel/indexAll/CH",
                             json={"sorter": {"sortField": "null", "sortOrder": None},
                                   "pager": {"pageNum": 1, "pageSize": 10},
                                   "indexFilter": {"indexSeries": ["1"]}}, timeout=(5, 30))
    response.raise_for_status()
    book = load_workbook(io.BytesIO(response.content), read_only=True, data_only=True)
    try:
        book.active.reset_dimensions()
        rows = book.active.values
        fields = next(rows)
        code, name = fields.index("指数代码"), fields.index("指数全称")
        return {str(r[code]).strip().zfill(6): r[name] for r in rows if r[code] and r[name]}
    finally:
        book.close()


def eastmoney_navs(codes):
    from lxml import html
    response = requests.get("https://fund.eastmoney.com/cnjy_dwjz.html", timeout=(4, 15))
    response.raise_for_status()
    table = html.fromstring(response.content.decode("gb18030", "replace")).xpath("//table")[1]
    rows = [[cell.text_content().strip() for cell in tr.xpath("./td|./th")] for tr in table.xpath(".//tr")]
    if rows[0][3] != "基金代码" or rows[1][:4] != ["单位净值", "累计净值"] * 2:
        raise ValueError("Unexpected NAV columns")
    result = {}
    for i, day in enumerate(rows[0][6:8]):
        result[day] = {}
        for row in rows[2:]:
            if len(row) < 10 or row[3] not in codes:
                continue
            try:
                nav = float(row[6 + 2 * i])
            except ValueError:
                continue
            if math.isfinite(nav) and nav > 0:
                result[day][row[3]] = nav
    return result


def amounts(missing, day):
    from data_provider.tdx_sectors import etf_amounts
    from data_provider.tencent_fetcher import etf_closing_amounts

    result = {}
    for source, fetch in (("通达信", etf_amounts), ("腾讯", etf_closing_amounts)):
        todo = [s for s in missing if s not in result]
        if not todo:
            break
        try:
            for symbol, close, amount in fetch(todo, day):
                if (symbol in missing and math.isclose(close, missing[symbol], abs_tol=0.00001)
                        and math.isfinite(amount) and amount > 0):
                    result[symbol] = dict(close=close, amount=amount, source=source)
        except (OSError, BadZipFile, ValueError, KeyError, requests.RequestException) as exc:
            logger.warning("ETF turnover provider %s failed: %s", fetch.__name__, exc)
    return result
