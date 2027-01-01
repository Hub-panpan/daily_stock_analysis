"""Sector money-flow data provider and ranking service tests."""
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from data_provider import sector_moneyflow as provider
from src.services import sector_moneyflow as service


def test_provider_normalizes_and_filters_broad_boards(monkeypatch):
    payload = {"data": {"total": 3, "diff": [
        {"f12": "BK1207", "f14": "计算机", "f3": 6.1, "f62": 1.0e9, "f184": 7.26,
         "f164": 2.0e9, "f165": 1.75, "f174": 3.0e9, "f175": 0.69,
         "f128": "中新赛克", "f140": "002912", "f136": 9.99},
        {"f12": "BK0596", "f14": "融资融券", "f3": 2.08, "f62": 2.0e9, "f184": 2.19},
        {"f12": "BK1238", "f14": "IT服务Ⅱ", "f3": 5.19, "f62": "-", "f184": "-"},
        {"f12": "BK1207", "f14": "计算机", "f3": 6.1, "f62": 1.0e9, "f184": 7.26},
    ]}}

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return payload

    monkeypatch.setattr(provider.requests, "get", lambda *a, **k: FakeResponse())
    rows = provider.fetch_rank("industry")
    names = [row["name"] for row in rows]
    assert names == ["计算机"]
    row = rows[0]
    assert row["code"] == "BK1207" and row["leader"] == "中新赛克"
    assert row["main_net"] == pytest.approx(1.0e9) and row["pct5"] == pytest.approx(1.75)
    assert row["main_pct"] == pytest.approx(7.26)


def test_provider_rejects_unknown_kind_and_empty(monkeypatch):
    with pytest.raises(ValueError):
        provider.fetch_rank("style")

    class Empty:
        def raise_for_status(self):
            return None

        def json(self):
            return {"data": {"total": 0, "diff": []}}

    monkeypatch.setattr(provider.requests, "get", lambda *a, **k: Empty())
    with pytest.raises(ValueError):
        provider.fetch_rank("industry")


def _write_snapshot(day, rows_by_kind, fetched=None):
    payload = {"day": day, "fetched": fetched or f"{day}T15:30:00+08:00"}
    payload.update(rows_by_kind)
    path = service.folder() / f"{day}.json"
    path.write_text(json.dumps(payload, ensure_ascii=False))


@pytest.fixture
def cache_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "folder", lambda: tmp_path)
    return tmp_path


def test_rank_sorts_and_joins_signals(cache_dir, monkeypatch):
    rows_ind = [
        {"code": "BK1", "name": "计算机", "change": 6.1, "main_net": 1.0e9, "main_pct": 7.2,
         "net5": -5.0e8, "pct5": -1.1, "net10": 3.0e8, "pct10": 0.6,
         "leader": "甲", "leader_change": 9.9},
        {"code": "BK2", "name": "有色金属", "change": 2.5, "main_net": 5.0e9, "main_pct": 4.0,
         "net5": 8.0e8, "pct5": 1.2, "net10": 2.0e9, "pct10": 1.0,
         "leader": "乙", "leader_change": 5.1},
    ]
    fetched = datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds")
    _write_snapshot("2027-01-01", {"industry": rows_ind, "concept": []}, fetched=fetched)

    monkeypatch.setattr(service, "_signals", lambda kind: ({"有色金属": ["B1"]}, "2026-12-31"))
    monkeypatch.setattr(service, "_streaks", lambda day: {"industryBK2": 3})
    result = service.rank("industry")
    assert [item["name"] for item in result["items"]] == ["有色金属", "计算机"]
    top = result["items"][0]
    assert top["streak"] == 3 and top["signals"] == ["B1"]
    assert result["scan_day"] == "2026-12-31" and result["scanned"]
    assert not result["stale"]

    by_five = service.rank("industry", "d5")
    assert [item["name"] for item in by_five["items"]] == ["有色金属", "计算机"]
    assert by_five["items"][0]["net"] == pytest.approx(8.0e8)

    down = service.rank("industry", "d10")
    assert down["items"][1]["net"] == pytest.approx(3.0e8)


def test_rank_stale_and_validation(cache_dir, monkeypatch):
    monkeypatch.setattr(service, "_fetch_snapshot", lambda day: {
        "day": day, "fetched": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(),
        "industry": [], "concept": []})
    result = service.rank("industry")
    assert result["items"] == [] and result["stale"]
    with pytest.raises(ValueError):
        service.rank("concept", "weekly")
    with pytest.raises(ValueError):
        service.rank("region")


def test_streaks_count_consecutive_positive_days(cache_dir):
    def rows(net):
        return {"industry": [{"code": "BK9", "name": "X", "main_net": net}], "concept": []}
    _write_snapshot("2026-12-25", rows(1.0e9))
    _write_snapshot("2026-12-26", rows(1.0e9))
    _write_snapshot("2026-12-27", rows(-1.0e9))
    _write_snapshot("2026-12-28", rows(2.0e9))
    _write_snapshot("2026-12-29", rows(2.0e9))
    assert service._streaks("2026-12-30") == {"industryBK9": 2}


def test_streaks_reset_on_missing_data(cache_dir):
    def rows(net):
        return {"industry": [{"code": "BK9", "name": "X", "main_net": net}], "concept": []}
    _write_snapshot("2026-12-24", rows(1.0e9))
    _write_snapshot("2026-12-25", rows(None))
    assert service._streaks("2026-12-26") == {}
