from datetime import date, datetime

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
                service.write(f"sh2026-12-{i}", {"510300": i * 100})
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
            assert (row["close"], row["flow"], row["scale"]) == (18, 1700, 1700 * 17)
            assert client.get("/etf?period=2").json()["rows"][0]["flow"] is None
            service.write("sz2026-12-18", {"159915": 200})
            assert client.get("/etf").json()["fund_date"] == "2026-12-17"
            service.write("sz2026-12-18", {"159915": 200, "159916": 300})
            assert client.get("/etf").json()["fund_date"] == "2026-12-18"
            assert client.get("/etf?day=2026-12-17").json()["fund_date"] == "2026-12-17"
    finally:
        DatabaseManager.reset_instance()


def test_split_adjusted_subscription_and_theme():
    rows = service.trajectory("159516", ["a", "b"], {}, {"a": {"159516": 100}, "b": {"159516": 202}},
                              {"b": {"159516": 3}}, {("159516", "b"): (2, 2)})
    assert rows[0]["delta"] == 2 and rows[0]["flow"] == 6 and rows[0]["scale"] == 606
    assert service.theme("ETF", "中证机床指数") == "工业母机"
    assert service.theme("ETF", "中证半导体材料设备主题指数") == "半导体设备"
    assert service.theme("上证ETF", "上证指数") == ""


def test_turnover_only_accepts_matching_close(monkeypatch):
    from data_provider import tdx_sectors, tencent_fetcher
    from src.services import etf_sources

    monkeypatch.setattr(tdx_sectors, "etf_amounts", lambda symbols, day: [
        ("sh588000", 1.31, 100), ("sh515220", 1.1, 50)])
    calls = []

    def backup(symbols, day):
        calls.append((symbols, day))
        return [("sh588000", 1.311, 500)]

    monkeypatch.setattr(tencent_fetcher, "etf_closing_amounts", backup)
    result = etf_sources.amounts({"sh588000": 1.311, "sh515220": 1.1}, "2026-12-31")
    assert calls == [(["sh588000"], "2026-12-31")]
    assert result["sh588000"]["source"] == "腾讯"
    assert result["sh515220"]["source"] == "通达信"


def test_dated_etf_supplements(tmp_path, monkeypatch):
    from src.storage import StockCorporateAction
    DatabaseManager.reset_instance()
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'board.db'}")
    monkeypatch.setattr(service, "etf_name_path", lambda: tmp_path / "names.json")
    monkeypatch.setattr(service, "load_etf_names", lambda: [
        dict(market="SH", code="588200", name="芯片ETF"),
        dict(market="SH", code="511600", name="华安日日鑫ETF")])
    try:
        with db.get_session() as session:
            for i in (16, 17, 18):
                dt = date(2026, 12, i)
                session.add(StockDaily(date=dt, code="588200", canonical_id="sh588200", close=3 if i < 18 else 1))
                session.add(StockDaily(date=dt, code="511600", canonical_id="sh511600", close=100, amount=8))
                service.write("sh" + str(dt), {"588200": 100 if i < 18 else 300, "511600": 100})
            session.add(StockCorporateAction(code="588200", effective_date=dt, split_ratio=3, cash_dividend=0,
                                             price_step=3, data_source="fixture", updated_at=datetime.now()))
            session.commit()
        service.write("em_nav2026-12-18", {"588200": 1, "511600": 20})
        service.write("turnover2026-12-18", {"sh588200": dict(close=1, amount=200, source="通达信")})
        row, money = service.board(db, dt, 2)["rows"]
        assert row["change"] == row["flow"] == row["premium"] == 0
        assert row["adjusted"] and row["amount"] == 200 and row["nav_source"] == "天天基金"
        assert money["nav"] is None and money["premium"] is None and money["scale"] == 10000
        prior = service.board(db, date(2026, 12, 17), 1)["rows"][0]
        assert prior["premium"] is None and prior["amount"] is None and not prior["adjusted"]
    finally:
        DatabaseManager.reset_instance()
