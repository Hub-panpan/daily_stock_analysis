"""Previewed incremental imports and deterministic, revision-aware AMV signal ledger."""
from __future__ import annotations

import hashlib
import json
import math
from datetime import date, datetime
from pathlib import Path
from threading import Lock

from sqlalchemy import delete, select

from src.config import get_config
from src.storage import DatabaseManager, MarketSeriesDaily, MarketSeriesRegime, MarketSeriesImport, MarketSeriesSignal
from src.services.market_series_indicators import calculate_indicators, replay_regimes

_IMPORT_LOCK = Lock()
RULE_VERSION = "amv-signals-v1"
SIGNAL_NAMES = {
    "regime_long": "转多头", "regime_short": "转空头", "trend_golden": "白黄线金叉",
    "trend_death": "白黄线死叉", "brick_green_red": "砖形绿转红", "brick_blue": "优化版蓝砖",
}


def _existing(session):
    rows = session.scalars(select(MarketSeriesDaily).where(MarketSeriesDaily.series_key == 'amv').order_by(MarketSeriesDaily.date)).all()
    spans = session.scalars(select(MarketSeriesRegime).where(MarketSeriesRegime.series_key == 'amv').order_by(MarketSeriesRegime.start_date)).all()
    bars = [{"date": r.date, **{key: getattr(r, key) for key in ('open', 'high', 'low', 'close', 'volume')}} for r in rows]
    intervals = [{"start": str(r.start_date), "end": str(r.end_date), "kind": r.kind} for r in spans]
    thresholds = json.loads(spans[0].thresholds_json) if spans else None
    signature = hashlib.sha256(json.dumps([bars, intervals, thresholds], default=str, sort_keys=True).encode()).hexdigest()
    return bars, intervals, thresholds, signature


def _states(bars, spans):
    states = {}
    index = 0
    for bar in bars:
        day = str(bar['date'])
        while index < len(spans) - 1 and spans[index]['end'] < day:
            index += 1
        span = spans[index] if spans else None
        states[day] = span['kind'] if span and span['start'] <= day <= span['end'] else None
    return states


def signal_events(bars, states):
    """Signals are observations, not trading instructions; equal trend values are neutral."""
    indicators = calculate_indicators(bars)
    previous_relation = None
    previous_regime = None
    for i, point in enumerate(indicators):
        day = point['date']
        kind = states.get(day)
        relation = None if point['yellow'] is None else (point['white'] > point['yellow']) - (point['white'] < point['yellow'])
        types = []
        if kind is not None and previous_regime is not None and kind != previous_regime:
            types.append('regime_long' if kind == 1 else 'regime_short')
        if relation and previous_relation and relation != previous_relation:
            types.append('trend_golden' if relation == 1 else 'trend_death')
        if i and indicators[i - 1]['brick_direction'] < 0 and point['brick_direction'] > 0:
            types.append('brick_green_red')
        if point['brick_blue']:
            types.append('brick_blue')
        for signal_type in types:
            yield {"date": day, "signal_type": signal_type, "values": {**point, "close": bars[i]['close'], "regime": kind}}
        if relation:
            previous_relation = relation
        previous_regime = kind


def rebuild_signals(session, bars, spans, digest, changed_from, previous_end):
    from src.services.index_board_service import aggregate_bars
    daily_states = _states(bars, spans)
    count = 0
    for period in ('daily', 'weekly', 'monthly'):
        complete = aggregate_bars([{**b, 'date': str(b['date'])} for b in bars], period)
        affected = next((b['date'] for b in complete if b.get('period_end', b['date']) >= str(changed_from)), None)
        if affected is None:
            continue
        session.execute(delete(MarketSeriesSignal).where(
            MarketSeriesSignal.series_key == 'amv', MarketSeriesSignal.period == period,
            MarketSeriesSignal.date >= date.fromisoformat(affected),
        ))
        period_ends = {b['date']: b.get('period_end', b['date']) for b in complete}
        states = {b['date']: daily_states.get(b.get('period_end', b['date'])) for b in complete}
        for event in signal_events(complete, states):
            if event['date'] < affected:
                continue
            origin = 'historical' if previous_end is None else 'recalculated' if event['date'] <= str(previous_end) else 'incremental'
            period_end = period_ends[event['date']]
            session.add(MarketSeriesSignal(
                series_key='amv', period=period, date=date.fromisoformat(event['date']),
                signal_type=event['signal_type'], rule_version=RULE_VERSION,
                payload_json=json.dumps({**event['values'], 'period_end': period_end}),
                source_sha256=digest, origin=origin,
            ))
            count += 1
    return count


