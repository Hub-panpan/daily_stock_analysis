"""Self-computed TDX board money-flow ranking tests."""
import json
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from data_provider import stock_moneyflow as provider
from src.services import sector_moneyflow_self as service


# ---------- provider ----------

def test_is_stock_filters_funds_and_keeps_equities():
    assert provider._is_stock("sh600000")
    assert provider._is_stock("sz300750")
    assert provider._is_stock("bj430017")
    assert not provider._is_stock("sh510300")  # ETF
    assert not provider._is_stock("sz159915")  # ETF
    assert not provider._is_stock("sh511990")  # 货币基金


def test_fetch_all_paginates_and_normalizes(monkeypatch):
    pages = [
        [
            {"symbol": "sh600000", "name": "浦发银行", "changeratio": "0.0100",
             "netamount": "1.0e7", "r0_net": "6.0e6", "amount": "5.0e8",
             "turnover": "0.9", "ratioamount": "0.02"},
            {"symbol": "sh510300", "name": "沪深300ETF", "changeratio": "0", "netamount": "9e9",
             "r0_net": "9e9", "amount": "2e10", "turnover": "0", "ratioamount": "0.4"},
        ],
        [
            {"symbol": "sz000001", "name": "平安银行", "changeratio": "-0.0200",
             "netamount": "-2.0e7", "r0_net": "-1.0e7", "amount": "4.0e8",
             "turnover": "1.1", "ratioamount": "-0.05"},
        ],
    ]
    calls = []

    class FakeSession:
        headers = {}

        def get(self, url, params=None, timeout=None):
            calls.append(params)
            page = params["page"]

            class Response:
                def raise_for_status(self):
                    return None

                def json(self):
                    return pages[page - 1] if page <= len(pages) else None

            return Response()

    monkeypatch.setattr(provider.requests, "Session", FakeSession)
    monkeypatch.setattr(provider, "PAGE_SIZE", 2)
    rows = provider.fetch_all()
    assert len(calls) == 2 and calls[1]["page"] == 2
    assert set(rows) == {"600000", "000001"}  # ETF 被剔除
    assert rows["600000"]["net"] == pytest.approx(1.0e7)
    assert rows["600000"]["main"] == pytest.approx(6.0e6)
    assert rows["000001"]["change"] == pytest.approx(-0.02)


# ---------- service ----------

BOARDS = [
    {"code": "881001", "name": "煤炭", "kind": "industry", "stocks": ["600001", "600002"]},
    {"code": "881002", "name": "焦炭加工", "kind": "industry", "stocks": ["600001"]},
    {"code": "880301", "name": "旧煤炭", "kind": "industry", "stocks": ["600002"]},
]

STOCKS = {
    "600001": {"name": "甲", "change": 0.10, "net": 1.0e8, "main": 6.0e7,
               "amount": 1.0e9, "turnover": 5.0, "pct": 0.1},
    "600002": {"name": "乙", "change": -0.05, "net": -2.0e7, "main": -1.0e7,
               "amount": 5.0e8, "turnover": 3.0, "pct": -0.04},
}


def _write_stocks(day, stocks, fetched=None):
    payload = {"day": day, "fetched": fetched or f"{day}T15:30:00+08:00", "stocks": stocks}
    path = service.folder() / f"{day}-stocks.json"
    path.write_text(json.dumps(payload, ensure_ascii=False))


@pytest.fixture
def cache_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "folder", lambda: tmp_path)
    monkeypatch.setattr(service, "_boards_cache", None)
    return tmp_path


@pytest.fixture(autouse=True)
def fixed_boards(cache_dir, monkeypatch):
    monkeypatch.setattr(service, "_boards", lambda day: BOARDS)
    monkeypatch.setattr(service, "_signals", lambda kind: ({"881002": ["B1"]}, "2026-12-31"))
    yield
    service._last_failed_fetch = 0.0


