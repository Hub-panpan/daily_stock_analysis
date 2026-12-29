from types import SimpleNamespace

from data_provider.miaoxiang_mcp import MCPFetcher, preferred


def provider(table):
    raw = {"data": {"searchDataResultDTO": {"dataTableDTOList": [table]}}}
    return MCPFetcher(SimpleNamespace(query_finance_data=lambda _: {"raw": raw}))


def test_mcp_financials_require_same_symbol_and_period():
    table = {"title": "峨眉山A(000888.SZ)", "nameMap": {"a": "营业收入", "b": "机构持股比例合计"},
             "table": {"headName": ["2024年报", "2025一季报"], "a": ["3亿元", "500万元"],
                       "b": ["23%", None]}}
    source = provider(table)
    assert source.financials("600519") == {}
    assert source.financials("000888") == {
        "earnings": {"financial_report": {"report_date": "2025-03-31", "revenue": 5000000}}}


def test_mcp_flow_rejects_missing_trading_day(monkeypatch):
    from datetime import date
    import pandas as pd
    from data_provider import miaoxiang_mcp as mx

    end = date(2025, 3, 14)
    dates = pd.bdate_range(end=end, periods=10)
    monkeypatch.setattr(mx, "get_effective_trading_date", lambda _: end)
    monkeypatch.setattr(mx, "get_trading_dates", lambda *_: dates)
    days = list(dates.strftime("%Y-%m-%d"))
    table = {"title": "峨眉山A(000888.SZ)", "nameMap": {"x": "(区间)主力净流入资金"},
             "table": {"headName": days, "x": ["2万元"] * 10}}
    source = provider(table)
    assert source.flow("000888")["inflow_10d"] == 200000
    days[0] = "2025-02-28"
    assert source.flow("000888") == {}


def test_mcp_disabled_or_etf():
    assert preferred("000888", SimpleNamespace(em_api_key="test", mcp_enabled=False)) is None
    assert preferred("512690", SimpleNamespace(em_api_key="test", mcp_enabled=True)) is None
