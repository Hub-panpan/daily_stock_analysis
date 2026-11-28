"""Scheduled scope routing and real SQLite occurrence isolation."""
from argparse import Namespace
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

from main import run_scheduled_analysis
from src.config import Config
from src.services.scheduled_analysis_claim import (
    ScheduledAnalysisSkipped,
    claim_scheduled_analysis,
)


@pytest.mark.parametrize("raw,expected", [("full", "full"), (" MARKET ", "market"), ("", "full")])
def test_scope_normalization(raw, expected):
    assert Config(schedule_analysis_scope=raw).schedule_analysis_scope == expected


def test_invalid_scope_is_rejected():
    with pytest.raises(ValueError, match="SCHEDULE_ANALYSIS_SCOPE"):
        Config(schedule_analysis_scope="markets")


def test_market_scope_uses_real_claim_and_preserves_watchlist(tmp_path):
    config = SimpleNamespace(
        schedule_analysis_scope="market", stock_list=["600519"],
        database_path=str(tmp_path / "analysis.db"),
        refresh_stock_list=Mock(side_effect=AssertionError("must not read watchlist")),
        market_review_enabled=False, trading_day_check_enabled=True,
        market_review_region="cn",
    )
    args = Namespace(_scheduled_for=datetime(2026, 11, 25, 16, 15, tzinfo=timezone.utc),
                     no_notify=True, force_run=False)
    with patch("src.core.trading_calendar.get_open_markets_today", return_value={"cn"}), \
         patch("src.core.market_review_runtime.build_market_review_runtime", return_value=(None, None, None)), \
         patch("main._run_market_review_with_shared_lock", return_value="report") as review, \
         patch("main.run_full_analysis") as full:
        assert run_scheduled_analysis(config, args)
        assert review.call_args.kwargs["trigger_source"] == "schedule"
        assert review.call_args.kwargs["send_notification"] is False
        full.assert_not_called()
        config.stock_list.append("000001")
        with pytest.raises(ScheduledAnalysisSkipped):
            run_scheduled_analysis(config, args)
        assert review.call_count == 1
    assert config.stock_list == ["600519", "000001"]
    config.refresh_stock_list.assert_not_called()
    config.schedule_analysis_scope = "full"
    assert claim_scheduled_analysis(config, args, args._scheduled_for)


def test_market_scope_closed_market_skips_before_runtime_setup():
    config = SimpleNamespace(schedule_analysis_scope="market", trading_day_check_enabled=True,
                             market_review_region="cn")
    with patch("src.core.trading_calendar.get_open_markets_today", return_value=set()), \
         patch("src.core.market_review_runtime.build_market_review_runtime") as runtime, \
         patch("main.run_full_analysis") as full:
        assert run_scheduled_analysis(config, Namespace(no_notify=False, force_run=False))
        runtime.assert_not_called()
        full.assert_not_called()


def test_full_scope_retains_default_behavior():
    config = SimpleNamespace()
    args = Namespace()
    with patch("main.run_full_analysis", return_value=True) as full:
        assert run_scheduled_analysis(config, args)
        full.assert_called_once_with(config, args, None, raise_errors=True)


def test_market_scope_failure_is_not_success():
    config = SimpleNamespace(schedule_analysis_scope="market", trading_day_check_enabled=False)
    with patch("src.core.market_review_runtime.build_market_review_runtime", return_value=(None, None, None)), \
         patch("main._run_market_review_with_shared_lock", return_value=None):
        assert run_scheduled_analysis(config, Namespace(no_notify=False)) is False


@pytest.mark.parametrize("raw", ["full", "market"])
def test_scope_loads_from_environment(raw, tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text("")
    with patch.dict("os.environ", {"SCHEDULE_ANALYSIS_SCOPE": raw, "ENV_FILE": str(env_file)}, clear=True), \
         patch("src.config.setup_env"), \
         patch.object(Config, "_parse_litellm_yaml", return_value=[]), \
         patch.object(Config, "_parse_stock_email_groups", return_value=[]):
        assert Config._load_from_env().schedule_analysis_scope == raw
