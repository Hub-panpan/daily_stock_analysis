from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src.services import eth_monitor as m
from src.storage import Base, EthMonitor, CryptoPaperTrade, AlertNotificationRecord


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return SimpleNamespace(get_session=sessionmaker(engine, autoflush=False))


def settings():
    cfg = m.Settings(enabled=True)
    for p in cfg.plans.values():
        p.enabled = True
    return cfg


def test_restored_and_deduplicated(db, monkeypatch):
    now = datetime(2026, 12, 21, 0, 5, tzinfo=timezone.utc)
    end = int(now.timestamp()) - 300
    cfg = settings()
    m.configure(db, cfg, now - timedelta(hours=1))
    monkeypatch.setattr(m, "daily_rules", lambda _: (["规则B1宽松版", "规则B1"], dict(white=2, yellow=1), 10, 1))
    monkeypatch.setattr(m, "confirmations", lambda _: dict(kdj=True, brick=True))
    daily = [dict(opened=end - m.DAY, close=100, change_pct=1, date="2026-12-20")]

    def bar(t):
        return dict(opened=t, open=100, high=101, low=99, close=100)

    def step(boundary, low=99):
        with db.get_session() as session:
            row = session.get(EthMonitor, 1)
            state = m.deepcopy(row.state)
            m.advance(session, state, cfg, daily, [bar(boundary - i * m.FOUR) for i in range(120, 0, -1)],
                      dict(bar(boundary), low=low), datetime.fromtimestamp(boundary + 300, timezone.utc))
            row.state = state
            session.commit()
            return state

    first = step(end)
    assert set(first["open"]) == {"A", "D"} and set(first["pending"]) == {"B", "C"}
    assert len(step(end)["outbox"]) == 1
    assert set(step(end + m.FOUR)["open"]) == set("ABCD")
    assert set(step(end + m.FOUR, low=94)["open"]) == {"D"}
    step(end + m.FOUR, low=94)
    with db.get_session() as session:
        assert session.query(CryptoPaperTrade).count() == 4
    assert len(m.status(db)["trades"]) == 3
    with pytest.raises(ValueError):
        m.configure(db, m.Settings(), now)
    calls = []
    monkeypatch.setattr("src.notification_sender.feishu_sender.FeishuSender.send_to_feishu",
                        lambda self, text, **kwargs: calls.append(text) or len(calls) > 1)
    m.deliver(db, now)
    m.deliver(db, now)
    assert len(calls) == 1
    m.deliver(db, now + timedelta(minutes=5))
    assert calls[0] == calls[1]
    with db.get_session() as session:
        assert session.query(AlertNotificationRecord).count() == 2


def test_stop_first_and_trailing():
    p = m.Plan(activate=10, trail=5, stop=15)
    trade = m.order("D", p, 0, 100)
    candle = dict(opened=m.DAY - m.FOUR, open=100, low=90, high=120)
    assert m.evaluate_exit(trade, candle) is None and trade["stop"] == 85
    assert m.evaluate_exit(trade, candle, 117) is None and trade["stop"] == 114
    assert m.evaluate_exit(trade, dict(candle, open=110)) == ("移动止盈", 110)
    trade = m.order("A", m.Plan(target=10), 0, 100)
    assert m.evaluate_exit(trade, candle) == ("止损", 95)


def test_market_incremental(db, monkeypatch):
    now = datetime(2026, 12, 21, tzinfo=timezone.utc)
    calls = []

    def fetch(period, step, limit, at, symbol):
        calls.append(limit)
        rows = [dict(opened=int(at.timestamp()) - i * step, close=100, open=100, high=101, low=99, volume=1,
                     date=(at - timedelta(days=i)).date().isoformat()) for i in range(limit - 1, -1, -1)]
        return rows[:-1], rows[-1]

    monkeypatch.setattr(m, "fetch_bars", fetch)
    for at in (now, now, now + timedelta(days=1)):
        bars, quote = m.market(db, "1d", at)
        assert len(bars) == 999 and bars[-1]["opened"] + m.DAY == quote["opened"]
    for symbol in ("BTCUSDT", "DOGEUSDT", "BNBUSDT"):
        m.market(db, "1d", now, symbol)
        m.market(db, "1d", now, symbol)
    assert calls == [1000, 3, 3] + [1000, 3] * 3
