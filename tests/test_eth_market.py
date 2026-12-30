from datetime import datetime, timezone

import pytest

from src.services.eth_market import QuoteUnavailable, parse_bars


def rows():
    day = 86400000
    return [[i * day, '10', '12', '9', '11', '100', (i + 1) * day - 1] for i in range(4)]


def test_eth_excludes_open_session():
    bars, quote = parse_bars(rows(), datetime(1970, 1, 4, tzinfo=timezone.utc))
    assert bars[-1]['date'] == '1970-01-03'
    assert quote['date'] == '1970-01-04'
    assert quote['change_pct'] == 0


@pytest.mark.parametrize('bad', [rows()[:-1], rows()[:1] + rows()[2:], rows() + rows()[-1:]])
def test_eth_rejects_stale_missing_or_duplicate_bars(bad):
    with pytest.raises(QuoteUnavailable):
        parse_bars(bad, datetime(1970, 1, 4, tzinfo=timezone.utc))


def test_eth_weekly_excludes_both_partial_weeks():
    from datetime import timedelta
    from src.services.eth_market import weekly_snapshot

    bars = [dict(date=(datetime(2026, 12, 2) + timedelta(days=i)).date().isoformat(),
                 open=10, high=12, low=9, close=11, volume=2) for i in range(18)]
    assert weekly_snapshot(bars[:11]) is None
    weekly = weekly_snapshot(bars)
    assert weekly["date"] == "2026-12-13"
    assert len(weekly["bars"]) == 1
    assert weekly["bars"][0]["volume"] == 14
    assert weekly["rules"][0]["name"] == "周线B1"


def test_four_hour_chart_matches_alerts(monkeypatch):
    from math import sin
    from src.services import eth_market, eth_monitor

    bars = [dict(opened=i*14400, date=str(i), open=10, high=12, low=8,
                 close=10+1.9*sin(i/3), volume=1) for i in range(160)]
    monkeypatch.setattr(eth_market, "_four_cache", {})
    monkeypatch.setattr("src.storage.get_db", lambda: None)
    monkeypatch.setattr(eth_monitor, "market", lambda *_: (bars, {}))
    result = eth_market.four_hour_snapshot()
    assert eth_market.four_hour_snapshot() is result
    assert eth_market.four_hour_snapshot("BTCUSDT") is not result
    assert result["bars"][3]["date"] == "1970-01-02 00:00"
    markers = {m["date"]: m["rules"] for m in result["signals"]["markers"] if m["group"] != "short_double"}
    assert markers and len(set(b["date"] for b in result["bars"])) == len(bars)
    for i in range(113, len(bars)):
        hits = eth_monitor.confirmations(bars[:i+1])
        expected = [name for key, name in (("kdj", "4H KDJ转头"), ("brick", "4H 砖形图转红")) if hits[key]]
        assert markers.get(result["bars"][i]["date"], []) == expected
    assert [r["name"] for r in result["rules"][:2] if r["status"] == "matched"] == expected
    assert len(result["rules"]) == 6
    assert (result["rules"][2]["status"] == "matched") == (len(expected) == 2)


@pytest.mark.parametrize("j,prior,current,expected", [
    ([75, 85, 78], 1, -1, True),
    ([85, 85, 78], 0, -1, True),
    ([75, 80, 78], 1, -1, False),
    ([90, 85, 78], 1, -1, False),
    ([75, 85, 86], 1, -1, False),
    ([75, 85, 78], -1, -1, False),
    ([75, 85, 78], 1, 0, False),
])
def test_short_double_requires_simultaneous_turn(j, prior, current, expected):
    from src.services.eth_market import short_confirmation_at

    lines = [dict(brick_direction=x) for x in (1, prior, current)]
    assert short_confirmation_at(j, lines, 2) is expected


@pytest.mark.parametrize("j,prior,current,matched", [
    ([25, 12, 24], -1, 1, [0, 1, 2]),
    ([70, 89, 78], 1, -1, [3, 4, 5]),
    ([25, 12, 24], 1, 1, [0]),
    ([35, 42, 39], 1, -1, [4]),
])
def test_four_hour_diagnosis(j, prior, current, matched):
    from src.services import eth_market
    lines = [dict(brick_direction=x) for x in (0, prior, current)]
    rules = eth_market._four_hour_rules(j, lines)
    assert [i for i, rule in enumerate(rules) if rule["status"] == "matched"] == matched
