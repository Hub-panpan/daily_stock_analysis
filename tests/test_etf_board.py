from datetime import date

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.v1.endpoints import etf
from src.services import etf_board as service
from src.storage import DatabaseManager, StockDaily


def test_flow_distinguishes_missing_nav_missing_shares_and_zero():
    days = ["a", "b", "c", "d", "e"]
    quotes = {("x", k): (10, 0, None) for k in days}
    shares = {"a": {"x": 10}, "b": {"x": 12}, "c": {"x": 11}, "d": {"x": 11}, "e": {}}
    navs = {k: {} for k in days}
    navs["b"]["x"] = 8
    rows = service.trajectory("x", days, quotes, shares, navs)
    assert [r["flow"] for r in rows] == [16, -10, 0, None]
    assert rows[0]["scale"] == 96


def test_official_share_units_and_dates(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "etf_name_path", lambda: tmp_path / "names.json")
    monkeypatch.setattr(service, "_sh", lambda *a, **kw: [
        dict(SEC_CODE="510300", TOT_VOL="1.25", STAT_DATE="2026-12-17"),
        dict(SEC_CODE="510300", TOT_VOL="88", STAT_DATE="2026-12-18")])
    assert service.fetch_sh("2026-12-17") == {"510300": 12500}
    monkeypatch.setattr(service, "_sz", lambda *a, **kw: [
        {"基金代码": "159915 ", "基金规模(份)": "12,500", "日期": "2026-12-17"}])
    service.fetch_sz(["2026-12-17"])
    assert service.read("sz2026-12-17") == {"159915": 12500}


def test_board_real_ledger_no_lookahead(tmp_path, monkeypatch):
    DatabaseManager.reset_instance()
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'etf.db'}")
    monkeypatch.setattr(service, "etf_name_path", lambda: tmp_path / "names.json")
    monkeypatch.setattr(service, "load_etf_names", lambda: [dict(market="SH", code="510300", name="沪深300ETF")])
    monkeypatch.setattr(service, "get_effective_trading_date", lambda _: date(2026, 12, 18))
    app = FastAPI()
    app.include_router(etf.router, prefix="/etf")
    app.dependency_overrides[etf.get_database_manager] = lambda: db
    try:
        with db.get_session() as session:
            for i in (16, 17, 18):
                session.add(StockDaily(date=date(2026, 12, i), code="510300", canonical_id="sh510300", close=i))
                service.write(f"sh2026-12-{i}", {"510300": i*100})
            session.commit()
        with TestClient(app) as client:
            row = client.get("/etf?day=2026-12-17").json()["rows"][0]
            assert (row["flow"], row["close"], row["category"]) == (1700, 17, "宽基")
            assert row["estimated"]
            assert client.get("/etf?day=2026-12-19").status_code == 422
            assert client.get("/etf?period=2").json()["rows"][0]["flow"] == 3500
            assert client.get("/etf/600519/components").status_code == 404
            monkeypatch.setattr(service, "load_etf_names", lambda: [
                dict(market="SH", code="510300", name="沪深300ETF"),
                dict(market="SZ", code="159915", name="创业板ETF")])
            for i in (16, 17):
                service.write(f"sz2026-12-{i}", {"159915": 200, "159916": 300})
            pending = client.get("/etf").json()
            assert (pending["date"], pending["fund_date"]) == ("2026-12-18", "2026-12-17")
            row = pending["rows"][0]
            assert (row["close"], row["flow"], row["scale"]) == (18, 1700, 1700*17)
            assert client.get("/etf?period=2").json()["rows"][0]["flow"] is None
            service.write("sz2026-12-18", {"159915": 200})
            assert client.get("/etf").json()["fund_date"] == "2026-12-17"
            service.write("sz2026-12-18", {"159915": 200, "159916": 300})
            assert client.get("/etf").json()["fund_date"] == "2026-12-18"
            assert client.get("/etf?day=2026-12-17").json()["fund_date"] == "2026-12-17"
    finally:
        DatabaseManager.reset_instance()
