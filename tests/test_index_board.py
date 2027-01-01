"""Index identity, cache fallback, aggregation and import regression tests."""
import json
from datetime import date
from unittest.mock import patch

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient as ApiClient
from sqlalchemy import func, select

from api.v1.endpoints.index_board import router
from src.services.index_board_service import IndexBoardService, aggregate_bars, import_amv
from src.storage import DatabaseManager, MarketSeriesDaily


@pytest.fixture
def db(tmp_path):
    DatabaseManager.reset_instance()
    manager = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'board.db'}")
    yield manager
    DatabaseManager.reset_instance()


def bar(day, close=10):
    return {"date": day, "open": 10, "high": 12, "low": 8, "close": close, "volume": 100}


def dump(tmp_path, rows):
    path = tmp_path / 'dashboard.json'
    path.write_text(json.dumps({"status": "ok", "data": {
        "key": "market", "chart_kind": "amv", "series": rows,
        "updated": rows[-1]["date"], "current": {"date": rows[-1]["date"], "amv_yi": rows[-1]["close"]},
    }}))
    return path


def test_import_idempotent_and_source_preserved(db, tmp_path):
    path = dump(tmp_path, [bar("2026-11-19"), bar("2026-11-20", 11)])
    first = import_amv(path, db)
    repeated = import_amv(path, db)
    assert repeated['skipped'] is True
    assert repeated['sha256'] == first['sha256']
    assert repeated['new'] == 0
    with db.get_session() as session:
        assert session.scalar(select(func.count()).select_from(MarketSeriesDaily)) == 2
        row = session.get(MarketSeriesDaily, ("amv", date(2026, 11, 20)))
        assert row.source_sha256 == first["sha256"]
        assert row.unit == "亿元"
    result = IndexBoardService(db).read("amv", window="all")
    assert len(result["data"]) == 2
    assert result["change_pct"] == pytest.approx(10)
    assert result["coverage_end"] == "2026-11-20"
    assert result["imported_at"]


@pytest.mark.parametrize("mode", ["invalid", "duplicate", "units"])
def test_bad_import_does_not_partially_write(db, tmp_path, mode):
    rows = [bar("2026-11-19"), bar("2026-11-20")]
    if mode == "invalid":
        rows[-1]["high"] = 1
    elif mode == "duplicate":
        rows[-1]["date"] = rows[0]["date"]
    path = dump(tmp_path, rows)
    if mode == "units":
        data = json.loads(path.read_text()); data["data"]["current"]["amv_yi"] = 999
        path.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        import_amv(path, db)
    with db.get_session() as session:
        assert session.scalar(select(func.count()).select_from(MarketSeriesDaily)) == 0


def test_read_and_api_replay_as_of(db, tmp_path):
    import_amv(dump(tmp_path, [bar("2026-11-19"), bar("2026-11-20", 11)]), db)
    service = IndexBoardService(db)
    replayed = service.read("amv", window="all", as_of=date(2026, 11, 19))
    assert replayed["coverage_end"] == "2026-11-19"
    assert replayed["latest"]["close"] == 10
    assert replayed["change_pct"] is None
    assert [row["date"] for row in replayed["data"]] == ["2026-11-19"]
    latest = service.read("amv", window="all", as_of=date(2027, 1, 4))
    assert latest["coverage_end"] == "2026-11-20"
    assert latest["change_pct"] == pytest.approx(10)

    app = FastAPI(); app.include_router(router, prefix='/index-board')
    client = ApiClient(app)
    with patch('api.v1.endpoints.index_board.IndexBoardService', return_value=service):
        payload = client.get('/index-board/amv?window=all&as_of=2026-11-19').json()
        assert payload["coverage_end"] == "2026-11-19"
        assert payload["latest"]["date"] == "2026-11-19"
        assert client.get('/index-board/amv?as_of=not-a-date').status_code == 422


def test_week_month_aggregation():
    rows = [bar("2026-10-30", 11), bar("2026-11-02", 9), bar("2026-11-03", 12)]
    weekly = aggregate_bars(rows, "weekly")
    assert len(weekly) == 2
    assert weekly[1] == {"date": "2026-11-02", "open": 10, "high": 12, "low": 8, "close": 12, "volume": 200, "period_end": "2026-11-03"}
    assert len(aggregate_bars(rows, "monthly")) == 2
    rows[1]["volume"] = None
    assert aggregate_bars(rows, "weekly")[1]["volume"] is None


def test_refresh_uses_index_identity_and_keeps_cache_on_failure(db):
    service = IndexBoardService(db)
    with patch('data_provider.base.DataFetcherManager') as manager:
        manager.return_value.get_daily_data.return_value = (pd.DataFrame([bar("2026-11-20")]), "test-source")
        service.refresh("sh")
        assert manager.return_value.get_daily_data.call_args.args == ("sh000001",)
        rows = db.get_data_range("sh000001", date(2020, 1, 1), date(2030, 1, 1))
        assert rows[0].canonical_id == "sh000001"
        assert not db.get_data_range("000001", date(2020, 1, 1), date(2030, 1, 1))
        manager.return_value.get_daily_data.return_value = (pd.DataFrame(), "failed")
        with pytest.raises(ValueError):
            service.refresh("sh")
        assert service.read("sh")["latest"]["close"] == 10
    with pytest.raises(ValueError):
        service.refresh("amv")


