from datetime import date
from types import SimpleNamespace

import pytest

from src.services.rule_backtest_service import RuleBacktestService


def test_rule_backtest_uses_only_past_signals_and_next_open(monkeypatch):
    bars = [{"date": f"2026-11-{day}", "open": 10, "close": day - 10} for day in range(18, 24)]

    def rule(name, history, lines):
        assert name == "规则B1"
        assert history == bars[:len(history)]
        assert len(history) == len(lines)
        return {"status": "matched"}

    monkeypatch.setattr("src.services.rule_backtest_service.evaluate_historical_rule", rule)
    service = RuleBacktestService(SimpleNamespace(detail=lambda *_args, **_kwargs: {
        "bars": bars, "indicators": [{} for _ in bars],
    }))
    result = service.run(code="000513", rule="b1", start=date(2026, 11, 18),
                         end=date(2026, 11, 23), hold_days=2, fee_bps=10)
    trades = result["trades"]
    assert [(trade["signal_date"], trade["entry_date"], trade["exit_date"]) for trade in trades] == [
        ("2026-11-18", "2026-11-19", "2026-11-20"),
        ("2026-11-20", "2026-11-21", "2026-11-22"),
    ]
    assert trades[0]["return_pct"] == pytest.approx((.999 / 1.001 - 1) * 100)
    assert result["overlap_signals"] == 2
    assert result["incomplete_signals"] == 2
    assert result["win_rate"] == 50
