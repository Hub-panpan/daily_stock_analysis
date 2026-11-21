"""Regression checks for fork MCP integration across upstream pipeline updates."""
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from src.core.pipeline import StockAnalysisPipeline


def make_pipeline(**overrides):
    pipeline = StockAnalysisPipeline.__new__(StockAnalysisPipeline)
    pipeline.config = SimpleNamespace(
        **{"mcp_enabled": True, "em_api_key": "test-key", "mcp_timeout": 30, **overrides}
    )
    pipeline._emit_progress = MagicMock()
    return pipeline


def test_unconfigured_mcp_does_not_start_network_requests():
    with patch("src.eastmoney_mcp_service.get_mcp_service") as factory:
        assert make_pipeline(em_api_key=None)._fetch_mcp_supplement("600519", "贵州茅台") == {}
        assert make_pipeline(mcp_enabled=False)._fetch_mcp_supplement("600519", "贵州茅台") == {}
    factory.assert_not_called()


def test_mcp_provider_failure_preserves_other_supplement_and_prompt():
    service = MagicMock()
    service.query_entity.return_value = [{"name": "贵州茅台"}]
    service.query_finance_data.side_effect = TimeoutError("provider unavailable")
    service.search_news.return_value = {
        "count": 1,
        "results": [{"title": "公司公告", "content": "公告内容", "date": "2026-10-26"}],
    }
    service.ask_question.return_value = {"answer": "补充分析"}
    pipeline = make_pipeline()
    with patch("src.eastmoney_mcp_service.get_mcp_service", return_value=service):
        result = pipeline._fetch_mcp_supplement("600519", "贵州茅台")
    assert result["finance"] == {}
    assert result["news"]["count"] == 1
    assert result["entity"] == [{"name": "贵州茅台"}]
    prompt = pipeline._format_mcp_supplement_for_prompt(result)
    assert "公司公告" in prompt
    assert "补充分析" in prompt
