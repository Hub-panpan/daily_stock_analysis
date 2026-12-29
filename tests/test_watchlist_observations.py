"""Observation settings and deduplicated close alerts over real SQLite storage."""
from datetime import date, datetime, timedelta
from unittest.mock import patch

import pandas as pd
import pytest
from sqlalchemy import select

from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import AlertTriggerRecord, DatabaseManager


def test_watchlist_observation_close_alert_and_retry(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'observations.db'}")
    service = WatchlistObservationService(db)
    day = date(2026, 11, 18)
    code = "600519"
    with patch.object(service, "_target", return_value=day):
        service.save(code, group="消费", note="观察", target=11, stop=8)
    dates = [day + timedelta(days=i) for i in range(3)]
    frame = pd.DataFrame([{"date": d, "open": c, "close": c, "low": c, "high": c, "volume": 100}
                          for d, c in zip(dates, [13, 11, 12])])
    with patch.object(service, "_target", return_value=dates[-1]), patch(
        "data_provider.base.DataFetcherManager.get_daily_data", return_value=(frame, "test")
    ):
        service.refresh(code)
        service.refresh(code)
        result = service.detail(code, "weekly")
    assert result["alerts"] == ["target"]
    assert result["group"] == "消费" and result["note"] == "观察"
    assert result["reference_price"] is None
    assert len(result["bars"]) == 1
    assert result["indicators"][0]["date"] == result["bars"][0]["date"]
    assert result["indicators"][0]["white"] == 12
    assert result["indicators"][0]["yellow"] is None
    with db.get_session() as session:
        triggers = session.scalars(select(AlertTriggerRecord)).all()
        assert len(triggers) == 1
        assert triggers[0].data_timestamp.date() == dates[1]


def test_saved_group_names_are_included_without_frontend_index(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'names.db'}")
    service = WatchlistObservationService(db)
    codes = ['603338', '603366', '000039.SZ']
    service.assign_group_if_empty(codes, '20261126保存')
    with patch.object(service, '_target', return_value=date(2026, 11, 26)):
        rows = service.list(codes)
        detail = service.detail('603338', 'daily')
        missing = service.list(['999999'])[0]
    assert [row['name'] for row in rows] == ['浙江鼎力', '日出东方', '中集集团']
    assert all(row['group'] == '20261126保存' for row in rows)
    assert detail['name'] == '浙江鼎力'
    assert missing['name'] is None and missing['code'] == '999999'

def test_join_performance_uses_local_join_close_for_existing_observation(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'baseline.db'}")
    service = WatchlistObservationService(db)
    code = "600715"
    joined = date(2026, 10, 26)
    latest = date(2026, 12, 2)
    with patch("src.services.watchlist_observation_service.datetime") as clock:
        clock.now.return_value = datetime(2026, 10, 26, 19)
        service.assign_group_if_empty([code], "测试")
    def save_bar(day, close, source):
        frame = pd.DataFrame([{"date": day, "open": close, "high": close, "low": close, "close": close, "volume": 100}])
        db.save_daily_data(frame, code, data_source=source)
    save_bar(joined, 10., "test")
    save_bar(latest, 11., "test")
    with patch.object(service, "_target", return_value=latest):
        row = service.list([code])[0]
        assert row["reference_date"] == joined
        assert row["performance"] == pytest.approx(10)
        assert service.detail(code, "daily", joined - timedelta(days=1))["performance"] is None
        save_bar(latest, 12., "other")
        assert service.list([code])[0]["performance"] is None


def test_watchlist_performance_checks_each_source_transition(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'switch.db'}")
    service = WatchlistObservationService(db)
    code = "600801"
    with patch("src.services.watchlist_observation_service.datetime") as clock:
        clock.now.return_value = datetime(2026, 10, 26, 19)
        service.assign_group_if_empty([code], "测试")

    def save(day, close, change, source):
        db.save_daily_data(pd.DataFrame([dict(date=day, close=close, open=close, high=close, low=close,
                                               volume=100, pct_chg=change)]), code, data_source=source)

    latest = date(2026, 12, 2)
    save(date(2026, 10, 26), 24.94, 0, "AkshareFetcher")
    save(date(2026, 10, 27), 25.55, 2.45, "EfinanceFetcher")
    save(latest, 27.14, 6.22, "SinaClose")
    with patch.object(service, "_target", return_value=latest):
        expected = (27.14 / 24.94 - 1) * 100
        assert service.list([code])[0]["performance"] == pytest.approx(expected)
        assert service.detail(code, "daily")["performance"] == pytest.approx(expected)
        save(date(2026, 10, 27), 25.55, -2, "EfinanceFetcher")
        assert service.list([code])[0]["performance"] is None
