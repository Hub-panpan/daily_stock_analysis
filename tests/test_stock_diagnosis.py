from datetime import date, timedelta
from unittest.mock import patch

import pandas as pd

from src.services.stock_diagnosis_service import StockDiagnosisService, _b1_volume_factor, _factor
from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import DatabaseManager, RuleMarketSnapshot


def test_diagnosis_reads_local_history_as_of_and_preserves_unknown_factors(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'diagnosis.db'}")
    observations = WatchlistObservationService(db)
    service = StockDiagnosisService(observations)
    first = date(2026, 1, 5)
    frame = pd.DataFrame([
        {"date": first + timedelta(days=i), "open": 10, "close": 10 + i / 100,
         "low": 9, "high": 12, "volume": 1000}
        for i in range(150)
    ])
    db.save_daily_data(frame, "601668", data_source="test")
    as_of = first + timedelta(days=144)
    with db.get_session() as session:
        session.add(RuleMarketSnapshot(day=as_of, quotes={"601668": {
            "price": 11.44, "total_mv": 123, "circ_mv": 100, "turnover_rate": 1.76,
        }}))
        session.commit()
    with patch.object(observations, "_target", return_value=first + timedelta(days=149)):
        result = service.detail("601668", "weekly", as_of, include_market=True)
        assert (result["total_mv"], result["circ_mv"], result["turnover_rate"]) == (123, 100, 1.76)
        assert service.detail("601668", "daily", include_market=True)["total_mv"] is None
        missing = service.detail("01810", "daily")

    assert result["date"] == as_of
    assert result["bars"][-1]["period_end"] == as_of.isoformat()
    assert len(result["rules"]) == 10
    duration = next(rule for rule in result["rules"] if rule["name"] == "规则Tepu")["factors"][1]
    assert (duration["operator"], duration["threshold"], duration["status"]) == (">=", 10, "unverified")
    daily_b1 = result["rules"][3]
    weekly_b1 = result["rules"][4]
    assert daily_b1["factors"][2]["status"] == "failed"
    assert daily_b1["factors"][2]["actual"] == 1
    assert weekly_b1["factors"][2]["status"] == "insufficient"
    assert daily_b1["factors"][4]["status"] == "disabled"
    assert weekly_b1["factors"][4]["status"] == "insufficient"
    assert missing["bars"] == []
    assert missing["rules"][3]["status"] == "insufficient"
    assert _factor("J", 13, "<", 13)["status"] == "failed"


def test_chart_signals_merge_b1_variants_and_exclude_pending_rules():
    from src.services.stock_diagnosis_service import _rule, _signal_history, _unknown

    bars = [{"date": "2026-11-19", "close": 10}, {"date": "2026-11-20", "close": 11}]
    lines = [{}, {}]
    passed = [_factor("阈值", 1, ">", 0)]
    rules = {
        "规则B1": _rule("规则B1", passed),
        "规则B1宽松版": _rule("规则B1宽松版", passed),
        "规则B2": _rule("规则B2", [_unknown("量能", "待核实")]),
        "规则B3": _rule("规则B3", [_unknown("条件", "待核实")]),
    }

    def evaluate(prefix, indicators, change):
        assert prefix == bars[:1]
        assert indicators == lines[:1]
        assert change is None
        return {**rules, "规则B1": _rule("规则B1", [_factor("阈值", 0, ">", 0)])}

    result = _signal_history(bars, lines, rules, evaluate)
    assert result["groups"][1]["pending"] == ["规则B2"]
    assert result["markers"] == [
        {"date": "2026-11-19", "group": "B1", "rules": ["规则B1宽松版"]},
        {"date": "2026-11-20", "group": "B1", "rules": ["规则B1", "规则B1宽松版"]},
    ]



def test_b1_volume_uses_most_recent_30_bars_and_inclusive_threshold():
    bars = [{"volume": value} for value in [999, 10, 10, 10] + [15] * 24 + [24, 24, 24]]
    evidence = _b1_volume_factor(bars)
    assert evidence["top3_avg"] == 24
    assert evidence["low3_avg"] == 10
    assert evidence["actual"] == 2.4
    assert evidence["status"] == "passed"
    assert _b1_volume_factor(bars[-29:])["status"] == "insufficient"


