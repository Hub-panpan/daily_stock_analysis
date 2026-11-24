from datetime import date
from types import SimpleNamespace

from src.services.rule_screening_service import RULE_NAMES, RuleScreeningService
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
    assert len(db.list_screening_runs(market="rule_local")) == 2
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
