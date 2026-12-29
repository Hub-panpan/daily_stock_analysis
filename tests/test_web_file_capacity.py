from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest

from data_provider import yfinance_fetcher as fetcher


@pytest.mark.parametrize("soft,hard,expected", [
    (256, -1, 1024), (128, 512, 512), (4096, 8192, None), (-1, -1, None),
])
def test_web_limit_is_process_only(monkeypatch, soft, hard, expected):
    resource = pytest.importorskip("resource")
    from main import _ensure_web_file_capacity

    setter = Mock()
    monkeypatch.setattr(resource, "RLIM_INFINITY", -1)
    monkeypatch.setattr(resource, "getrlimit", lambda key: (soft, hard))
    monkeypatch.setattr(resource, "setrlimit", setter)
    _ensure_web_file_capacity()
    if expected is None:
        setter.assert_not_called()
    else:
        setter.assert_called_once_with(resource.RLIMIT_NOFILE, (expected, hard))


def test_yahoo_session_shared_between_workers(monkeypatch):
    http = pytest.importorskip("yfinance._http")
    monkeypatch.setattr(fetcher, "_daily_session", None)
    factory = Mock(wraps=http.new_session)
    monkeypatch.setattr(http, "new_session", factory)
    with ThreadPoolExecutor(max_workers=6) as pool:
        options = list(pool.map(lambda _: fetcher._daily_download_options(), range(100)))
    factory.assert_called_once()
    assert all(o["session"] is options[0]["session"] and not o["threads"] for o in options)
    options[0]["session"].close()
