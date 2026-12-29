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
    monkeypatch.setattr(daily.requests, "get", Mock(side_effect=daily.requests.ConnectionError()))
    for name in ("_SinaDaily", "EfinanceFetcher", "BaostockFetcher", "TencentFetcher", "YfinanceFetcher"):
        monkeypatch.setattr(daily, name, Mock(side_effect=RuntimeError("offline")))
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


def test_quality_repairs_only_missing_sessions(env, monkeypatch):
    db, _ = env
    gap = TODAY - timedelta(days=1)
    db.save_daily_data(bars(TODAY - timedelta(days=2), TODAY), "159915")
    report = daily.daily_quality(db)
    assert report["totals"]["etf"] == 1
    assert report["issues"][0]["missing"] == [gap]
    frame = bars(TODAY - timedelta(days=2), gap, TODAY)
    frame.loc[2, "close"] = 12
    fetch = Mock(return_value=(None, frame, "fixture", None))
    monkeypatch.setattr(daily, "_fetch_symbol", fetch)
    assert daily.repair_daily_gaps("159915", db)["inserted"] == 1
    assert daily.repair_daily_gaps("159915", db)["inserted"] == 0
    fetch.assert_called_once()
    db.save_daily_data(frame, "159915", insert_only=True)
    with db.get_session() as session:
        assert session.scalar(select(StockDaily.close).where(StockDaily.date == TODAY)) == 11


def test_bulk_rejects_inconsistent_yahoo_and_preserves_history(env, monkeypatch):
    db, _ = env
    previous = TODAY - timedelta(days=1)
    db.save_daily_data(bars(previous), "003816")
    bad = bars(TODAY)
    bad.loc[0, "open"] = 100.
    good = bars(previous, TODAY)
    good.loc[0, "open"] = 11.
    yahoo = SimpleNamespace(name="Yahoo", get_daily_data=Mock(return_value=bad))
    tencent = SimpleNamespace(name="Tencent", get_daily_data=Mock(return_value=good))
    monkeypatch.setattr(daily, "YfinanceFetcher", lambda: yahoo)
    monkeypatch.setattr(daily, "TencentFetcher", lambda: tencent)
    item = daily.DailyUpdateItem("sz003816", "003816", previous, TODAY)
    result = daily.refresh_full_market_daily(db, target=TODAY, _items=[item])
    assert result["inserted"] == 1
    yahoo.get_daily_data.assert_not_called()
    with db.get_session() as session:
        rows = session.scalars(select(StockDaily).order_by(StockDaily.date)).all()
        assert rows[0].open == 10
        assert rows[1].data_source == "Tencent"
        assert rows[1].open == 10


def test_quality_groups_exchange_aliases(env):
    db, _ = env
    db.save_daily_data(bars(TODAY - timedelta(days=1)), "003816")
    db.save_daily_data(bars(TODAY), "003816.SZ")
    report = daily.daily_quality(db)
    assert report["totals"]["stock"] == 1
    assert report["issues"] == []


def test_automatic_quality_repairs_internal_gap_and_invalid_open(env, monkeypatch):
    db, _ = env
    first = TODAY - timedelta(days=2)
    middle = TODAY - timedelta(days=1)
    raw = bars(first, TODAY)
    raw.loc[1, 'open'] = 15
    db.save_daily_data(raw, '530000', data_source='Yahoo')
    provider = SimpleNamespace(name='TencentFetcher', get_daily_data=Mock(return_value=bars(first, middle, TODAY)))
    monkeypatch.setattr(daily, 'TencentFetcher', lambda: provider)
    result = daily.ensure_full_market_daily_current(db, target=TODAY)
    assert result['quality'] == dict(inserted=1, corrected=1, pending=0, missing=0, invalid=0, etfs=1)
    from src.services.index_board_updates import _format_full_market_daily_message
    assert '补齐 1 条，修复 1 条' in _format_full_market_daily_message(result)
    assert daily.ensure_full_market_daily_current(db, target=TODAY)['status'] == 'current'
    provider.get_daily_data.assert_called_once()


def test_automatic_quality_leaves_conflicting_prices_pending(env, monkeypatch):
    db, _ = env
    raw = bars(TODAY)
    raw.loc[0, 'high'] = 8
    db.save_daily_data(raw, '000009')
    conflict = bars(TODAY)
    conflict.loc[0, 'close'] = 10
    monkeypatch.setattr(daily, 'TencentFetcher', lambda: SimpleNamespace(
        name='TencentFetcher', get_daily_data=Mock(return_value=conflict)))
    result = daily.ensure_full_market_daily_current(db, target=TODAY)
    assert result['quality']['invalid'] == 1
    assert daily.ensure_full_market_daily_current(db, target=TODAY)['status'] == 'retry_later'