def preview_amv(path, db=None):
    from src.services.index_board_service import validate_bars, validate_regimes
    path = Path(path)
    if path.stat().st_size > 10 * 1024 * 1024:
        raise ValueError('文件超过10MiB')
    raw = path.read_bytes()
    data = json.loads(raw)
    if data.get('status') != 'ok' or data.get('data', {}).get('key') != 'market' or data['data'].get('chart_kind') != 'amv':
        raise ValueError('需要全市场活跃市值 dashboard JSON')
    data = data['data']
    incoming = validate_bars(data.get('series', []))
    if not incoming:
        raise ValueError('活跃市值序列为空')
    current = data.get('current', {})
    if str(incoming[-1]['date']) != data.get('updated') or str(incoming[-1]['date']) != current.get('date') or not math.isclose(incoming[-1]['close'], float(current['amv_yi']), rel_tol=1e-8):
        raise ValueError('末条数据与 dashboard 日期/亿元单位不一致')
    imported_spans, thresholds = validate_regimes(data, incoming)
    db = db or DatabaseManager.get_instance()
    digest = hashlib.sha256(raw).hexdigest()
    with db.get_session() as session:
        old, old_spans, old_thresholds, revision = _existing(session)
        seen = session.get(MarketSeriesImport, digest) is not None
    if seen:
        return {'file': path.name, 'sha256': digest, 'db_revision': revision, 'already_imported': True, 'count': len(incoming), 'new': 0, 'revised': 0, 'unchanged': len(incoming), 'regime_changed': False, 'start': str(incoming[0]['date']), 'end': str(incoming[-1]['date']), 'regimes': len(old_spans), 'changed_from': None, 'revisions': []}, incoming, old, old_spans, old_thresholds, old[-1]['date'] if old else None
    old_map = {b['date']: b for b in old}
    new = [b for b in incoming if b['date'] not in old_map]
    revised = [b for b in incoming if b['date'] in old_map and b != old_map[b['date']]]
    merged = sorted({**old_map, **{b['date']: b for b in incoming}}.values(), key=lambda b: b['date'])
    thresholds = thresholds or old_thresholds
    if old_thresholds and thresholds != old_thresholds and (incoming[0]['date'] > old[0]['date'] or incoming[-1]['date'] < old[-1]['date']):
        raise ValueError('阈值变更需要覆盖完整已有历史')
    spans = []
    if thresholds:
        first = merged[0]['date']
        seeds = _states(merged, imported_spans)
        old_states = _states(merged, old_spans)
        initial = seeds.get(str(first))
        if initial is None:
            initial = old_states.get(str(first))
        if initial is None:
            raise ValueError('向更早日期补录时需要提供起始多空区间')
        states = replay_regimes(merged, thresholds, initial)
        for bar, state in zip(merged, states):
            provided = seeds.get(str(bar['date']))
            if provided is not None and provided != state:
                raise ValueError('增量区间与合并历史重放不一致，请提供完整归档')
            if not spans or spans[-1]['kind'] != state:
                spans.append({'start': str(bar['date']), 'end': str(bar['date']), 'kind': state})
            else:
                spans[-1]['end'] = str(bar['date'])
    regime_changed = spans != old_spans or thresholds != old_thresholds
    changed = new + revised
    changed_from = min((b['date'] for b in changed), default=merged[0]['date'])
    if regime_changed:
        before = _states(merged, old_spans)
        after = _states(merged, spans)
        differing = [b['date'] for b in merged if before.get(str(b['date'])) != after.get(str(b['date']))]
        if differing:
            changed_from = min(changed_from, min(differing))
        if thresholds != old_thresholds:
            changed_from = merged[0]['date']
    report = {
        'file': path.name, 'sha256': digest, 'db_revision': revision, 'already_imported': seen,
        'count': len(incoming), 'new': len(new), 'revised': len(revised),
        'unchanged': len(incoming) - len(new) - len(revised), 'regime_changed': regime_changed,
        'start': str(incoming[0]['date']), 'end': str(incoming[-1]['date']), 'regimes': len(spans),
        'changed_from': str(changed_from) if changed or regime_changed else None,
        'revised_start': str(min(b['date'] for b in revised)) if revised else None,
        'revised_end': str(max(b['date'] for b in revised)) if revised else None,
        'revisions': [{'date': str(b['date']), 'changes': [{'field': k, 'previous': old_map[b['date']][k], 'incoming': b[k]} for k in ('open', 'high', 'low', 'close', 'volume') if old_map[b['date']][k] != b[k]]} for b in revised[:10]],
    }
    return report, incoming, merged, spans, thresholds, old[-1]['date'] if old else None


