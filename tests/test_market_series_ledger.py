"""Real import/ledger/revision and completed-session refresh paths."""
import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd
import pytest
from sqlalchemy import select, func

from src.storage import DatabaseManager, MarketSeriesSignal, MarketSeriesDaily, MarketSeriesImport
from src.services.market_series_ledger import import_amv_file, preview_amv, list_signals, candidate_path, scan_imports
from src.services.index_board_updates import (
    IndexBoardUpdateWorker,
    _format_full_market_daily_message,
    _notify_full_market_daily_completion,
    ensure_indices_current,
)
from src.services.market_series_context import build_amv_context, format_amv_context


@pytest.fixture
def db(tmp_path):
    DatabaseManager.reset_instance()
    manager = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'series.db'}")
    yield manager
    DatabaseManager.reset_instance()


def export(tmp_path, values, name='data.json', start=date(2026, 1, 1)):
    bars = [{'date': str(start + timedelta(days=i)), 'open': v, 'high': v + 1, 'low': v - 1, 'close': v, 'volume': 100} for i, v in enumerate(values)]
    data = {'status': 'ok', 'data': {'key': 'market', 'chart_kind': 'amv', 'series': bars,
            'updated': bars[-1]['date'], 'current': {'date': bars[-1]['date'], 'amv_yi': bars[-1]['close']}}}
    path = tmp_path / name; path.write_text(json.dumps(data)); return path


def test_incremental_import_and_revision_retracts_old_signals(db, tmp_path):
    # Falling brick, then a qualifying rise creates both reversal and blue signals.
    path = export(tmp_path, [100, 98, 110])
    first = import_amv_file(path, db)
    assert first['new'] == 3
    assert list_signals(db, as_of=date(2026, 1, 3))
    original_hash = first['sha256']
    assert import_amv_file(path, db)['skipped']
    extra = export(tmp_path, [111], 'delta.json', start=date(2026, 1, 4))
    result = import_amv_file(extra, db)
    assert result['new'] == 1
    with db.get_session() as session:
        assert session.get(MarketSeriesDaily, ('amv', date(2026, 1, 1))).source_sha256 == original_hash
        assert session.scalar(select(func.count()).select_from(MarketSeriesDaily)) == 4
    correction = export(tmp_path, [97], 'fix.json', start=date(2026, 1, 3))
    report = preview_amv(correction, db)[0]
    assert report['revised'] == 1 and report['revised_start'] == '2026-01-03'
    with pytest.raises(ValueError, match='修订'):
        import_amv_file(correction, db)
    with db.get_session() as session:
        assert session.get(MarketSeriesDaily, ('amv', date(2026, 1, 3))).close == 110
    import_amv_file(correction, db, allow_revisions=True, expected_sha=report['sha256'], expected_revision=report['db_revision'])
    assert not [s for s in list_signals(db, as_of=date(2026, 1, 4)) if s['date'] == '2026-01-03' and s['signal_type'] == 'brick_green_red']
    with db.get_session() as session:
        assert session.scalar(select(func.count()).select_from(MarketSeriesImport)) == 3


def test_preview_tokens_prevent_file_and_database_races(db, tmp_path):
    one = export(tmp_path, [100], 'one.json')
    preview = preview_amv(one, db)[0]
    export(tmp_path, [101], 'one.json')
    with pytest.raises(ValueError, match='文件已变化'):
        import_amv_file(one, db, expected_sha=preview['sha256'])
    one = export(tmp_path, [100], 'one.json')
    import_amv_file(export(tmp_path, [99], 'other.json'), db)
    with pytest.raises(ValueError, match='数据库已变化'):
        import_amv_file(one, db, expected_sha=preview['sha256'], expected_revision=preview['db_revision'])