def test_etf_without_snapshot_or_watchlist_is_refreshed(env, monkeypatch):
    db, _ = env
    db.save_daily_data(bars(TODAY - timedelta(days=1)), '551000')
    provider = SimpleNamespace(name='Yahoo', get_daily_data=Mock(return_value=bars(TODAY - timedelta(days=1), TODAY)))
    monkeypatch.setattr(daily, 'YfinanceFetcher', lambda: provider)
    result = daily.ensure_full_market_daily_current(db, target=TODAY)
    assert result['updated'] == 1
    assert provider.get_daily_data.call_args.args[0] == '551000.SS'


def test_bulk_blocks_adjustment_mismatch(env, monkeypatch):
    db, _ = env
    previous = TODAY - timedelta(days=1)
    db.save_daily_data(bars(previous), '530880')
    changed = bars(previous, TODAY)
    changed.loc[0, 'close'] = 10
    provider = SimpleNamespace(name='Yahoo', get_daily_data=Mock(return_value=changed))
    monkeypatch.setattr(daily, 'YfinanceFetcher', lambda: provider)
    result = daily.ensure_full_market_daily_current(db, target=TODAY)
    assert result['failures'] == {'adjustment_mismatch': 1}
    assert result['quality']['missing'] == 1


def test_batch_sina_close_and_stale_fallback(env, monkeypatch):
    db, _ = env
    previous = TODAY - timedelta(days=1)
    items = []
    payload = ""
    for symbol, day, stamp, prev in [
        ("sz159915", TODAY, "15:00:00", 11), ("sh600001", previous, "15:01:00", 11),
        ("sz000001", TODAY, "14:59:59", 11), ("sh510300", TODAY, "15:30:00", 12),
    ]:
        db.save_daily_data(bars(previous), symbol[2:])
        items.append(daily.DailyUpdateItem(symbol, symbol[2:], previous, TODAY))
        fields = ["name", "10", str(prev), "12", "13", "9", "0", "0", "200", "2300"]
        payload += f'var hq_str_{symbol}="' + ",".join(fields + ["0"] * 20 + [str(day), stamp]) + '";'
    get = Mock(return_value=Mock(content=payload.encode()))
    monkeypatch.setattr(daily.requests, "get", get)
    provider = SimpleNamespace(name="SinaDaily", get_daily_data=Mock(return_value=bars(previous, TODAY)))
    monkeypatch.setattr(daily, "_SinaDaily", lambda: provider)
    result = daily.refresh_full_market_daily(db, target=TODAY, _items=items)
    assert result["inserted"] == 4 and provider.get_daily_data.call_count == 3
    get.assert_called_once()
    with db.get_session() as session:
        row = session.scalar(select(StockDaily).where(StockDaily.data_source == "SinaClose"))
        assert (row.code, row.close, row.ma5, row.volume_ratio) == ("159915", 12, 11.5, 2)


def test_provider_order_and_repeated_shenzhen_open(env, monkeypatch):
    previous = TODAY - timedelta(days=1)
    calls = []

    def factory(name):
        def fetch(*args, **kwargs):
            calls.append(name)
            return bars(previous, TODAY) if name == "YfinanceFetcher" else None
        return lambda: SimpleNamespace(name=name, get_daily_data=fetch)

    order = ["_SinaDaily", "EfinanceFetcher", "BaostockFetcher", "TencentFetcher", "YfinanceFetcher"]
    for name in order:
        monkeypatch.setattr(daily, name, factory(name))
    item = daily.DailyUpdateItem("sz000001", "000001.SZ", previous, TODAY)
    assert daily._fetch_symbol(item, interval=.2)[3] == "unconfirmed_yahoo_open"
    assert calls == order


def test_new_close_bypasses_previous_session_retry_delay(env):
    db, _ = env
    yesterday = TODAY - timedelta(days=1)
    daily.ensure_full_market_daily_current(db, target=yesterday)
    result = daily.ensure_full_market_daily_current(db, target=TODAY)
    assert result["status"] in {"completed", "current"}
    assert result["target"] == str(TODAY)
