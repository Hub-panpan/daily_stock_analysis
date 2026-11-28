"""Persist the small Eastmoney ETF name supplement independently of stock updates."""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from functools import lru_cache
from pathlib import Path

from src.data.stock_mapping import is_meaningful_stock_name
from src.services.stock_index_remote_service import (
    DEFAULT_STOCK_INDEX_REMOTE_TTL_HOURS, _atomic_write, get_remote_stock_index_cache_path,
)
import requests

logger = logging.getLogger(__name__)
_LOCK = threading.Lock()
_RETRY_AFTER = 0.0


def etf_name_path() -> Path:
    return get_remote_stock_index_cache_path().with_name('etf_names.json')


def _validate(rows):
    if not isinstance(rows, list) or not rows:
        raise ValueError('ETF name list is empty or invalid')
    result = {}
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'code', 'name', 'market'}:
            raise ValueError('ETF name records require code, name and market only')
        code, name, market = row['code'], row['name'], row['market']
        if (not isinstance(code, str) or not re.fullmatch(r'\d{6}', code)
                or market not in {'SH', 'SZ'} or not is_meaningful_stock_name(name, code)):
            raise ValueError('Invalid ETF identity or name')
        previous = result.get(code)
        if previous is not None and previous != row:
            raise ValueError(f'Conflicting ETF identity: {code}')
        result[code] = row
    return list(result.values())


@lru_cache(maxsize=1)
def _load(path, modified_ns):
    return _validate(json.loads(Path(path).read_text(encoding='utf-8')))


def load_etf_names():
    path = etf_name_path()
    try:
        return _load(str(path), path.stat().st_mtime_ns)
    except FileNotFoundError:
        return []
    except (OSError, ValueError, TypeError):
        logger.warning('ETF name cache is invalid; using the base stock index')
        return []


def merge_etf_index_rows(payload):
    """Adapt the three-field supplement to the existing compressed index contract."""
    extras = load_etf_names()
    if not extras:
        return payload
    replacements = {
        f"{row['code']}.{row['market']}": [
            f"{row['code']}.{row['market']}", row['code'], row['name'], '', '', [],
            'CN', 'etf', True, 0,
        ] for row in extras
    }
    # Never replace registered index identities or unrelated stock rows.
    keys = {str(row[0]).upper() for row in payload if isinstance(row, list) and row}
    return payload + [row for key, row in replacements.items() if key not in keys]


def _fetch_etf_names():
    """Read Eastmoney's fund-name catalogue, excluding ETF feeder/LOF funds.

    This is the public basic-information source used by AKShare fund_name_em.
    The catalogue contains historical names as well as currently listed funds.
    """
    from data_provider.base import _is_etf_code
    from src.services.stock_list_parser import ParseStatus, parse_analysis_target
    from src.config import get_config
    get_config()  # Apply existing domestic-source proxy configuration.
    response = requests.get('https://fund.eastmoney.com/js/fundcode_search.js', timeout=(5, 15))
    response.raise_for_status()
    match = re.fullmatch(r'\s*var\s+r\s*=\s*(\[.*\])\s*;\s*', response.text, flags=re.S)
    if not match:
        raise ValueError('Unexpected fund-name catalogue format')
    payload = json.loads(match.group(1))
    rows = []
    for record in payload:
        if not isinstance(record, list) or len(record) < 5:
            raise ValueError('Invalid fund-name catalogue record')
        code, name = record[0], record[2]
        if not isinstance(code, str) or not isinstance(name, str):
            raise ValueError('Invalid fund identity')
        if (not _is_etf_code(code) or 'ETF' not in name.upper()
                or '联接' in name or 'LOF' in name.upper()):
            continue
        target = parse_analysis_target(code)
        if target.asset_type != ParseStatus.STOCK or target.exchange not in {'SH', 'SZ'}:
            raise ValueError(f'Unrecognized ETF exchange: {code}')
        rows.append({'code': code, 'name': name.strip(), 'market': target.exchange})
    return _validate(rows)


def refresh_etf_names(*, force=False):
    """Fetch server-side, atomically publish valid names, retain old data on failure."""
    global _RETRY_AFTER
    path = etf_name_path()
    now = time.time()
    existing = load_etf_names()
    if not force and (now < _RETRY_AFTER or (
        existing and now - path.stat().st_mtime < DEFAULT_STOCK_INDEX_REMOTE_TTL_HOURS * 3600
    )):
        return {'status': 'cached', 'count': len(existing)}
    if not _LOCK.acquire(blocking=False):
        return {'status': 'running', 'count': len(existing)}
    try:
        rows = _fetch_etf_names()
        # Keep names of delisted or temporarily absent ETFs for historical views.
        combined = {row['code']: row for row in existing}
        combined.update({row['code']: row for row in rows})
        content = json.dumps(sorted(combined.values(), key=lambda row: row['code']),
                             ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        _atomic_write(path, content)
        _load.cache_clear()
        from src.data.stock_index_loader import clear_stock_index_cache
        clear_stock_index_cache()
        _RETRY_AFTER = 0.0
        logger.info('ETF names refreshed: source_count=%d total=%d bytes=%d', len(rows), len(combined), len(content))
        return {'status': 'updated', 'source_count': len(rows), 'count': len(combined), 'bytes': len(content)}
    except Exception as exc:  # noqa: BLE001 - name updates must not break analysis.
        _RETRY_AFTER = now + 30 * 60
        logger.warning('ETF name refresh failed; retaining previous names: %s', type(exc).__name__)
        return {'status': 'failed', 'count': len(existing), 'error': type(exc).__name__}
    finally:
        _LOCK.release()
