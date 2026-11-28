"""Real SQLite coverage for watchlist and completed-session daily refresh."""
import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pandas as pd
import pytest
from sqlalchemy import select

from src.services import full_market_daily_updates as daily
from src.storage import DatabaseManager, IndexBoardUpdateState, StockDaily

TODAY = date(2026, 11, 26)


def bars(*dates):
    return pd.DataFrame([dict(date=str(day), open=10., high=12., low=9., close=11., volume=100)
                         for day in dates])


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    DatabaseManager.reset_instance()
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'daily.db'}")
    config = SimpleNamespace(stock_list=[], refresh_stock_list=lambda: None,
                             full_market_daily_update_workers=1,
                             full_market_daily_request_interval_seconds=.2)
    monkeypatch.setattr(daily, 'get_config', lambda: config)
    monkeypatch.setattr(daily, 'get_effective_trading_date', lambda market, **kw: TODAY)
    monkeypatch.setattr(daily, 'infer_market_phase', lambda market, **kw: daily.MarketPhase.POSTMARKET)
    monkeypatch.setattr(daily, '_wait_for_request_slot', lambda _: None)
    monkeypatch.setattr(daily.time, 'sleep', lambda _: None)
    yield db, config
    DatabaseManager.reset_instance()


def test_snapshot_uses_parser_for_003_and_605(env, tmp_path):
    db, _ = env
    path = tmp_path / 'data/screening/snapshot.last_good.json'
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({'frame': {'columns': ['code', 'amount'],
                                        'data': [['003816', 100], ['605488', 100], ['600519', 0]]}}))
    assert daily._candidate_identities(db) == {'sz003816', 'sh605488'}


def test_watchlist_includes_etf_hk_unseeded_and_deduplicates_aliases(env):
    db, config = env
    config.stock_list = ['513130', '513130.SH', '01810.HK', '003816.SZ']
    db.save_daily_data(bars(TODAY - timedelta(days=1)), '003816')
    items = daily._prepare_items(db, config, TODAY)
    assert {item.canonical_id for item in items} == {'sh513130', 'hk01810', 'sz003816'}
    assert len(items) == 3
    assert all(item.watchlist and item.error is None for item in items)


def test_market_close_and_future_bar_do_not_hide_missing_completed_date(env, monkeypatch):
    db, config = env
    config.stock_list = ['01810.HK', '600519']
    monkeypatch.setattr(daily, 'get_effective_trading_date',
                        lambda market, **kw: TODAY - timedelta(days=1) if market == 'hk' else TODAY)
    db.save_daily_data(bars(TODAY), '01810.HK')
    items = {item.canonical_id: item for item in daily._prepare_items(db, config, TODAY)}
    assert items['hk01810'].target == TODAY - timedelta(days=1)
    assert items['sh600519'].target == TODAY


def test_calendar_failure_blocks_fetch_only_for_affected_market(env, monkeypatch):
    db, config = env
    config.stock_list = ['01810.HK', '600519']
    monkeypatch.setattr(daily, 'infer_market_phase', lambda market, **kw:
                        daily.MarketPhase.UNKNOWN if market == 'hk' else daily.MarketPhase.POSTMARKET)
    items = {item.code: item for item in daily._prepare_items(db, config, TODAY)}
    assert items['01810.HK'].error == 'calendar_unavailable'
    assert items['600519'].error is None
    factory = Mock()
    monkeypatch.setattr(daily, 'DataFetcherManager', factory)
    assert daily._fetch_symbol(items['01810.HK'], interval=.2)[3] == 'calendar_unavailable'
    factory.assert_not_called()


def test_actual_target_bar_is_required_and_other_symbols_still_save(env, monkeypatch):
    db, config = env
    config.stock_list = ['513130', '01810.HK']
    provider = Mock()
    provider.get_daily_data.side_effect = lambda code, **kw: (
        bars(TODAY, TODAY + timedelta(days=1)) if code == '513130'
        else bars(TODAY - timedelta(days=1)), 'test')
    monkeypatch.setattr(daily, 'DataFetcherManager', lambda: provider)
    result = daily.refresh_full_market_daily(db, target=TODAY)
    assert result['updated'] == 1 and result['failed'] == 1
    assert result['failures'] == {'missing_latest_bar': 1}
    with db.get_session() as session:
        rows = session.scalars(select(StockDaily).where(StockDaily.code == '513130')).all()
        assert [row.date for row in rows] == [TODAY]
        assert rows[0].close == 11.


def test_completed_marker_does_not_skip_new_watchlist_symbol(env, monkeypatch):
    db, config = env
    with db.get_session() as session:
        session.add(IndexBoardUpdateState(key=daily.STATE_KEY, completed_target=TODAY,
                    last_attempt=datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=1)))
        session.commit()
    config.stock_list = ['159842']
    provider = Mock()
    provider.get_daily_data.return_value = bars(TODAY), 'test'
    monkeypatch.setattr(daily, 'DataFetcherManager', lambda: provider)
    assert daily.ensure_full_market_daily_current(db, target=TODAY)['updated'] == 1
    assert daily.ensure_full_market_daily_current(db, target=TODAY)['status'] == 'current'


def test_bulk_yahoo_receives_explicit_exchange(env, monkeypatch):
    provider = Mock(name='provider')
    provider.name = 'test'
    provider.get_daily_data.return_value = bars(TODAY)
    monkeypatch.setattr(daily, 'YfinanceFetcher', lambda: provider)
    item = daily.DailyUpdateItem('sh605488', '605488', TODAY - timedelta(days=1), TODAY)
    assert daily._fetch_symbol(item, interval=.2)[3] is None
    assert provider.get_daily_data.call_args.args[0] == '605488.SS'


def test_watchlist_uses_real_manager_fallback_and_saves_source(env, monkeypatch):
    from data_provider.base import DataFetchError, DataFetcherManager
    db, config = env
    config.stock_list = ['513130']
    first = SimpleNamespace(name='EfinanceFetcher', priority=0,
                            get_daily_data=Mock(side_effect=DataFetchError('offline source')))
    second = SimpleNamespace(name='TencentFetcher', priority=1,
                             get_daily_data=Mock(return_value=bars(TODAY)))
    manager = DataFetcherManager(fetchers=[first, second])
    monkeypatch.setattr(daily, 'DataFetcherManager', lambda: manager)
    result = daily.refresh_full_market_daily(db, target=TODAY)
    assert result['updated'] == 1 and result['failed'] == 0
    first.get_daily_data.assert_called_once()
    second.get_daily_data.assert_called_once()
    with db.get_session() as session:
        row = session.scalar(select(StockDaily).where(StockDaily.code == '513130'))
        assert row.data_source == 'TencentFetcher'