def test_red_brick_requires_reversal_strength_and_gain_cap():
    from src.services.stock_diagnosis_service import _red_brick_rule

    bars = [{"close": 22.97}] * 144
    lines = [
        {"brick_previous": None, "brick": 115.153, "brick_direction": 0},
        {"brick_previous": 115.153, "brick": 113.051, "brick_direction": -1},
        {"brick_previous": 113.051, "brick": 123.004, "brick_direction": 1, "yellow": 20.07},
    ]
    matched = _red_brick_rule(bars, lines, 3.89)
    assert matched["status"] == "matched"
    assert "绿砖" in matched["factors"][3]["evidence"]
    assert round(matched["factors"][4]["actual"], 2) == 4.74
    over_cap = _red_brick_rule(bars, lines, 8.21)
    assert over_cap["status"] == "unmatched"
    assert [f["name"] for f in over_cap["factors"] if f["status"] == "failed"] == ["K线涨幅约束（%）"]
    lines[-2]["brick_direction"] = 1
    assert _red_brick_rule(bars, lines, 3.89)["factors"][3]["status"] == "failed"


def test_s1_requires_strict_new_volume_high_and_bearish_close():
    from src.services.stock_diagnosis_service import _s1_markers

    bars = [
        {"date": str(index), "open": 10, "close": 11, "volume": 1000 if index == 0 else 50}
        for index in range(31)
    ]
    bars.extend([
        {"date": "31", "open": 10, "close": 9, "volume": 50},
        {"date": "32", "open": 10, "close": 9, "volume": 51},
        {"date": "33", "open": 10, "close": 9, "volume": 52},
    ])
    signals = _s1_markers(bars)
    assert [signal["date"] for signal in signals] == ["32", "33"]
    assert signals[0]["lookback"] == 30
    assert signals[0]["prior_max_volume"] == 50


def test_single_needle_uses_highest_close_and_requires_both_rsv_conditions():
    from src.services.stock_diagnosis_service import _single_needle_rule

    bars = ([{"low": 0, "close": 10, "high": 25}] * 21
            + [{"low": 5, "close": 10, "high": 20}] * 2
            + [{"low": 5, "close": 6, "high": 12}])
    matched = _single_needle_rule(bars)
    assert matched["status"] == "matched"
    assert [factor["actual"] for factor in matched["factors"]] == [20, 60]
    assert _single_needle_rule(bars[-3:])["status"] == "insufficient"
    bars[-1]["close"] = 6.5
    assert _single_needle_rule(bars)["status"] == "unmatched"


def test_tepu_volume_ratio_uses_previous_five_bars():
    from src.services.stock_diagnosis_service import _tepu_breakout_factor

    bars = [{"volume": 999}] + [{"volume": 10}] * 5 + [{"volume": 12}]
    factor = _tepu_breakout_factor(bars, 3)
    assert factor["actual"] == factor["threshold"] == 1.2
    assert factor["status"] == "unverified"
    assert "量比已通过" in factor["reason"]
    bars[-1]["volume"] = 11
    assert _tepu_breakout_factor(bars, 3)["status"] == "failed"
    assert _tepu_breakout_factor(bars[-5:], 3)["status"] == "insufficient"


def test_bottom_violent_k_implements_volume_pillar_conditions_without_yaml_runtime():
    from src.services.stock_diagnosis_service import _bottom_violent_k_rule

    bars = []
    previous = 10.0
    pillar_indices = {55, 60, 65}
    for index in range(70):
        positive = index % 2 == 1 or index in pillar_indices
        close = previous + (0.08 if positive else -0.02)
        volume = 260 if index in pillar_indices else (140 if positive else 40)
        bars.append({
            "date": f"2026-01-{index + 1:02d}",
            "open": close - 0.05 if positive else close + 0.05,
            "high": close + 0.1,
            "low": close - 0.1,
            "close": close,
            "volume": volume,
        })
        previous = close

    with patch("src.services.stock_diagnosis_service._latest", return_value=10):
        rule = _bottom_violent_k_rule(bars)

    assert rule["status"] == "matched"
    assert [factor["status"] for factor in rule["factors"]] == ["passed"] * 5
    assert "倍量阳柱" in rule["factors"][-1]["evidence"]
    assert "2026-01-56" in rule["factors"][-1]["evidence"]

    bars[-1]["close"] = bars[-2]["close"] - 0.01
    bars[-1]["open"] = bars[-1]["close"] + 0.05
    bars[-1]["volume"] = bars[-2]["volume"] * 2
    with patch("src.services.stock_diagnosis_service._latest", return_value=10):
        failed = _bottom_violent_k_rule(bars)
    assert failed["status"] == "unmatched"
    assert failed["factors"][2]["status"] == "failed"


