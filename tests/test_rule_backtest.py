from datetime import date
from types import SimpleNamespace

import pytest

from src.services.rule_backtest_service import RuleBacktestService


def test_rule_backtest_uses_only_past_signals_and_next_open(monkeypatch):
    bars = [{"date": f"2026-11-{day}", "open": 10, "close": day - 10} for day in range(18, 24)]

    def rule(name, history, lines):
        assert name == "规则B1"
        assert history == bars[:len(history)]
        assert len(history) == len(lines)
        return {"status": "matched"}

    monkeypatch.setattr("src.services.rule_backtest_service.evaluate_historical_rule", rule)
    service = RuleBacktestService(SimpleNamespace(detail=lambda *_args, **_kwargs: {
        "bars": bars, "indicators": [{} for _ in bars],
    }))
    result = service.run(code="000513", rule="b1", start=date(2026, 11, 18),
                         end=date(2026, 11, 23), hold_days=2, fee_bps=10)
    trades = result["trades"]
    assert [(trade["signal_date"], trade["entry_date"], trade["exit_date"]) for trade in trades] == [
        ("2026-11-18", "2026-11-19", "2026-11-20"),
        ("2026-11-20", "2026-11-21", "2026-11-22"),
    ]
    assert trades[0]["return_pct"] == pytest.approx((.999 / 1.001 - 1) * 100)
    assert result["overlap_signals"] == 2
    assert result["incomplete_signals"] == 2
    assert result["win_rate"] == 50


def test_replay_excludes_future_exit_and_reports_session_gaps(monkeypatch):
    import pandas as pd

    bars = [{'date': day, 'open': 10, 'close': 11} for day in ('2026-11-20', '2026-11-24')]
    service = RuleBacktestService(SimpleNamespace(detail=lambda *args, **kwargs: {
        'bars': bars, 'indicators': [{}, {}],
    }))
    monkeypatch.setattr('src.services.rule_backtest_service.evaluate_historical_rule',
                        lambda *args: {'status': 'matched'})
    calendar = 'src.core.trading_calendar.get_trading_dates'
    monkeypatch.setattr(calendar, lambda *args: pd.to_datetime(['2026-11-20', '2026-11-23']))
    params = dict(code='000513', rule='b1', start=date(2026, 11, 20),
                  end=date(2026, 11, 23), hold_days=1, fee_bps=0)
    result = service.run(**params)
    assert result['missing_dates'] == ['2026-11-23']
    assert result['incomplete_signals'] == 1
    assert result['trades'] == []
    monkeypatch.setattr(calendar, lambda *args: None)
    assert service.run(**params)['missing_dates'] is None


def test_batch_b1_matches_prefix_replay_and_deduplicates_aliases(monkeypatch):
    from datetime import timedelta
    from src.services.batch_rule_backtest import run_batch
    from src.services.market_series_indicators import calculate_indicators
    from src.services.watchlist_observation_service import WatchlistObservationService

    start = date(2025, 1, 1)
    bars = []
    for i in range(150):
        price = 20 + i * .1 - (2 if i % 20 == 19 else 0)
        bars.append(dict(date=str(start + timedelta(days=i)), open=price, close=price,
                         high=price + .1, low=price - .1, volume=100 + i % 5 * 100))
    detail = dict(bars=bars, indicators=calculate_indicators(bars))
    monkeypatch.setattr(WatchlistObservationService, "detail", lambda *args, **kwargs: detail)
    request = SimpleNamespace(scope="custom", start=start + timedelta(days=110),
                              end=start + timedelta(days=149), periods=[3, 5], rules=["b1"],
                              fee_bps=10, market="any")
    monkeypatch.setattr("src.services.batch_rule_backtest.market_labels", lambda *_: {})
    result = run_batch(object(), request, ["600519", "600519.SH"], lambda *_: None)
    assert result["total"] == 1
    for row in result["rows"]:
        single = RuleBacktestService(WatchlistObservationService(object())).run(
            code="600519", start=request.start, end=request.end, hold_days=row["days"], rule="b1", fee_bps=10)
        assert row["count"] == single["trade_count"]
        assert row["win_rate"] == single["win_rate"]