def test_cached_read_never_requires_network(db):
    db.save_daily_data(pd.DataFrame([bar('2026-11-20')]), 'sz399006', 'cache', canonical_id='sz399006')
    with patch('data_provider.base.DataFetcherManager', side_effect=AssertionError('network')):
        assert IndexBoardService(db).read('growth')["data"]


def test_api_validates_keys_periods_and_windows(db):
    app = FastAPI(); app.include_router(router, prefix='/index-board')
    client = ApiClient(app)
    with patch('api.v1.endpoints.index_board.IndexBoardService', return_value=IndexBoardService(db)):
        assert client.get('/index-board').status_code == 200
        assert client.get('/index-board/amv').json()['data'] == []
        assert client.get('/index-board/000001').status_code == 422
        assert client.get('/index-board/sh?period=hourly').status_code == 422
        assert client.get('/index-board/sh?window=100y').status_code == 422
        assert client.post('/index-board/amv/refresh').status_code == 422


@pytest.mark.parametrize('source,expected', [('AkshareFetcher', 10000), ('TencentFetcher', 100), ('Akshare/Sina', 100), ('YfinanceFetcher', None)])
def test_index_volume_provider_units(source, expected):
    from src.services.index_board_service import index_volume
    assert index_volume(100, source) == expected
    assert index_volume(float('nan'), source) is None


def regime_file(tmp_path):
    from datetime import timedelta
    closes = [100, 102, 104.03, 109, 106]
    rows = [{"date": str(date(2026, 1, 1) + timedelta(days=i)), "open": c,
             "high": c + 1, "low": c - 1, "close": c, "volume": 100} for i, c in enumerate(closes)]
    path = dump(tmp_path, rows)
    payload = json.loads(path.read_text())
    payload['data'].update({
        'thresholds': {'long_daily': .04, 'long_2d': .04, 'short_daily': -.023},
        'spans': [{'start': '2026-01-01', 'end': '2026-01-03', 'kind': 0},
                  {'start': '2026-01-04', 'end': '2026-01-04', 'kind': 1},
                  {'start': '2026-01-05', 'end': '2026-01-05', 'kind': 0}],
    })
    payload['data']['current'].update(state=0, days_in_state=1)
    path.write_text(json.dumps(payload))
    return path


def test_regime_import_replay_and_period_end_mapping(db, tmp_path):
    from src.storage import MarketSeriesRegime
    path = regime_file(tmp_path)
    imported = import_amv(path, db)
    assert imported['regimes'] == 3
    import_amv(path, db)
    with db.get_session() as session:
        assert session.scalar(select(func.count()).select_from(MarketSeriesRegime)) == 3
    result = IndexBoardService(db).read('amv', window='all')
    assert [bar['regime'] for bar in result['data']] == [0, 0, 0, 1, 0]
    assert result['regime']['start'] == '2026-01-05'
    assert result['regime']['days'] == 1
    weekly = IndexBoardService(db).read('amv', period='weekly', window='all')
    assert [bar['regime'] for bar in weekly['data']] == [1, 0]


@pytest.mark.parametrize('mode', ['overlap', 'gap', 'replay', 'current', 'days'])
def test_invalid_regimes_preserve_prior_import(db, tmp_path, mode):
    path = regime_file(tmp_path)
    import_amv(path, db)
    payload = json.loads(path.read_text())
    if mode == 'overlap':
        payload['data']['spans'][1]['start'] = '2026-01-03'
    elif mode == 'gap':
        payload['data']['spans'][0]['end'] = '2026-01-02'
    elif mode == 'replay':
        payload['data']['spans'][1]['kind'] = 0
    elif mode == 'current':
        payload['data']['current']['state'] = 1
    else:
        payload['data']['current']['days_in_state'] = 99
    path.write_text(json.dumps(payload))
    with pytest.raises(ValueError):
        import_amv(path, db)
    assert [b['regime'] for b in IndexBoardService(db).read('amv', window='all')['data']] == [0, 0, 0, 1, 0]


def test_full_history_warmup_is_independent_of_display_window(db, tmp_path):
    from datetime import timedelta
    rows = [{"date": str(date(2024, 1, 1) + timedelta(days=i)), "open": i + 10,
             "high": i + 11, "low": i + 9, "close": i + 10, "volume": 100} for i in range(800)]
    import_amv(dump(tmp_path, rows), db)
    service = IndexBoardService(db)
    full = service.read('amv', window='all')['indicators']
    short = service.read('amv', window='1y')['indicators']
    assert len(short) < len(full)
    assert short[-1] == full[-1]
    two_year = service.read('amv', window='2y')['indicators']
    assert len(short) < len(two_year) < len(full)
    assert two_year[-1] == full[-1]
    for period in ('weekly', 'monthly'):
        full = service.read('amv', period=period, window='all')['indicators']
        short = service.read('amv', period=period, window='1y')['indicators']
        assert short[-1] == full[-1]
    assert service.read('amv')['window'] == '1y'
    assert service.read('amv')['regime'] is None  # Legacy price-only imports never invent a state.
