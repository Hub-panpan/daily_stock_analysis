from datetime import date
from types import SimpleNamespace

from src.services.rule_screening_service import RULE_NAMES, RuleScreeningService


def test_rule_inventory_includes_bottom_violent_k():
    assert RULE_NAMES["bottom_violent_k"] == "底部暴力K"
from src.storage import DatabaseManager


def test_rule_screen_matches_modes_deduplicates_and_saves_separate_history(tmp_path, monkeypatch):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'rule-screen.db'}")
    service = RuleScreeningService(db)
    as_of = date(2026, 11, 20)

    def detail(code, period, cutoff, *, include_signals):
        assert cutoff == as_of and period == "daily" and not include_signals
        return {
            "bars": [{"date": "2026-11-19" if code == "000002" else "2026-11-20"}],
            "close": 11.0, "change": 1.0,
            "rules": [{"name": RULE_NAMES["b1"], "status": "matched"},
                      {"name": RULE_NAMES["b2"], "status": "insufficient"}],
        }

    monkeypatch.setattr(service.diagnosis, "detail", detail)
    request = SimpleNamespace(as_of=as_of, scope="watchlist", match="any", rules=["b1", "b2"])
    codes = ["000001", "SZ000001", "000002"]
    any_result = service.screen(request, codes, "any", lambda *_: None)
    request.match = "all"
    all_result = service.screen(request, codes, "all", lambda *_: None)

    assert any_result["total"] == 2
    assert any_result["no_quote"] == 1 and any_result["evaluated"] == 1
    assert any_result["results"][0]["rules"] == ["b1"]
    assert all_result["insufficient"] == 1 and all_result["results"] == []
    assert not db.list_screening_runs()
    runs = db.list_screening_runs(market="rule_local")
    assert len(runs) == 2
    assert all(run["as_of"] == "2026-11-20" for run in runs)
    assert db.get_screening_run("any")["result"]["as_of"] == "2026-11-20"


def test_rule_screening_market_fields_require_matching_close_and_session(tmp_path):
    from datetime import datetime, timezone

    import pandas as pd

    from src.services.rule_screening_service import _result_market_fields, _same_session_snapshot
    from src.services.screening.snapshot import _write_last_good_snapshot

    path = tmp_path / "snapshot.json"
    _write_last_good_snapshot(path, pd.DataFrame([{
        "code": "000001", "price": 10.0, "industry": "银行", "concepts": "中字头、沪深300", "total_mv": 200_000_000,
    }]))
    import json
    payload = json.loads(path.read_text())
    payload["created_at"] = datetime(2026, 11, 22, 7, tzinfo=timezone.utc).isoformat()
    path.write_text(json.dumps(payload))

    quote = _same_session_snapshot(path, date(2026, 11, 20))["000001"]
    assert _same_session_snapshot(path, date(2026, 11, 19)) == {}
    matching = _result_market_fields(quote, {"close": 10.0, "amount": 1000})
    assert matching["industry"] == "银行" and matching["total_mv"] == 200_000_000
    assert matching["amount"] == 1000
    assert matching["concepts"] == ["中字头", "沪深300"]
    assert _result_market_fields(quote, {"close": 9.9, "amount": 1000}) == {"amount": 1000}


def test_local_etf_scope_excludes_equities_indices_and_unconfirmed_funds(tmp_path, monkeypatch):
    import pandas as pd
    import src.services.rule_screening_service as module
    from api.v1.endpoints.screening import RuleScreenRequest

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'etf-rules.db'}")
    service = RuleScreeningService(db)
    as_of = date(2026, 11, 26)
    dates = pd.bdate_range(end=as_of, periods=130)
    frame = pd.DataFrame({'date': dates.date, 'open': 10., 'high': 11., 'low': 9.,
                          'close': 10., 'volume': 100.})
    # Same ETF stored with two aliases must only enter the run once.
    for code in ['513130', '513130.SH', '159842', '603338', 'sh000300', '^GSPC', '512999']:
        db.save_daily_data(frame.iloc[:-1] if code == '159842' else frame, code)
    # A known ETF without any local history must not be added from the name list.
    monkeypatch.setattr(module, 'load_etf_names', lambda: [
        {'code': '513130', 'name': '恒生科技ETF', 'market': 'SH'},
        {'code': '159842', 'name': '券商ETF', 'market': 'SZ'},
        {'code': '512890', 'name': '红利低波ETF', 'market': 'SH'},
    ])
    candidates = service._local_codes(as_of, etf_only=True)
    assert {service.observations.identity(code) for code in candidates} == {'sh513130', 'sz159842'}
    assert len(candidates) == 2
    assert service._local_codes(as_of) == ['603338']

    request = RuleScreenRequest(as_of=as_of, scope='local_etf', rules=['b1'])
    result = service.screen(request, ['603338'], 'etf-only', lambda *_: None)
    assert result['total'] == 2 and result['no_quote'] == 1
    assert result['scope'] == 'local_etf'
    assert db.get_screening_run('etf-only')['result']['scope'] == 'local_etf'
    assert RuleScreenRequest(as_of=as_of, rules=['b1']).scope == 'watchlist'
    assert RuleScreenRequest(as_of=as_of, scope='local', rules=['b1']).scope == 'local'