def import_amv_file(path, db=None, *, allow_revisions=False, expected_sha=None, expected_revision=None):
    db = db or DatabaseManager.get_instance()
    with _IMPORT_LOCK:
        report, incoming, merged, spans, thresholds, old_end = preview_amv(path, db)
        if expected_sha and report['sha256'] != expected_sha:
            raise ValueError('文件已变化，请重新预览')
        if expected_revision and report['db_revision'] != expected_revision:
            raise ValueError('数据库已变化，请重新预览')
        if report['already_imported']:
            return {**report, 'skipped': True, 'signals': 0}
        if report['revised'] and not allow_revisions:
            raise ValueError('存在历史修订，请先预览并明确允许修订')
        def write(session):
            old, _, _, revision = _existing(session)
            if revision != report['db_revision']:
                raise ValueError('数据库已变化，请重新预览')
            old_map = {b['date']: b for b in old}
            now = datetime.now()
            for bar in incoming:
                if old_map.get(bar['date']) != bar:
                    session.merge(MarketSeriesDaily(
                        series_key='amv', **bar, unit='亿元', source='zgnb 手工导入',
                        source_file=Path(path).name, source_sha256=report['sha256'], imported_at=now,
                    ))
            session.execute(delete(MarketSeriesRegime).where(MarketSeriesRegime.series_key == 'amv'))
            session.add_all([MarketSeriesRegime(
                series_key='amv', start_date=date.fromisoformat(s['start']), end_date=date.fromisoformat(s['end']),
                kind=s['kind'], thresholds_json=json.dumps(thresholds), rule_version='daily-return-sum-v1', source_sha256=report['sha256'],
            ) for s in spans])
            first = date.fromisoformat(report['changed_from']) if report['changed_from'] else merged[0]['date']
            initialized = bool(session.scalar(select(MarketSeriesImport.sha256).limit(1)))
            signals = rebuild_signals(session, merged, spans, report['sha256'], first, old_end if initialized else None) if report['changed_from'] or not initialized else 0
            saved = {**report, 'signals': signals}
            session.add(MarketSeriesImport(sha256=report['sha256'], source_file=Path(path).name, report_json=json.dumps(saved)))
            return {**saved, 'skipped': False}
        return db._run_write_transaction('incremental AMV import', write)


def import_directory(config=None):
    config = config or get_config()
    configured = getattr(config, 'market_series_import_dir', None)
    return (Path(configured) if configured else Path(config.database_path).parent / '人工整理数据').resolve()


def candidate_path(filename, config=None):
    root = import_directory(config)
    path = (root / filename).resolve()
    if path.parent != root or Path(filename).name != filename or path.suffix.lower() != '.json' or not path.is_file():
        raise ValueError('只能读取配置目录内的 JSON 文件')
    return path


def scan_imports(config=None, db=None):
    root = import_directory(config)
    items = []
    if root.is_dir():
        for path in sorted(root.glob('*.json')):
            try:
                safe = candidate_path(path.name, config)
                stat = safe.stat()
                created = getattr(stat, 'st_birthtime', stat.st_mtime)
                items.append({**preview_amv(safe, db)[0], 'created_at': created})
            except Exception as exc:
                items.append({'file': path.name, 'error': str(exc)[:160]})
    return {'items': items}


def list_signals(db=None, period='daily', signal_type=None, limit=100, as_of=None, from_date=None, to_date=None):
    from src.core.trading_calendar import get_effective_trading_date
    db = db or DatabaseManager.get_instance()
    target = as_of or get_effective_trading_date('cn')
    with db.get_session() as session:
        query = select(MarketSeriesSignal).where(MarketSeriesSignal.series_key == 'amv', MarketSeriesSignal.period == period, MarketSeriesSignal.date <= target)
        if from_date:
            query = query.where(MarketSeriesSignal.date >= from_date)
        if to_date:
            query = query.where(MarketSeriesSignal.date <= to_date)
        if signal_type:
            query = query.where(MarketSeriesSignal.signal_type == signal_type)
        rows = session.scalars(query.order_by(MarketSeriesSignal.date.desc(), MarketSeriesSignal.signal_type).limit(limit * 2)).all()
        result = []
        for r in rows:
            values = json.loads(r.payload_json)
            if date.fromisoformat(values.get('period_end', str(r.date))) > target:
                continue
            result.append({'date': str(r.date), 'signal_type': r.signal_type, 'label': SIGNAL_NAMES[r.signal_type],
                           'period': r.period, 'rule_version': r.rule_version, 'values': values,
                           'source_sha256': r.source_sha256, 'origin': r.origin})
            if len(result) == limit:
                break
        return result
