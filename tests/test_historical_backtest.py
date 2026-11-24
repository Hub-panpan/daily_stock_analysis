from types import SimpleNamespace

import pytest

from api.v1.schemas.historical_backtest import HistoricalBacktestRequest
from src.services.historical_backtest_service import HistoricalBacktestService
from src.services.market_series_indicators import calculate_indicators


def replay(prices, **settings):
    bars = [
        {"date": f"2025-02-{day:02}", "open": opening, "low": low, "high": high,
         "close": close, "volume": 100, "change_pct": 0}
        for day, (opening, low, high, close) in enumerate(prices, 10)
    ]
    observations = SimpleNamespace(detail=lambda *_args, **_kwargs: {
        "bars": bars, "indicators": calculate_indicators(bars),
    })
    config = HistoricalBacktestRequest(
        codes=["159842"], asset="etf", start=bars[0]["date"], end=bars[-1]["date"],
        entry_groups=[{"conditions": [{"kind": "indicator", "key": "close", "operator": "gt", "value": 0}]}],
        **settings,
    )
    return HistoricalBacktestService(observations=observations).run(config)["symbols"][0]


def test_stop_takes_precedence_over_profit_and_respects_gap():
    result = replay([(100, 99, 101, 100), (100, 94, 120, 110), (100, 94, 120, 110),
                     (100, 98, 103, 100), (92, 90, 112, 107)],
                    stop_loss=5, take_profit=[{"gain": 10, "portion": 100}])
    assert [[(f["date"], f["reason"], f["price"]) for f in trade["fills"]] for trade in result["trades"]] == [
        [("2025-02-12", "stop_loss", 95)], [("2025-02-14", "stop_loss", 92)],
    ]
    assert result["trades"][1]["signal_date"] == "2025-02-12"
    assert result["return_pct"] == pytest.approx((.95 * .92 - 1) * 100)


def test_partial_exit_uses_initial_position():
    result = replay([(100, 98, 103, 100), (100, 98, 102, 100), (100, 100, 112, 111),
                     (104, 98, 106, 99), (100, 94, 110, 108)],
                    take_profit=[{"gain": 10, "portion": 25}],
                    reductions=[{"kind": "didi", "portion": 50}], stop_loss=5)
    trade, = result["trades"]
    assert [(f["reason"], f["portion"]) for f in trade["fills"]] == [
        ("take_profit:1", 25), ("all:didi", 50), ("stop_loss", 25),
    ]
    assert trade["return_pct"] == pytest.approx(0.25 * 10 - 0.5 - 0.25 * 5)
    assert trade["signal_date"] == "2025-02-10"
    assert trade["entry_date"] == "2025-02-11"


def test_close_entry_cannot_use_intraday_prices_from_before_its_entry():
    result = replay([(100, 60, 140, 100), (100, 98, 102, 101)], entry="close", stop_loss=5)
    trade, = result["trades"]
    assert [(f["reason"], f["date"]) for f in trade["fills"]] == [("end", "2025-02-11")]


def test_grouped_stop_requires_all_members_before_exiting():
    prices = [(100, 99, 101, 100), (100, 99, 101, 100),
              (100, 97, 101, 100), (100, 94, 101, 100)]
    result = replay(prices, stop_loss=5, stop_loss_group=1, stop_groups={"1": "all"},
                    stop_lines=[{"line": "ma", "ma_period": 2, "below": 2, "group": 1}])
    trade, = result["trades"]
    fill, = trade["fills"]
    assert (fill["date"], fill["price"], fill["reason"]) == ("2025-02-13", 95, "stop_loss")


@pytest.mark.parametrize(("trigger", "reason", "fill_price"),
                         [("touch", "all:ma", 98), ("close", "end", 100)])
def test_moving_average_exit_respects_trigger(trigger, reason, fill_price):
    result = replay([(100, 99, 101, 100), (100, 99, 101, 100), (100, 97, 101, 100)],
                    trigger=trigger, reductions=[{"kind": "ma", "ma_period": 2, "below": 2}])
    trade, = result["trades"]
    fill, = trade["fills"]
    assert (fill["reason"], fill["price"]) == (reason, fill_price)