def test_lab_ranking_months_and_filtered_drilldown(monkeypatch):
    from src.services.batch_rule_backtest import run_batch
    from src.services.watchlist_observation_service import WatchlistObservationService

    days = ["2025-12-30", "2025-12-31", "2026-01-05", "2026-01-06"]
    bars = [dict(date=day, open=10, close=price) for day, price in zip(days, [10, 11, 9, 12])]
    detail = dict(bars=bars, indicators=[{}] * 4, name="样例")
    monkeypatch.setattr(WatchlistObservationService, "detail", lambda *a, **kw: detail)
    monkeypatch.setattr("src.services.index_board_service.IndexBoardService.read", lambda *a, **kw: {
        "data": [{"date": days[0], "regime": 1}, {"date": days[1], "regime": 0}]})
    monkeypatch.setattr("src.services.rule_backtest_service.evaluate_historical_rule",
                        lambda *a, **kw: {"status": "matched"})
    params = dict(start=date.fromisoformat(days[0]), end=date.fromisoformat(days[-1]), fee_bps=0)
    request = SimpleNamespace(scope="custom", rules=["b3"], periods=[1], market="any", **params)
    batch = run_batch(object(), request, ["600519"], lambda *_: None)
    row = batch["rows"][0]
    assert row["months"] == pytest.approx({"2025-12": 0, "2026-01": 20})
    assert row["years"]["2025"]["count"] == 2
    assert {k: v["count"] for k, v in row["markets"].items()} == {"bull": 1, "bear": 1, "unknown": 1}
    request.market = "bull"
    filtered = run_batch(object(), request, ["600519"], lambda *_: None)
    ranking = filtered["rankings"]["b3:1"]
    single = RuleBacktestService(WatchlistObservationService(object())).run(
        code="600519", rule="b3", hold_days=1, market="bull", include_bars=True, **params)
    assert single["bars"] == bars
    assert ranking[0][:3] == ("600519", "样例", 1)
    assert ranking[0][3] == single["trades"][0]["return_pct"]
    assert single["trade_count"] == 1