def test_missing_etf_catalogue_does_not_guess_fund_identity(tmp_path, monkeypatch):
    import pandas as pd
    import src.services.rule_screening_service as module
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'no-names.db'}")
    db.save_daily_data(pd.DataFrame([{'date': '2026-11-26', 'close': 1.}]), '513130')
    monkeypatch.setattr(module, 'load_etf_names', lambda: [])
    service = RuleScreeningService(db)
    assert service._local_codes(date(2026, 11, 26), etf_only=True) == []
    assert service._local_codes(date(2026, 11, 26)) == []


def test_daily_cache_reuses_rules_and_invalidates_corrections(tmp_path, monkeypatch):
    import pandas as pd
    from unittest.mock import Mock
    from src.storage import StockDaily

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'daily.db'}")
    service = RuleScreeningService(db)
    day = date(2026, 11, 26)
    frame = pd.DataFrame(dict(date=pd.bdate_range(end=day, periods=130).date,
                              open=10., high=11., low=9., close=10., volume=100.))
    db.save_daily_data(frame, "603338")
    spy = Mock(wraps=service.diagnosis.detail)
    monkeypatch.setattr(service.diagnosis, "detail", spy)
    request = SimpleNamespace(scope="local", as_of=day, rules=["b1"], match="any")
    for rule in ("b1", "b2"):
        request.rules = [rule]
        assert service.screen(request, [], "close-2026-11-26-local", lambda *_: None, precompute=True)["failed"] == 0
    history = db.list_screening_runs(market="rule_local")
    assert len(history) == 1 and history[0]["scope"] == "local"
    assert db.get_screening_run(history[0]["run_id"])["result"]["rules"] == ["b2"]
    assert spy.call_count == 1
    with db.get_session() as session:
        session.query(StockDaily).filter_by(date=frame.date.iloc[1]).update({"close": 10.1})
        session.commit()
    service.screen(request, [], "again", lambda *_: None, precompute=True)
    assert spy.call_count == 2


def test_archive_survives_next_intraday_snapshot(tmp_path):
    import json
    import pandas as pd
    from src.services.rule_screening_service import market_snapshot
    from src.services.screening.snapshot import _write_last_good_snapshot

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'archive.db'}")
    path = tmp_path / "snapshot.json"
    day = date(2026, 11, 20)
    _write_last_good_snapshot(path, pd.DataFrame([dict(code="000001", price=10.,
                              total_mv=200000000, circ_mv=100000000, turnover_rate=2.)]))
    raw = json.loads(path.read_text())
    raw["created_at"] = "2026-11-20T08:00:00+00:00"
    path.write_text(json.dumps(raw))
    assert market_snapshot(db, path, day)["000001"]["turnover_rate"] == 2
    path.unlink()
    assert market_snapshot(db, path, day)["000001"]["circ_mv"] == 100000000


def test_partial_quote_archive_recovers_from_larger_same_day_snapshot(tmp_path, monkeypatch):
    import pandas as pd
    from datetime import datetime
    from src.services import rule_screening_service as rules
    from src.services.screening.snapshot import _write_last_good_snapshot

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'partial.db'}")
    path = tmp_path / "snapshot.json"
    day = date(2026, 11, 20)
    closes = {"000001": 10, "000002": 11}
    monkeypatch.setattr(rules, "get_market_now", lambda *args: datetime(2026, 11, 20, 16))
    monkeypatch.setattr(rules, "get_effective_trading_date", lambda *args: day)

    def publish(prices):
        _write_last_good_snapshot(path, pd.DataFrame([
            dict(code=k, price=v, total_mv=2e9, circ_mv=1e9, turnover_rate=0)
            for k, v in prices.items()]))

    publish({"000001": 10})
    monkeypatch.setattr(rules, "_refresh_snapshot_for_session", lambda *args, **kw: None)
    partial = rules.market_snapshot(db, path, day, closes=closes)
    assert rules.quote_coverage(partial, closes) == 1
    publish({"000001": 12, "000002": 11})
    recovered = rules.market_snapshot(db, path, day, closes=closes)
    assert rules.quote_coverage(recovered, closes) == 2


def test_single_needle_cannot_be_submitted():
    import pytest
    from pydantic import ValidationError
    from api.v1.endpoints.screening import RuleScreenRequest

    assert 'single_needle' not in RULE_NAMES
    with pytest.raises(ValidationError):
        RuleScreenRequest(as_of=date(2026, 12, 30), rules=['single_needle'])


def test_rule_screen_history_pagination(tmp_path):
    import inspect
    from api.v1.endpoints.screening import rule_screen_history

    signature = inspect.signature(rule_screen_history)
    assert signature.parameters["limit"].default.default == 12
    assert signature.parameters["offset"].default.default == 0

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'history-page.db'}")
    for index in range(25):
        assert db.save_screening_run({
            "run_id": f"rule-{index}", "strategy": "rule_screening",
            "market": "rule_local", "candidate_count": index,
        })
    assert db.save_screening_run({"run_id": "other-1", "strategy": "dual_low", "market": "cn"})

    first = rule_screen_history(limit=12, offset=0, db=db)
    assert len(first["runs"]) == 12
    assert first["total"] == 25 and first["limit"] == 12 and first["offset"] == 0
    second = rule_screen_history(limit=12, offset=12, db=db)
    assert len(second["runs"]) == 12
    assert set(run["run_id"] for run in first["runs"]).isdisjoint(
        run["run_id"] for run in second["runs"])
    last = rule_screen_history(limit=12, offset=24, db=db)
    assert [run["run_id"] for run in last["runs"]] == ["rule-0"]