def test_bottom_violent_k_requires_history_for_each_28_day_volume_average():
    from src.services.stock_diagnosis_service import _bottom_violent_k_rule

    bars = [{"open": 1, "high": 1, "low": 1, "close": 1, "volume": 1}] * 66
    rule = _bottom_violent_k_rule(bars)
    assert rule["status"] == "insufficient"
    assert rule["factors"][0]["threshold"] == 67


def test_b2_uses_local_first_version_thresholds():
    from src.services.stock_diagnosis_service import _b2_rule

    bars = [{"volume": 10}] * 4 + [{"volume": 20, "high": 4.11, "open": 3.76, "close": 4}]
    inputs = (41.51, None, 3.682, 3.668, 4, None, None, 8.31, 45.94)
    rule = _b2_rule(bars, inputs, 5.31)

    assert rule["status"] == "matched"
    assert all(factor["status"] == "passed" for factor in rule["factors"])
    assert "前一日 J 8.31" in rule["factors"][1]["evidence"]
    assert "五根均量 12" in rule["factors"][3]["evidence"]
    assert "上影线 0.110" in rule["factors"][4]["evidence"]
    assert _b2_rule(bars, inputs, 4)["status"] == "unmatched"
    bars[-1]["high"] = 4.12
    assert _b2_rule(bars, inputs, 5.31)["factors"][-1]["status"] == "passed"
    bars[-1]["high"] = 4.13
    assert _b2_rule(bars, inputs, 5.31)["factors"][-1]["status"] == "failed"
    bars[-1]["volume"] = 10
    assert _b2_rule(bars, inputs, 5.31)["factors"][3]["status"] == "failed"


def test_b3_reuses_real_b2_and_only_marks_the_first_valid_follow_through():
    from src.services.market_series_indicators import calculate_indicators
    from src.services.stock_diagnosis_service import evaluate_historical_rule

    closes = [10 + i * .02 for i in range(120)] + [12.20, 11.90, 12.55]
    bars = [
        {
            "date": (date(2025, 1, 1) + timedelta(days=i)).isoformat(),
            "open": close - .15, "close": close, "high": close + .04, "low": close - .18,
            "volume": 200 if i == len(closes) - 1 else 100,
            "change_pct": (close / closes[i - 1] - 1) * 100 if i else None,
        }
        for i, close in enumerate(closes)
    ]
    assert evaluate_historical_rule("规则B2", bars, calculate_indicators(bars))["status"] == "matched"

    first = {
        "date": "2025-05-04", "open": 12.56, "close": 12.59, "high": 12.59,
        "low": 12.50, "volume": 50, "change_pct": .32,
    }

    def screen(*following):
        history = bars + list(following)
        return evaluate_historical_rule("规则B3", history, calculate_indicators(history))

    assert screen(first)["status"] == "matched"
    second = {**first, "date": "2025-05-05", "open": 12.60, "close": 12.62, "high": 12.63}
    duplicate = screen(first, second)
    assert [f["name"] for f in duplicate["factors"] if f["status"] == "failed"] == ["同一 B2 首次接力"]

    pause = {**first, "open": 12.57, "close": 12.54, "change_pct": -.08}
    assert screen(pause, second)["status"] == "matched"
    broken = screen({**first, "low": 12.45}, second)
    assert broken["status"] == "unmatched"
    assert broken["factors"][1]["status"] == "failed"
    third = {**second, "date": "2025-05-06"}
    assert screen(pause, second, third)["factors"][0]["status"] == "failed"
