"""Golden formula and recurrence checks for the user-confirmed AMV indicators."""
import math
import pytest
from src.services.market_series_indicators import calculate_indicators, replay_regimes


def bars(closes):
    return [{'date': str(i), 'close': c, 'open': c, 'high': c + 1, 'low': c - 1} for i, c in enumerate(closes)]


def test_trend_full_window_and_no_lookahead():
    rows = bars(list(range(1, 121)))
    result = calculate_indicators(rows)
    assert result[112]['yellow'] is None
    assert result[113]['yellow'] == pytest.approx(87.875)
    assert calculate_indicators(rows[:114])[-1] == result[113]
    ema1 = ema2 = 1
    for c in range(2, 115):
        ema1 = 2 / 11 * c + 9 / 11 * ema1
        ema2 = 2 / 11 * ema1 + 9 / 11 * ema2
    assert result[113]['white'] == pytest.approx(ema2)


def test_brick_recurrence_and_optimized_blue_signal():
    # Explicit TDX SMA seeds; this example produces the first 2/3 reversal blue brick.
    rows = [dict(date=str(i), open=c, close=c, high=h, low=l) for i, (c, h, l) in enumerate([
        (5, 10, 0), (2, 10, 0), (10, 10, 0), (9, 10, 0),
    ])]
    result = calculate_indicators(rows)
    # Initial position=50, VAR1=-40; smoothed difference=90, brick=86.
    assert result[0]['brick'] == pytest.approx(86)
    assert result[1]['brick'] == pytest.approx(233 / 3)  # 77.666666...
    # Check independently using the formula's three SMA recurrences.
    a, b, c = -40.0, 50.0, 50.0
    for index, position in enumerate([50, 20, 100, 90]):
        if index:
            a = (3 * a + 10 - position) / 4
            b = (5 * b + position) / 6
            c = (5 * c + b) / 6
        assert result[index]['brick'] == pytest.approx(max(c - a - 4, 0))
    assert result[2]['brick_blue'] is True
    for point in result:
        if point['brick_blue']:
            assert point['brick_direction'] == 1


def test_zero_range_is_finite_and_equal_bricks_have_no_direction():
    rows = [{'date': str(i), 'open': 10, 'high': 10, 'low': 10, 'close': 10} for i in range(5)]
    result = calculate_indicators(rows)
    assert all(math.isfinite(r['brick']) for r in result)
    assert all(r['brick_direction'] == 0 and not r['brick_blue'] for r in result)


def test_two_day_sum_not_compounded_return():
    rows = bars([100, 102, 104.03, 109, 106])
    thresholds = {'long_daily': .04, 'long_2d': .04, 'short_daily': -.023}
    assert 104.03 / 100 - 1 > .04
    assert replay_regimes(rows, thresholds, 0) == [0, 0, 0, 1, 0]


def test_amv_trade_signals_exit_on_ma10_and_allow_another_entry():
    from src.services.market_series_indicators import amv_ma10_trade_signals

    closes = [100] * 10 + [103, 104.03, 103, 101.5, 100.8, 105, 102]
    bars = [{"date": str(i), "close": close} for i, close in enumerate(closes)]
    assert list(amv_ma10_trade_signals(bars)) == [
        {"date": "11", "kind": 1, "reasons": ["two_day_rise"]},
        {"date": "14", "kind": 0, "reasons": ["below_ma10"]},
        {"date": "15", "kind": 1, "reasons": ["daily_rise"]},
        {"date": "16", "kind": 0, "reasons": ["daily_drop"]},
    ]