def test_lab_ranking_endpoint_separates_task_summary(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.v1.endpoints import backtest

    app = FastAPI()
    app.include_router(backtest.router)
    task = SimpleNamespace(report_type="batch_rules", status=SimpleNamespace(value="running"),
                           progress=50, message="", error=None, result=None)
    monkeypatch.setattr(backtest, "get_task_queue", lambda: SimpleNamespace(get_task=lambda _: task))
    url = "/rules/tasks/sample"
    ranking = url + "/ranking?rule=b1&days=5"
    with TestClient(app) as client:
        assert client.get(ranking).status_code == 409
        task.status.value = "completed"
        task.result = {"rows": [], "rankings": {"b1:5": [("000001", "平安银行", 7, 1.2, 57, None)]}}
        assert client.get(url).json()["result"] == {"rows": []}
        assert client.get(ranking).json() == [
            dict(code="000001", name="平安银行", count=7, mean=1.2, win_rate=57, payoff=None)]
        assert client.get(url + "/ranking?rule=b1&days=3").status_code == 404
        task.report_type = "other"
        assert client.get(ranking).status_code == 404


def _lab_replay(prices, days=4, code="600519", costs=None, **rules):
    from api.v1.schemas.historical_backtest import ExecutionCosts, LabExit
    from src.services.rule_backtest_service import replay, exit_context

    bars = [dict(date=f"2026-01-{i:02}", open=o, high=h, low=l, close=c, volume=10)
            for i, (o, h, l, c) in enumerate(prices, 1)]
    plan = LabExit(name="测试", **rules)
    ctx = exit_context(bars, [{} for _ in bars], [plan])
    return replay(bars, code, "b1", date(2026, 1, 1), date(2026, 1, len(bars)), days, 2, [],
                  [(0, "matched")], plan, ExecutionCosts(**(costs or {})), ctx)


def test_lab_t1_stop_priority_and_locked_exit_delayed_to_open():
    initial = [(100, 101, 99, 100), (100, 130, 70, 100)]
    settings = dict(stop_loss=5, take_profit=[dict(gain=10, portion=100)])
    result = _lab_replay(initial + [(92, 120, 91, 100)], **settings)
    assert result["trades"][0]["fills"] == [
        dict(date="2026-01-03", price=92, portion=100, reason="stop_loss")]
    locked = initial + [(90, 90, 90, 90)]
    assert _lab_replay(locked, costs=dict(force_close=True), **settings)["trade_count"] == 0
    delayed = _lab_replay(locked + [(102, 110, 99, 101)], **settings)
    assert delayed["blocked_exits"] == 1
    assert delayed["trades"][0]["exit_price"] == 102
    assert _lab_replay([initial[0], (110, 110, 110, 110)])["blocked_entries"] == 1


def test_lab_multifill_costs_and_etf_tax():
    prices = [(100, 101, 99, 100), (100, 102, 99, 101), (102, 115, 101, 112), (115, 116, 99, 103)]
    options = dict(costs=dict(sell_bps=3, tax_bps=5, slip_bps=10),
                   take_profit=[dict(gain=10, portion=50)],
                   reductions=[dict(kind="drawdown", after_profit=True, drawdown=5)])
    for code, tax in [("600519", .0005), ("510300.SH", 0)]:
        trade = _lab_replay(prices, code=code, **options)["trades"][0]
        assert [f["reason"] for f in trade["fills"]] == ["take_profit:1", "after_profit:drawdown"]
        avg = (100.1 * 1.1 + 103) / 2 * .999
        assert trade["exit_price"] == pytest.approx(avg)
        assert trade["return_pct"] == pytest.approx((avg * (.9997-tax) / (100.1*1.0002)-1)*100)


def test_lab_api_passes_nested_plan_and_batch_matches_single(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.v1.endpoints import backtest
    from src.services.watchlist_observation_service import WatchlistObservationService

    bars = [dict(date=f"2026-01-{i:02}", open=100, high=120, low=90, close=105) for i in range(5, 10)]
    monkeypatch.setattr(WatchlistObservationService, "detail", lambda *a, **kw: {
        "bars": bars, "indicators": [{} for _ in bars]})
    monkeypatch.setattr("src.services.rule_backtest_service.evaluate_historical_rule",
                        lambda *a, **kw: {"status": "matched"})
    monkeypatch.setattr("src.services.batch_rule_backtest.market_labels", lambda *_: {})
    app = FastAPI()
    app.include_router(backtest.router)
    common = dict(start=bars[0]["date"], end=bars[-1]["date"], costs={"conservative": True})
    plan = dict(name="止损", stop_loss=5)
    with TestClient(app) as client:
        response = client.post("/rules/run", json=dict(code="600519", rule="b3", hold_days=3, plan=plan, **common))
        assert response.status_code == 200
        single = response.json()
    request = backtest.BatchRequest(scope="custom", rules=["b3"], periods=[3], plans=[{"name": "固定"}, plan], **common)
    result = backtest.run_batch(object(), request, ["600519"], lambda *_: None)
    assert result["rows"][0]["mean"] == pytest.approx(5)
    assert result["rows"][1]["reasons"] == {"stop_loss": 2}
    assert result["rankings"]["b3:3:1"][0][2] == single["trade_count"] == 2
    assert result["rows"][1]["mean"] == pytest.approx(single["trades"][0]["return_pct"])


def test_lab_exact_target_and_time_exit():
    prices = [(100, 101, 99, 100), (100, 101, 99, 100), (100, 110, 98, 105)]
    trade = _lab_replay(prices, days=2, take_profit=[dict(gain=10, portion=50)])["trades"][0]
    assert [f["reason"] for f in trade["fills"]] == ["take_profit:1", "max_hold"]
    assert trade["exit_price"] == pytest.approx(107.5)


def test_lab_grouped_close_history_and_batch(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from api.v1.endpoints import backtest
    from src.storage import HistoricalBacktestRun

    engine = create_engine(f"sqlite:///{tmp_path / 'lab.db'}")
    HistoricalBacktestRun.__table__.create(engine)
    sessions = sessionmaker(engine)

    def write(name, fn):
        with sessions.begin() as session:
            return fn(session)

    db = SimpleNamespace(get_session=sessions, _run_write_transaction=write)
    bars = [dict(date=f"2025-02-{i+10}", open=10, close=close, high=20, low=1, volume=100)
            for i, close in enumerate([11, 12, 8, 9])]
    monkeypatch.setattr("src.services.watchlist_observation_service.WatchlistObservationService.detail",
                        lambda *_a, **_kw: dict(bars=bars, indicators=[{} for _ in bars]))
    monkeypatch.setattr("src.services.batch_rule_backtest.market_labels", lambda *_: {})
    app = FastAPI()
    app.include_router(backtest.router)
    app.dependency_overrides[backtest.get_database_manager] = lambda: db
    common = dict(start=bars[0]["date"], end=bars[-1]["date"], costs={}, strategy={
        "entry": "close", "entry_groups": [{"join": "all", "conditions": [
            {"kind": "indicator", "key": "close", "operator": "gt", "value": 10},
            {"kind": "indicator", "key": "close", "operator": "lt", "value": 12}]}]})
    plan = {"name": "test"}
    single = dict(code="600519", hold_days=2, rule="b1", plan=plan, **common)
    with TestClient(app) as client:
        preview = client.post("/rules/run", json=single).json()
        assert preview["signal_dates"] == ["2025-02-10"]
        assert preview["trades"][0]["entry_price"] == 11
        assert preview["trades"][0]["exit_date"] == "2025-02-11"
        assert not client.get("/historical/runs").json()
        saved = client.post("/rules/run", json={**single, "save_run": True}).json()
        assert saved == preview
        assert client.get("/historical/runs/1").json()["result"] == saved
        request = backtest.BatchRequest(scope="custom", codes=["600519"], rules=["b1"],
                                        periods=[2], plans=[plan], **common)
        result = backtest.run_batch(db, request, request.codes, lambda *_: None)
        assert result["rows"][0]["mean"] == pytest.approx(saved["trades"][0]["return_pct"])
        backtest.HistoricalBacktestRepository(db).save(request, result)
        rank = client.get("/historical/runs/2/ranking?rule=b1&days=2").json()
        assert rank[0]["code"] == "600519"
        assert client.delete("/historical/runs/1").status_code == 200
        assert client.get("/historical/runs/1").status_code == 404
        assert len(client.get("/historical/runs").json()) == 1
    engine.dispose()