def test_directory_boundaries_and_invalid_files(db, tmp_path):
    config = SimpleNamespace(database_path=str(tmp_path / 'series.db'), market_series_import_dir=str(tmp_path / 'incoming'))
    root = tmp_path / 'incoming'; root.mkdir()
    outside = export(tmp_path, [100])
    (root / 'escape.json').symlink_to(outside)
    for filename in ('../data.json', 'escape.json'):
        with pytest.raises(ValueError): candidate_path(filename, config)
    (root / 'broken.json').write_text('{}')
    items = scan_imports(config, db)['items']
    assert len(items) == 2 and all('error' in row for row in items)


def test_refresh_missing_session_retries_then_skips_persistently(db):
    target = date(2026, 11, 20)
    def fetch(service, key, window='1y', completed_target=None):
        if key == 'star50': raise TimeoutError('down')
        from src.services.index_board_service import CATALOG
        code = CATALOG[key][0]
        db.save_daily_data(pd.DataFrame([{'date': target, 'open': 10, 'high': 11, 'low': 9, 'close': 10, 'volume': 100}]), code, 'TencentFetcher', canonical_id=code)
        return {'target_returned': completed_target == target}
    with patch('src.services.index_board_service.IndexBoardService.refresh', autospec=True, side_effect=fetch) as refresh:
        result = ensure_indices_current(db, target=target)
        assert result['sh']['status'] == 'updated'
        assert result['star50']['status'] == 'stale'
        assert refresh.call_count == 4
        again = ensure_indices_current(db, target=target)
        assert again['sh']['status'] == 'current' and again['star50']['status'] == 'retry_later'
        assert refresh.call_count == 4
        # Next completed session must be checked even though prior day's data exists.
        next_day = target + timedelta(days=3)
        for key in ('sh', 'sz', 'growth'):
            from src.storage import IndexBoardUpdateState
            db._run_write_transaction('age', lambda session: setattr(session.get(IndexBoardUpdateState, key), 'last_attempt', datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=1)))
        later = ensure_indices_current(db, target=next_day)
        assert later['sh']['status'] == 'stale'


def test_disabled_worker_never_calls_network():
    with patch('src.services.index_board_updates.ensure_indices_current') as update:
        assert IndexBoardUpdateWorker(lambda: SimpleNamespace(index_board_auto_update_enabled=False)).run_once() == {}
        update.assert_not_called()


def test_etf_update_runs_when_full_market_has_pending_symbols():
    config = SimpleNamespace(index_board_auto_update_enabled=False,
                             full_market_daily_auto_update_enabled=True,
                             full_market_daily_notify_enabled=False)
    with patch('src.services.full_market_daily_updates.ensure_full_market_daily_current',
               return_value={'status': 'retry_later'}) as market, \
         patch('src.services.etf_board.auto_update') as etf:
        result = IndexBoardUpdateWorker(lambda: config).run_once()
    assert result['full_market_daily']['status'] == 'retry_later'
    market.assert_called_once_with()
    etf.assert_called_once_with()


def test_full_market_completion_sends_one_feishu_notice_per_target(db):
    from src.notification import NotificationChannel

    result = {
        'status': 'completed', 'target': '2026-11-24', 'total': 5054,
        'updated': 5053, 'inserted': 5053, 'failed': 1,
        'elapsed_seconds': 3316.5,
    }
    config = SimpleNamespace(full_market_daily_notify_enabled=True)
    notifier = SimpleNamespace(
        get_available_channels=lambda: [NotificationChannel.FEISHU],
        send_to_feishu=lambda content: '5054' in content and '55 分 16 秒' in content,
    )
    with patch('src.notification.NotificationService', return_value=notifier) as factory:
        assert _notify_full_market_daily_completion(result, config=config, db=db)
        assert not _notify_full_market_daily_completion(result, config=config, db=db)
    factory.assert_called_once()

    message = _format_full_market_daily_message(result)
    assert '更新成功：5053 只' in message
    assert '更新失败：1 只' in message