def test_rows_aggregate_stocks_onto_boards(cache_dir, monkeypatch):
    _write_stocks("2027-01-04", STOCKS)
    monkeypatch.setattr("src.services.sector_tree.depths", lambda kind: {"881001": 0, "881002": 1, "880301": 0})
    rows = {row["code"]: row for row in service._rows_for("2027-01-04", "industry")}
    parent = rows["881001"]
    assert parent["net"] == pytest.approx(8.0e7)          # 1.0e8 + (-2.0e7)
    assert parent["main"] == pytest.approx(5.0e7)
    assert parent["amount"] == pytest.approx(1.5e9)
    assert parent["pct"] == pytest.approx(round(8.0e7 / 1.5e9, 6))
    assert parent["stock_count"] == 2
    assert parent["level"] == 0
    assert parent["leader"] == "甲" and parent["leader_change"] == pytest.approx(0.10)
    child = rows["881002"]
    assert child["level"] == 1 and child["stock_count"] == 1
    assert child["net"] == pytest.approx(1.0e8)


def test_rank_sorts_joins_signals_and_streaks(cache_dir, monkeypatch):
    monkeypatch.setattr("src.services.sector_tree.depths", lambda kind: {"881001": 0, "881002": 1, "880301": 0})
    day = service._now().date().isoformat()
    _write_stocks(day, STOCKS, fetched=datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds"))
    payload = json.loads((cache_dir / f"{day}-stocks.json").read_text())
    monkeypatch.setattr(service, "_current_stocks", lambda d: (payload, False))
    result = service.rank("industry")
    assert [item["name"] for item in result["items"]] == ["焦炭加工", "煤炭", "旧煤炭"]
    assert result["items"][0]["signals"] == ["B1"]
    assert result["source"] == "tdx-self" and not result["stale"]
    assert result["span_used"] == 1
    assert result["items"][0]["code"] == "881002"


def test_streaks_and_span_aggregation(cache_dir, monkeypatch):
    monkeypatch.setattr("src.services.sector_tree.depths", lambda kind: {})
    def stocks(net_main):
        base = json.loads(json.dumps(STOCKS))
        for code in base:
            base[code]["main"] = net_main
        return base
    _write_stocks("2026-12-29", stocks(1.0e7))
    _write_stocks("2026-12-30", stocks(2.0e7))
    _write_stocks("2026-12-31", stocks(-1.0e7))
    _write_stocks("2027-01-02", stocks(3.0e7))
    _write_stocks("2027-01-03", stocks(4.0e7))
    assert service._streaks("2027-01-04", "industry") == {"881001": 2, "881002": 2, "880301": 2}

    # 以最新快照为「最新日」，避免测试触发网络抓取
    payload = json.loads((cache_dir / "2027-01-03-stocks.json").read_text())
    monkeypatch.setattr(service, "_current_stocks", lambda d: (payload, False))
    # 快照日即为 payload.day，使 stale 判定与 d5 聚合窗口可控
    d5 = service.rank("industry", "d5")
    # 近5个快照日（12-29..01-03）净流入求和，展示字段取最新日
    # 焦炭加工(仅600001): 1.0e8×5 = 5.0e8；煤炭(两只): 8.0e7×5 = 4.0e8
    assert d5["items"][0]["code"] == "881002"
    assert d5["items"][0]["net"] == pytest.approx(5.0e8)
    assert d5["items"][1]["net"] == pytest.approx(4.0e8)
    assert d5["span_used"] == 5
    assert d5["items"][0]["leader"] == "甲"  # 最新日领涨股


def test_rank_validation_and_empty(cache_dir, monkeypatch):
    with pytest.raises(ValueError):
        service.rank("style")
    with pytest.raises(ValueError):
        service.rank("industry", "weekly")
    # 无任何快照 → 空且 stale
    monkeypatch.setattr(service, "_current_stocks", lambda day: ({"day": day, "fetched": None, "stocks": {}}, False))
    result = service.rank("industry")
    assert result["items"] == [] and result["stale"]
