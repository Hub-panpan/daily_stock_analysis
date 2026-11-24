# -*- coding: utf-8 -*-
"""
Market tools — wraps DataFetcherManager market-level methods as agent tools.

Tools:
- get_market_indices: major market index data
- get_sector_rankings: sector performance rankings
- get_active_market_value: local A-share market-wide active market value
"""

import logging

from src.agent.tools.registry import ToolParameter, ToolDefinition, ToolPolicy

logger = logging.getLogger(__name__)

_MARKET_READ_POLICY = ToolPolicy.declared(
    read_only=True,
    side_effects=["network_read"],
    permissions=["market_data:read"],
)


def _get_fetcher_manager():
    """Lazy import to avoid circular deps."""
    from data_provider import DataFetcherManager
    return DataFetcherManager()


# ============================================================
# get_market_indices
# ============================================================

def _handle_get_market_indices(region: str = "cn") -> dict:
    """Get major market indices."""
    manager = _get_fetcher_manager()
    indices = manager.get_main_indices(region=region)

    if not indices:
        return {"error": f"No market index data available for region '{region}'"}

    return {
        "region": region,
        "indices_count": len(indices),
        "indices": indices,
    }


get_market_indices_tool = ToolDefinition(
    name="get_market_indices",
    description="Get major market indices (e.g., Shanghai Composite, Shenzhen Component, "
                "CSI 300 for China; S&P 500, Nasdaq, Dow for US). Provides market overview.",
    parameters=[
        ToolParameter(
            name="region",
            type="string",
            description="Market region: 'cn' for China A-shares, 'hk' for Hong Kong, 'us' for US stocks (default: 'cn')",
            required=False,
            default="cn",
            enum=["cn", "hk", "us"],
        ),
    ],
    handler=_handle_get_market_indices,
    category="market",
    policy=_MARKET_READ_POLICY,
)


# ============================================================
# get_sector_rankings
# ============================================================

def _handle_get_sector_rankings(top_n: int = 10) -> dict:
    """Get sector performance rankings."""
    manager = _get_fetcher_manager()
    result = manager.get_sector_rankings(n=top_n)

    if result is None:
        return {"error": "No sector ranking data available"}

    # get_sector_rankings returns Tuple[List[Dict], List[Dict]]
    # (top_sectors, bottom_sectors)
    if isinstance(result, tuple) and len(result) == 2:
        top_sectors, bottom_sectors = result
        return {
            "top_sectors": top_sectors,
            "bottom_sectors": bottom_sectors,
        }
    elif isinstance(result, list):
        return {"sectors": result}
    else:
        return {"data": str(result)}


get_sector_rankings_tool = ToolDefinition(
    name="get_sector_rankings",
    description="Get sector/industry performance rankings. Returns top N and bottom N "
                "sectors by daily change percentage. Useful for sector rotation analysis.",
    parameters=[
        ToolParameter(
            name="top_n",
            type="integer",
            description="Number of top/bottom sectors to return (default: 10)",
            required=False,
            default=10,
        ),
    ],
    handler=_handle_get_sector_rankings,
    category="market",
    policy=_MARKET_READ_POLICY,
)


def _handle_get_active_market_value() -> dict:
    """Reuse the same frozen active market value context as market review."""
    from src.services.market_series_context import build_amv_context, format_amv_context

    context = build_amv_context()
    if not context:
        return {"status": "unavailable", "message": "本地暂无全市场活跃市值日线"}
    return {
        "status": "stale" if context["stale"] else "available",
        "series": "A 股全市场活跃市值",
        "unit": "亿元",
        "as_of": context["as_of"],
        "target": context["target"],
        "close": context["close"],
        "overview": format_amv_context(context),
        "regime": context["regime"],
        "trade_position": context["trade_position"],
    }


get_active_market_value_tool = ToolDefinition(
    name="get_active_market_value",
    description=(
        "查询本项目指数看板的 A 股全市场活跃市值（AMV、活跃市值指数）及收盘数据日期、"
        "多头/空头区间、持续交易日、新版 MA10 B/S 策略仓位和上次 S 的原因。"
        "用户询问项目的活跃市值或其多空状态时调用；该序列是全市场指标，无需传入证券代码。"
    ),
    parameters=[],
    handler=_handle_get_active_market_value,
    category="market",
    policy=ToolPolicy.declared(read_only=True, side_effects=["db_read"], permissions=["market_data:read"]),
)


ALL_MARKET_TOOLS = [
    get_market_indices_tool,
    get_active_market_value_tool,
    get_sector_rankings_tool,
]
