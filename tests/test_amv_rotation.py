from datetime import datetime, timedelta
from types import SimpleNamespace
from contextlib import closing

import pandas as pd
import pytest

from src.services import amv_rotation as rotation


def test_signal_open_account_and_costs():
    codes = list("abcde")
    days = ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"]
    frames = {code: pd.DataFrame(dict(raw_open=[3, 1, .6, .7], open=[1, .5, .6, .7],
                                      volume=100, high=4, low=.1, split=[1, 1, 2, 1], div=0), index=days)
              for code in codes}

    def run(prev, i, signal):
        rows = [dict(code=c, rank=j + 1, close=frames[c].raw_open.iloc[i]) for j, c in enumerate(codes)]
        data = dict(rows=rows, day=days[i], signal=signal, market={"trade_position": {"holding": True}})
        data["account"] = rotation.settle(prev, data, frames)
        return data

    first = run({}, 0, "B")
    assert not first["account"]["positions"]
    assert first["account"]["plan"] == codes
    second = run(first, 1, "")
    assert second["account"]["positions"]["a"]["qty"] == 19900
    assert second["account"]["positions"]["a"]["cost"] == pytest.approx(19901.99)
    third = run(second, 2, "S")
    assert third["account"]["selling"]
    assert third["account"]["positions"]["a"]["qty"] == 39800
    end = run(third, 3, "")["account"]
    assert not end["positions"]
    assert end["equity"] == pytest.approx(100000 + 99500 * (1.4 * .9999 - 1.0001))
    assert end["rounds"] == end["wins"] == 1


def test_market_only_schedule_enqueues_on_failure(monkeypatch):
    import main
    events = []
    now = datetime(2026, 12, 30, 16, 15)
    config = SimpleNamespace(schedule_analysis_scope="market", amv_rotation_group="test")
    monkeypatch.setattr(main, "_run_market_review_only", lambda *a, **kw: events.append("market"))
    monkeypatch.setattr(rotation, "enqueue", lambda cfg, when: events.append(when))
    monkeypatch.setattr("src.services.scheduled_analysis_claim.run_claimed_scheduled_analysis",
                        lambda cfg, args, when, runner: runner(cfg))
    main.run_scheduled_analysis(config, SimpleNamespace(_scheduled_for=now))
    assert events == ["market", now]


def test_retry_and_single_alert(tmp_path, monkeypatch):
    config = SimpleNamespace(database_path=str(tmp_path / "test.db"), schedule_analysis_scope="market",
                             amv_rotation_group="test", schedule_enabled=True)
    now = datetime(2026, 12, 30, 19, 56, tzinfo=rotation.CN)
    sent = []
    calls = []

    def missing(*args, **kwargs):
        calls.append(1)
        raise ValueError("stale")

    monkeypatch.setattr(rotation, "snapshot", missing)
    monkeypatch.setattr("src.notification.NotificationService.send_to_feishu",
                        lambda self, text: sent.append(text) or True)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT INTO rotation VALUES ('test','2026-12-30',0,'waiting',NULL,NULL)")
    for minutes in (0, 1, 4, 6, 25):
        rotation.tick(config, now + timedelta(minutes=minutes))
    assert len(calls) == 2 and len(sent) == 1
    with closing(rotation.journal(config)) as db:
        row = db.execute("SELECT * FROM rotation").fetchone()
        assert row["state"] == "sent" and row["snapshot"] is None


def test_rank_and_persist_without_external_delivery(tmp_path, monkeypatch):
    import sqlite3
    import json
    import numpy as np

    config = SimpleNamespace(database_path=str(tmp_path / "bars.db"), schedule_analysis_scope="market",
                             amv_rotation_group="test", schedule_enabled=True)
    now = datetime(2026, 12, 30, 16, 30, tzinfo=rotation.CN)
    dates = pd.bdate_range(end=now.date(), periods=180).strftime("%Y-%m-%d")
    change = np.sin(np.arange(len(dates))) * .01
    bars = {}
    codes = ["588000", "588080", "159915", "512880", "515880", "518880"]
    for i, code in enumerate(["000300", *codes]):
        price = (1 + change * (-1 if i == 6 else 1)).cumprod()
        bars[code] = pd.DataFrame(dict(close=price, raw_close=price, open=price, high=price + .01,
                                       low=price - .01, volume=100), index=dates)
    with closing(sqlite3.connect(config.database_path)) as db:
        bars["000300"].assign(series_key="amv").to_sql("market_series_daily", db, index_label="date")
    monkeypatch.setattr(rotation, "members", lambda group: codes)
    monkeypatch.setattr(rotation, "build_amv_context", lambda target: dict(
        as_of=str(target), regime=dict(kind=1, days=1), change_pct=4, two_day_pct=5, close=100,
        trade_position=dict(holding=True, last_signal=dict(date=str(target), kind=1))))
    original = rotation.snapshot
    monkeypatch.setattr(rotation, "snapshot", lambda *args, **kw: original(*args, fetch=lambda code, day: bars[code], **kw))
    monkeypatch.setattr(rotation, "interpret", lambda *args: "")
    sent = []

    def fake_send(self, text, **kwargs):
        sent.append((text, kwargs.get("viewmodel")))
        return True

    monkeypatch.setattr("src.notification.NotificationService.send_to_feishu", fake_send)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT INTO rotation VALUES ('test','2026-12-30',0,'waiting',NULL,NULL)")
    rotation.tick(config, now)
    rotation.tick(config, now + timedelta(hours=1))
    with closing(rotation.journal(config)) as db:
        row = db.execute("SELECT * FROM rotation").fetchone()
        assert row["state"] == "sent"
        assert set(json.loads(row["snapshot"])["account"]["plan"]) == set(codes[:-1])
    assert len(sent) == 1
    from src.services.report_viewmodel import MarketReviewViewModel
    assert isinstance(sent[0][1], MarketReviewViewModel)