def test_context_asof_and_staleness(db, tmp_path):
    import_amv_file(export(tmp_path, [100, 98, 110, 111]), db)
    context = build_amv_context(db, date(2026, 1, 3))
    assert context['as_of'] == '2026-01-03'
    assert context['close'] == 110
    assert round(context['change_pct'], 2) == 12.24
    assert context['trade_position']['holding']
    assert '按新 B/S 规则' in format_amv_context(context)
    assert '活跃市值当日涨跌幅' in format_amv_context(context)
    assert all(s['values']['period_end'] <= '2026-01-03' for s in context['recent_signals'])
    stale = build_amv_context(db, date(2026, 1, 5))
    assert stale['stale'] and '数据滞后' in format_amv_context(stale)
    assert 'stale' in format_amv_context(stale, 'en')


def test_market_review_real_template_prompt_payload_and_notification(db, tmp_path):
    from src.market_analyzer import MarketAnalyzer, MarketOverview
    from src.core.market_review import _render_market_review_payload_markdown
    import_amv_file(export(tmp_path, [100, 98, 110, 111]), db)
    with patch('src.market_analyzer.DataFetcherManager'), patch('src.core.trading_calendar.get_effective_trading_date', return_value=date(2026, 1, 5)):
        analyzer = MarketAnalyzer(config=SimpleNamespace(report_language='zh', index_board_auto_update_enabled=False))
        with patch.object(analyzer, 'get_market_overview', return_value=MarketOverview(date='2026-01-05')), patch.object(analyzer, 'search_market_news', return_value=[]), patch.object(analyzer, '_merge_persisted_market_intelligence', side_effect=lambda news: news):
            result = analyzer._run_daily_review_parts()
        assert '活跃市值多空判断' in result.report
        assert '数据滞后' in result.report
        assert result.structured_payload['amv_context']['as_of'] == '2026-01-04'
        assert '活跃市值多空判断' in analyzer._build_review_prompt(result.overview, [])
        assert '数据滞后' in _render_market_review_payload_markdown(result.structured_payload)


def test_static_api_routes_not_shadowed_and_reject_path_escape(db, tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient as ApiClient
    from api.v1.endpoints.index_board import router
    config = SimpleNamespace(database_path=str(tmp_path / 'db.sqlite'), market_series_import_dir=str(tmp_path))
    app = FastAPI(); app.include_router(router, prefix='/index-board')
    client = ApiClient(app)
    with patch('src.services.market_series_ledger.get_config', return_value=config):
        assert client.get('/index-board/imports').status_code == 200
        assert client.get('/index-board/signals').status_code == 200
        assert client.get('/index-board/signals?signal_type=invalid').status_code == 422
        response = client.post('/index-board/imports/apply', json={'file': '../secret.json', 'sha256': 'a' * 64, 'db_revision': 'b' * 64})
        assert response.status_code == 409


def test_rule_close_stage_notifications_are_deduplicated(db):
    from src.notification import NotificationChannel
    from src.services.rule_close import run_close

    day = date(2026, 11, 20)
    messages = []
    notifier = SimpleNamespace(
        get_available_channels=lambda: [NotificationChannel.FEISHU],
        send_to_feishu=lambda message: messages.append(message) or True,
    )
    with patch("src.notification.NotificationService", return_value=notifier), \
         patch("src.services.rule_close.get_market_now", return_value=datetime(2026, 11, 20, 16)), \
         patch("src.services.rule_close.SystemConfigService.get_watchlist_snapshot",
               return_value=(["600519"], "rev")), \
         patch("src.services.rule_close.market_snapshot", return_value={}), \
         patch("src.services.rule_close.RuleScreeningService.screen", return_value=dict(
             total=10, evaluated=9, insufficient=1, failed=0, no_quote=0, candidate_count=2)) as scan:
        for _ in range(2):
            run_close(day, SimpleNamespace(full_market_daily_notify_enabled=True), db)
    assert len(messages) == 2
    assert "快照缺失" in messages[0]
    assert "股票 入库覆盖 10/10" in messages[1] and "ETF 入库覆盖 10/10" in messages[1]
    assert "我的自选 入库覆盖" in messages[1]
    assert [call.args[0].scope for call in scan.call_args_list] == ["watchlist", "local_etf", "local"] * 2
    assert scan.call_args_list[0].args[1] == ["600519"]
