from datetime import date, timedelta

import pytest
import requests

from src.services import etf_heat as heat


def test_pool_ranking_and_validation(monkeypatch):
    pool = dict(indexes=[dict(type=k) for k in ("tradeCode", "etfName", "subMarket")],
                itemList=[["588000", "科创", "20"], ["159530", "机器人", "36"]], total=2)
    metrics = dict(indexes=[dict(index_id=heat._HEAT)], data=[
        dict(code="36:159530", values=[dict(idx=0, value=20)]),
        dict(code="20:588000", values=[dict(idx=0, value=10)])])

    def post(session, path, payload):
        if path.endswith("query"):
            return pool
        assert payload["code_selectors"]["include"][0]["values"] == ["20:588000", "36:159530"]
        return metrics

    monkeypatch.setattr(heat, "_post", post)
    assert heat.fetch(None, "t0")["rows"]["159530"]["rank"] == 1
    metrics["data"].reverse()
    with pytest.raises(ValueError):
        heat.fetch(None, "t0")
    metrics["data"].pop()
    with pytest.raises(ValueError):
        heat.fetch(None, "t0")


def test_history_no_future_or_synthetic_rank(monkeypatch, tmp_path):
    monkeypatch.setattr(heat.cache, "etf_name_path", lambda: tmp_path / "names")
    day = date(2026, 12, 30)
    for offset, rank in enumerate([7, 2]):
        stamp = str(day + timedelta(days=offset))
        heat.cache.write("heat-" + stamp, {"hotRank": dict(captured=stamp, rows={
            "588000": dict(heat=100 + offset, rank=rank)})})
    assert not heat.rankings(day - timedelta(days=1))
    assert heat.rankings(day)["hotRank"]["rows"]["588000"]["move"] is None
    row = heat.rankings(day + timedelta(days=1))["hotRank"]["rows"]["588000"]
    assert (row["move"], row["streak"], row["trend"]) == (5, 2, [None, None, None, 100, 101])


def test_partial_outage_preserves_other_lists_and_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(heat.cache, "etf_name_path", lambda: tmp_path / "names")
    before = heat.datetime.now(heat._zone).date() - timedelta(days=1)
    heat.cache.write("heat-" + str(before), {"cross": dict(captured=str(before), rows={})})

    def fetch(session, kind):
        if kind == "cross":
            raise requests.Timeout()
        return dict(size=1, rows={"588000": dict(rank=1, heat=23)})

    monkeypatch.setattr(heat, "fetch", fetch)
    assert heat.refresh() == ["cross"]
    assert heat.rankings()["cross"]["stale"]
    assert not heat.rankings()["t0"]["stale"]


def test_only_manual_refresh_fetches_all_lists_even_on_repeat(monkeypatch, tmp_path):
    from api.v1.endpoints import etf

    monkeypatch.setattr(heat.cache, "etf_name_path", lambda: tmp_path / "names")
    monkeypatch.setattr(heat.cache, "_attempt", {})
    today = heat.datetime.now(heat._zone).date()
    prior = today - timedelta(days=1)
    monkeypatch.setattr(heat.cache, "get_effective_trading_date", lambda _: today)
    monkeypatch.setattr(heat.cache, "screen", lambda *_: {"failed": 0, "results": []})
    calls = []
    monkeypatch.setattr(heat.cache, "refresh", lambda d, n, force=False: calls.append((d, n, force)) or [])
    monkeypatch.setattr(heat.cache, "supplement", lambda db, d, force=False: calls.append((d, force)) or [])
    fetched = []

    def fetch(session, kind):
        fetched.append(kind)
        return dict(size=1, rows={"588000": dict(rank=1, heat=len(fetched))})

    monkeypatch.setattr(heat, "fetch", fetch)
    monkeypatch.setattr("src.storage.get_db", lambda: None)
    heat.cache.auto_update()
    assert calls == [(today, 3, False), (today, False)]
    assert heat.rankings() == {} and not fetched
    for d in (None, None, prior):
        assert etf.refresh(d, 5, None)["errors"] == []
        assert calls[-2:] == [(d or today, 6, True), (d or today, True)]
    assert fetched == list(heat.POOLS) * 3
    assert heat.rankings(today)["hotRank"]["rows"]["588000"]["heat"] == 11
    assert heat.rankings(prior) == {}
