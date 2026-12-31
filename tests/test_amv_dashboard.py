import sqlite3
from types import SimpleNamespace

from src.services import amv_dashboard as dashboard


def test_preview_does_not_write_ledger(tmp_path, monkeypatch):
    config = SimpleNamespace(database_path=str(tmp_path / "market.db"), amv_rotation_group="test",
                             schedule_times=["16:15"], schedule_enabled=True, schedule_analysis_scope="market")
    with sqlite3.connect(config.database_path) as db:
        db.execute("CREATE TABLE market_series_daily(series_key TEXT, date TEXT)")
        db.execute("INSERT INTO market_series_daily VALUES ('amv','2025-01-02')")
    monkeypatch.setattr(dashboard.engine, "snapshot", lambda cfg, day, prev: {"day": day})
    monkeypatch.setattr(dashboard.engine, "render", lambda data, group: "preview")
    monkeypatch.setattr(dashboard.engine, "interpret", lambda *args: " summary")
    job = {}
    monkeypatch.setattr(dashboard, "_jobs", {"test": job})
    dashboard._run(config, job)
    result = dashboard.overview(config)
    assert result["history"] == []
    assert result["preview"] == {"state": "done", "data": {"day": "2025-01-02"}, "report": "preview summary"}
