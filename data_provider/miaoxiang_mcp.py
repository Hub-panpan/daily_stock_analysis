"""A-share structured evidence from the configured Eastmoney MCP client."""
import logging
import re
from datetime import date, timedelta

from src.core.trading_calendar import get_effective_trading_date, get_trading_dates, get_market_now

from .base import _is_etf_code, normalize_stock_code
from .miaoxiang_fetcher import MiaoxiangFetcher, _parse_money_yuan, _parse_number

logger = logging.getLogger(__name__)


def preferred(code, config, timeout=None):
    key = getattr(config, "em_api_key", None)
    if not code:
        return None
    code = normalize_stock_code(code)
    if (not isinstance(key, str) or not key.strip() or getattr(config, "mcp_enabled", True) is not True
            or not re.fullmatch(r"[036489]\d{5}", code) or _is_etf_code(code)):
        return None
    from src.eastmoney_mcp_service import EastmoneyMCPService

    limit = min(float(getattr(config, "mcp_timeout", 30)), timeout or 10)
    return MCPFetcher(EastmoneyMCPService(api_key=key, timeout=limit, max_retries=1))


class MCPFetcher(MiaoxiangFetcher):
    name = "EastmoneyMCP"

    def __init__(self, client):
        super().__init__()
        self.client = client

    def _query_tables(self, cache_key, tool_query):
        code = cache_key.split(":")[-1]
        if cache_key.startswith("flow:"):
            tool_query = f"{code} 近10个交易日每日主力净流入资金"
        raw = self.client.query_finance_data(tool_query)["raw"]
        tables = raw["data"]["searchDataResultDTO"]["dataTableDTOList"]
        valid = []
        for table in tables:
            if not re.search(rf"(?<!\d){code}(?!\d)", table.get("title", "")):
                continue
            names = self._table_name_map(table)
            if cache_key.startswith("flow:"):
                names = {k: str(v).removeprefix("(区间)") for k, v in names.items()}
                dates = table["table"].get("headName", [])
                try:
                    days = sorted(date.fromisoformat(d) for d in dates)
                except (TypeError, ValueError):
                    continue
                if len(set(days)) < 10 or len(set(days)) != len(days):
                    continue
                end = days[-1]
                if end not in (get_effective_trading_date("cn"), get_market_now("cn").date()):
                    continue
                sessions = get_trading_dates("cn", end - timedelta(days=35), end)
                if sessions is None or list(sessions.date[-10:]) != days[-10:]:
                    continue
            valid.append(dict(table, nameMap=names))
        return valid

    def financials(self, code):
        tables = self._query_tables(
            "finance:" + code,
            f"{code} 最新报告期营业收入 营业收入同比增长率 归母净利润 归母净利润同比增长率 净资产收益率 机构持股家数 机构持股比例",
        )
        reports = {}
        for table in tables:
            for row in self._table_rows(table):
                match = re.fullmatch(r"(\d{4})(一季报|中报|三季报|年报)", row.get("_date", ""))
                if not match:
                    continue
                suffix = {"一季报": "03-31", "中报": "06-30", "三季报": "09-30", "年报": "12-31"}
                period = match[1] + "-" + suffix[match[2]]
                if date.fromisoformat(period) <= get_market_now("cn").date():
                    reports.setdefault(period, {}).update(row)
        if not reports:
            return {}
        period = max(reports)
        row = reports[period]
        growth = {"revenue_yoy": _parse_number(row.get("营业收入同比增长率")),
                  "net_profit_yoy": _parse_number(row.get("归属母公司股东的净利润同比增长率")),
                  "roe": _parse_number(row.get("净资产收益率ROE(加权)"))}
        report = {"revenue": _parse_money_yuan(row.get("营业收入")),
                  "net_profit_parent": _parse_money_yuan(row.get("归属于母公司股东的净利润"))}
        institution = {"institution_count": _parse_number(row.get("持股机构家数合计")),
                       "institution_holding_pct": _parse_number(row.get("机构持股比例合计"))}
        result = {}
        for key, fields in (("growth", growth), ("earnings", report), ("institution", institution)):
            values = {k: v for k, v in fields.items() if v is not None}
            if values:
                values["report_date"] = period
                result[key] = {"financial_report": values} if key == "earnings" else values
        return result

    def flow(self, code):
        result = self.get_capital_flow(code)
        flow = result["stock_flow"]
        if all(flow.get(k) is not None for k in ("main_net_inflow", "inflow_5d", "inflow_10d")):
            return {key: round(value, 2) for key, value in flow.items()}
        return {}


def news_response(code, name, days, limit):
    from src.config import get_config
    from src.search_service import SearchResponse, SearchResult

    provider = preferred(code, get_config())
    if not provider:
        return None
    query = f"{code} {name} 最新公告 新闻"
    try:
        news = provider.client.search_news(query, days=days, timeout=10)
        items = [SearchResult(title=r["title"], snippet=r["content"], url=r["url"],
                              source=r["source"], published_date=r["date"])
                 for r in news["results"] if r.get("title") and r.get("url")][:limit]
        if items:
            response = SearchResponse(query=query, provider="EastmoneyMCP", results=items)
            response.mark_retrieved()
            return response
    except Exception as exc:
        logger.warning("MCP news unavailable: %s", type(exc).__name__)
    return None
