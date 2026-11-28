"""ETF source boundary validation, atomic persistence and shared name resolution."""
import json
from unittest.mock import Mock

import pytest

from src.services import etf_name_service as etf
from src.data import stock_index_loader as loader


@pytest.fixture
def cache(tmp_path, monkeypatch):
    path = tmp_path / 'etf_names.json'
    monkeypatch.setattr(etf, 'etf_name_path', lambda: path)
    monkeypatch.setattr(etf, '_RETRY_AFTER', 0.)
    etf._load.cache_clear()
    loader.clear_stock_index_cache()
    yield path
    etf._load.cache_clear()
    loader.clear_stock_index_cache()


def test_collects_three_fields_and_merges_without_changing_base(cache, monkeypatch):
    source = Mock(return_value=[{'code': '513130', 'name': '恒生科技ETF', 'market': 'SH'},
                                {'code': '159842', 'name': '券商ETF', 'market': 'SZ'}])
    monkeypatch.setattr(etf, '_fetch_etf_names', source)
    assert etf.refresh_etf_names(force=True)['count'] == 2
    data = json.loads(cache.read_text())
    assert all(set(row) == {'code', 'name', 'market'} for row in data)
    assert {row['code']: row['market'] for row in data} == {'513130': 'SH', '159842': 'SZ'}
    base = [['600519.SH', '600519', '贵州茅台', '', '', [], 'CN', 'stock', True, 1]]
    merged = etf.merge_etf_index_rows(base)
    assert len(base) == 1 and len(merged) == 3
    assert merged[1][7] == 'etf'
    assert len(etf.merge_etf_index_rows(merged)) == 3
    base_path = cache.with_name('stocks.index.json')
    base_path.write_text(json.dumps(base))
    monkeypatch.setattr(loader, 'get_stock_index_candidate_paths', lambda: [base_path])
    assert loader.get_index_stock_name('513130.SH') == '恒生科技ETF'
    assert loader.get_index_stock_name('159842') == '券商ETF'
    assert etf.refresh_etf_names()['status'] == 'cached'
    source.assert_called_once()


@pytest.mark.parametrize('source', [None, [], [{'code': '513130'}],
    [{'code': '513130', 'name': '-', 'market': 'SH'}],
    [{'code': 'bad', 'name': '坏数据', 'market': 'SH'}]])
def test_invalid_source_preserves_old_file(cache, monkeypatch, source):
    original = '[{"code":"513130","name":"恒生科技ETF","market":"SH"}]'
    cache.write_text(original)
    monkeypatch.setattr(etf, '_fetch_etf_names', lambda: etf._validate(source))
    assert etf.refresh_etf_names(force=True)['status'] == 'failed'
    assert cache.read_text() == original
    assert etf.refresh_etf_names()['status'] == 'cached'


def test_network_failure_preserves_old_names(cache, monkeypatch):
    cache.write_text('[{"code":"513130","name":"恒生科技ETF","market":"SH"}]')
    monkeypatch.setattr(etf, '_fetch_etf_names', Mock(side_effect=TimeoutError))
    assert etf.refresh_etf_names(force=True)['error'] == 'TimeoutError'
    assert etf.load_etf_names()[0]['name'] == '恒生科技ETF'


def test_new_source_keeps_absent_historical_names(cache, monkeypatch):
    cache.write_text('[{"code":"513130","name":"历史ETF","market":"SH"}]')
    monkeypatch.setattr(etf, '_fetch_etf_names', lambda: [{'code': '159842', 'name': '券商ETF', 'market': 'SZ'}])
    assert etf.refresh_etf_names(force=True)['count'] == 2


def test_basic_catalogue_excludes_feeder_lof_and_non_etf(cache, monkeypatch):
    source = [
        ['513130', '', '恒生科技ETF', '指数型-海外股票', ''],
        ['159842', '', '券商ETF银华', '指数型-股票', ''],
        ['000001', '', 'ETF联接A', '指数型-股票', ''],
        ['160001', '', 'ETF联接(LOF)', '指数型-股票', ''],
        ['160002', '', '普通基金', '混合型', ''],
    ]
    response = Mock(text='var r = '+json.dumps(source, ensure_ascii=False)+';')
    get = Mock(return_value=response)
    monkeypatch.setattr(etf.requests, 'get', get)
    assert etf.refresh_etf_names(force=True)['count'] == 2
    assert {r['code'] for r in etf.load_etf_names()} == {'513130', '159842'}
    assert get.call_args.kwargs['timeout'] == (5, 15)


def test_broken_javascript_does_not_publish(cache, monkeypatch):
    monkeypatch.setattr(etf.requests, 'get', Mock(return_value=Mock(text='<html>error</html>')))
    assert etf.refresh_etf_names(force=True)['status'] == 'failed'
    assert not cache.exists()


def test_public_index_merges_supplement_without_rewriting_base(cache, monkeypatch):
    from fastapi.testclient import TestClient
    import api.app as api_app
    cache.write_text('[{"code":"513130","name":"恒生科技ETF","market":"SH"}]')
    monkeypatch.setattr(api_app, '_schedule_stock_index_background_refresh', lambda *args: None)
    client = TestClient(api_app.create_app())
    response = client.get('/stocks.index.json')
    assert response.status_code == 200
    rows = response.json()
    assert ['513130.SH', '513130', '恒生科技ETF'] in [row[:3] for row in rows]
    assert next(row for row in rows if row[0] == '513130.SH')[7] == 'etf'
    assert client.head('/stocks.index.json').content == b''
