"""Observation settings and deduplicated close alerts over real SQLite storage."""
from datetime import date, timedelta
from unittest.mock import patch

import pandas as pd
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
