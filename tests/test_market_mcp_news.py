"""Regression coverage for market-review Miaoxiang news priority and fallback."""
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

import pytest

from src.core.market_profile import get_profile
from src.core.market_strategy import get_market_strategy_blueprint
from src.market_analyzer import MarketAnalyzer, MarketOverview


@pytest.fixture
def market():
    analyzer = MarketAnalyzer.__new__(MarketAnalyzer)
    analyzer.config = SimpleNamespace(
        em_api_key="test-key", mcp_enabled=True, mcp_timeout=7,
        get_effective_news_window_days=lambda: 3, report_language="zh",
    )
    analyzer.region = "cn"
    analyzer.profile = get_profile("cn")
    analyzer.strategy = get_market_strategy_blueprint("cn")
    analyzer.search_service = None
    return analyzer


def test_mcp_filters_and_normalizes_evidence(market):
    rows = [
        {"title": "政策新闻", "date": "2026-11-20 12:00:00", "url": "https://example.com/1", "content": "政策正文"},
        {"title": "重复", "date": "2026-11-20", "url": "https://example.com/1"},
        {"title": "旧新闻", "date": "2026-11-03"},
        {"title": "未来新闻", "date": "2026-11-22"},
        {"title": "无日期"},
        {"title": "时区新闻", "date": "2026-11-20T01:00:00Z"},
    ]
    with patch("src.eastmoney_mcp_service.EastmoneyMCPService") as client, patch(
        "src.market_analyzer.get_market_now",
        return_value=datetime(2026, 11, 21, 18, tzinfo=ZoneInfo("Asia/Shanghai")),
    ):
        client.return_value.search_news.return_value = {"results": rows}
        news = market.search_market_news()
        assert [n["title"] for n in news] == ["政策新闻", "时区新闻"]
        assert news[0]["snippet"] == "政策正文"
        assert news[0]["source"] == "东方财富妙想"
        assert news[0]["published_date"].endswith("+08:00")
        client.return_value.search_news.assert_called_once_with(
            "；".join(market.profile.news_queries), days=3, timeout=7,
        )
        # Verify downstream prompt reads the normalized evidence, not only its count.
        prompt = market._build_review_prompt(MarketOverview(date="2026-11-21"), news)
        assert "政策正文" in prompt
        assert "https://example.com/1" in prompt


@pytest.mark.parametrize("enabled,key", [(False, "key"), (True, None)])
def test_unconfigured_mcp_does_not_call_network(market, enabled, key):
    market.config.mcp_enabled = enabled
    market.config.em_api_key = key
    with patch("src.eastmoney_mcp_service.EastmoneyMCPService") as client:
        assert market.search_market_news() == []
        client.assert_not_called()


def test_mcp_precedes_existing_search(market):
    market.search_service = Mock()
    with patch.object(market, "_search_mcp_market_news", return_value=[{"title": "miaoxiang"}]):
        news = market.search_market_news()
    assert news == [{"title": "miaoxiang"}]
    market.search_service.search_stock_news.assert_not_called()


@pytest.mark.parametrize("mode", ["empty", "failure", "success"])
def test_existing_search_is_fallback_when_mcp_empty(market, mode):
    market.search_service = Mock()
    market.search_service.search_stock_news.return_value = SimpleNamespace(results=[])
    if mode == "failure":
        market.search_service.search_stock_news.side_effect = RuntimeError("search unavailable")
    if mode == "success":
        market.search_service.search_stock_news.return_value.results = [{"title": "existing"}]
    with patch.object(market, "_search_mcp_market_news", return_value=[]):
        news = market.search_market_news()
    if mode == "success":
        assert news[0]["title"] == "existing"
    else:
        assert news == []


def test_mcp_failure_does_not_abort_review(market):
    with patch("src.eastmoney_mcp_service.EastmoneyMCPService") as client:
        client.return_value.search_news.side_effect = TimeoutError("timeout")
        assert market.search_market_news() == []


@pytest.mark.parametrize("region", ["cn", "hk", "us", "jp", "kr", "tw"])
def test_region_specific_query(market, region):
    market.region = region
    market.profile = get_profile(region)
    with patch("src.eastmoney_mcp_service.EastmoneyMCPService") as client:
        client.return_value.search_news.return_value = {"results": []}
        assert market.search_market_news() == []
        assert client.return_value.search_news.call_args.args == (
            "；".join(get_profile(region).news_queries),
        )


def test_mcp_search_timeout_preserves_existing_callers():
    from src.eastmoney_mcp_service import EastmoneyMCPService
    service = EastmoneyMCPService(api_key="test-key")
    with patch.object(service, "_request", return_value={"data": None}) as request:
        service.search_news("query")
        assert request.call_args.kwargs["timeout"] == 60.0
        service.search_news("query", timeout=7)
        assert request.call_args.kwargs["timeout"] == 7
