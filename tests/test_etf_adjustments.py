from datetime import date

import pandas as pd
import pytest
from sqlalchemy import select

from src.services.etf_adjustments import adjust_frame, store_frames, account_trade
from src.services.history_loader import cached_daily_frame
from src.services.rule_backtest_service import replay
from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import DatabaseManager, StockCorporateAction

DATES = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"]


def frame():
    x = pd.DataFrame(index=DATES)
    for k in ("open", "high", "low", "close"):
        x[k] = x["raw_" + k] = [6., 6., 2., 1., .9]
    x["volume"] = x["raw_volume"] = [100, 100, 300, 600, 600]
    x["split"] = [1., 1., 3., 2., 1.]
    x["div"] = [0., 0., 0., 0., .1]
    adjust_frame(x)
    return x


@pytest.fixture
def database(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'prices.db'}")
    assert store_frames(db, {"515880": frame()}) == 5
    return db


def test_raw_storage_asof_and_technical_consumers(database):
    db = database
    obs = WatchlistObservationService(db)
    assert store_frames(db, {"515880": frame()}) == 0
    for day, expected in zip(DATES, [6, 6, 2, 1, .9]):
        bars = obs.detail("515880", "daily", date.fromisoformat(day))["bars"]
        assert [b["close"] for b in bars] == pytest.approx([expected] * len(bars))
    assert obs.detail("515880", "weekly")["bars"][0]["volume"] == 3000
    db.save_daily_data(pd.DataFrame([dict(date=DATES[0], open=.9, high=.9, low=.9, close=.9)]),
                       "515880", "OtherProvider")
    rows = db.get_data_range("515880", date.fromisoformat(DATES[0]), date.fromisoformat(DATES[-1]))
    assert rows[0].close == 6 and rows[0].volume == 100
    adjusted = cached_daily_frame(rows)
    assert adjusted.close.tolist() == pytest.approx([.9] * 5)
    assert adjusted.volume.tolist() == [600] * 5
    assert rows[0].close == 6


def test_trade_cash_dividend_not_reinvested(database):
    bars = WatchlistObservationService(database).detail("515880", "daily")["bars"]
    trade = replay(bars, "515880", "B1", date.fromisoformat(DATES[0]), date.fromisoformat(DATES[-1]),
                   4, 1, [], [(0, "matched")])["trades"][0]
    assert trade["entry_price"] == pytest.approx(6)
    assert trade["exit_price"] == pytest.approx(.9)
    assert trade["return_pct"] == pytest.approx(((5.4 * .9999 + .6) / 6.0006 - 1) * 100)
    result = account_trade(bars, 1, 4, .9, [
        dict(date=DATES[2], portion=50, price=.9), dict(date=DATES[4], portion=50, price=.9)
    ], 0, 0, .9)
    assert [f["price"] for f in result["fills"]] == pytest.approx([2, .9])
    assert result["return_pct"] == pytest.approx(0)


def test_event_conflict_rolls_back_batch(database):
    x = frame()
    x.loc[DATES[2], "split"] = 1
    with pytest.raises(ValueError, match="Missing previously"):
        store_frames(database, {"588000": frame(), "515880": x})
    with database.get_session() as session:
        assert len(session.scalars(select(StockCorporateAction)).all()) == 3
    assert not database.get_data_range("588000", date.fromisoformat(DATES[0]), date.fromisoformat(DATES[-1]))


def test_reject_unexplained_jump():
    x = frame()
    x.loc[DATES[2], "split"] = 1.
    with pytest.raises(ValueError, match="reconciliation"):
        adjust_frame(x)


def test_refresh_reconciles_raw_closes_and_missing_yahoo_quote(monkeypatch):
    from types import SimpleNamespace
    from src.services import amv_rotation
    import yfinance

    x = frame()
    raw = [{"day": day, **{k: x.loc[day, "raw_" + k] for k in ("open", "high", "low", "close", "volume")}}
           for day in DATES]
    reference = [[r["day"], r["open"], r["close"]] for r in raw]
    yahoo = pd.DataFrame({"Stock Splits": [0, 0, 3, 2, 0], "Dividends": [0, 0, 0, 0, .1],
                          "Close": [1, 1, 1, 1, float("nan")]}, index=pd.to_datetime(DATES))
    monkeypatch.setattr(yfinance, "Ticker", lambda symbol: SimpleNamespace(history=lambda **kw: yahoo.copy()))

    def response(url, params, timeout):
        payload = raw if "symbol" in params else {"data": {"sh515880": {"day": reference}}}
        return SimpleNamespace(json=lambda: payload, raise_for_status=lambda: None)

    monkeypatch.setattr(amv_rotation.requests, "get", response)
    result = amv_rotation.prices("515880", DATES[-1])
    assert result.close.tolist() == pytest.approx([.9] * 5)
    reference[-1][2] = .91
    with pytest.raises(ValueError, match="reconciliation"):
        amv_rotation.prices("515880", DATES[-1])


def test_verified_preview_never_substitutes_a_stale_day(database):
    from src.services.etf_adjustments import verified_frame
    assert verified_frame(database, "515880", "2026-01-12") is None
    assert verified_frame(database, "515880", DATES[2]).close.tolist() == pytest.approx([2] * 3)
    x = verified_frame(database, "515880", DATES[-1])
    assert x.raw_close.tolist() == [6, 6, 2, 1, .9]
    assert x.close.tolist() == pytest.approx([.9] * 5)
