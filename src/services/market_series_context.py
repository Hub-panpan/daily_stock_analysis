"""Frozen, attributable AMV evidence for the market review prompt and output."""
from datetime import date


def build_amv_context(db=None, target=None):
    from src.core.trading_calendar import get_effective_trading_date
    from src.services.index_board_service import IndexBoardService
    from src.services.market_series_ledger import list_signals
    target = target or get_effective_trading_date('cn')
    board = IndexBoardService(db).read('amv', window='1y', as_of=target)
    if not board['latest']:
        return None
    points = board['indicators']
    bars = board['data']
    change = board['change_pct']
    two_day = None
    if len(bars) >= 3 and change is not None:
        previous_change = (bars[-2]['close'] / bars[-3]['close'] - 1) * 100
        two_day = previous_change + change
    return {'as_of': board['coverage_end'], 'target': str(target), 'stale': date.fromisoformat(board['coverage_end']) < target,
            'source': board['source'], 'close': board['latest']['close'], 'change_pct': board['change_pct'], 'regime': board['regime'],
            'regime_changed': any(turn['date'] == board['coverage_end'] for turn in board.get('regime_turns', [])),
            'two_day_pct': two_day, 'indicator': points[-1] if points else None,
            'previous_indicator': points[-2] if len(points) >= 2 else None, 'trade_position': board['trade_position'], 'recent_signals': list_signals(db, limit=6, as_of=target)}


def format_amv_context(context, language='zh'):
    if not isinstance(context, dict) or not context:
        return ''
    point = context.get('indicator') or {}
    regime = context.get('regime')
    english = language in ('en', 'ko')
    title = 'AMV regime evidence' if english else '活跃市值多空判断'
    lines = [f'### {title}']
    lines.append(f"- {'Data date' if english else '数据日期'}: {context['as_of']} / {'target session' if english else '目标交易日'}: {context['target']} / {context['source']}")
    if context['stale']:
        lines.append('- WARNING: AMV data is stale; do not treat it as current-session evidence.' if english else '- **数据滞后：以下为历史状态，不能视为本次交易日的新信号。**')
    change = context.get('change_pct')
    two_day = context.get('two_day_pct')
    thresholds = regime.get('thresholds') if regime else None
    if thresholds and change is not None:
        daily_limit = thresholds['long_daily'] * 100
        two_day_limit = thresholds['long_2d'] * 100
        risk_limit = thresholds['short_daily'] * 100
        risk = change <= risk_limit
        if risk:
            result = 'Short threshold met (takes priority)' if english else '触发转空阈值，空头条件优先'
        elif two_day is not None and two_day >= two_day_limit:
            result = 'Two-day long threshold met' if english else '触发两日转多阈值'
        elif change >= daily_limit:
            result = 'Single-day long threshold met' if english else '触发单日转多阈值'
        elif two_day is None:
            result = 'No single-day trigger, two-day history unavailable' if english else '单日无触发，两日历史不足'
        else:
            result = 'No new trigger' if english else '无新触发'
        total = f'{two_day:+.2f}%' if two_day is not None else ('unavailable' if english else '历史不足')
        if english:
            lines.append(f'- **Website timing**: two daily returns summed {total} '
                         f'(long threshold {two_day_limit:+g}%). {result}.')
        else:
            lines.append(f'- **网站择时（两日优先）**：两日涨跌幅相加 {total}，'
                         f'转多阈值 {two_day_limit:+g}%。{result}。')
    lines.append(f"- {'AMV close (CNY 100 million)' if english else '活跃市值收盘（亿元）'}: {context['close']:,.2f}")
    if change is not None:
        lines.append(f"- {'AMV daily change' if english else '活跃市值当日涨跌幅'}: {change:+.2f}%")
    if regime:
        label = ('Long' if regime['kind'] else 'Short') if english else ('多头' if regime['kind'] else '空头')
        lines.append(f"- {'Threshold regime' if english else '阈值多空状态'}: {label}; {regime['days']} {'data bars since' if english else '个数据日，起于'} {regime['start']}")
    else:
        lines.append('- Regime unknown: source intervals not imported.' if english else '- 阈值多空状态：未知，未导入已校验区间。')
    if point:
        white, yellow = point['white'], point['yellow']
        lines.append(f"- {'White / yellow' if english else '白线 / 黄线'}: {white:,.2f} / " + (f'{yellow:,.2f}' if yellow is not None else ('insufficient history' if english else '历史不足114根')))
        if yellow is not None:
            relation = ('above' if white > yellow else 'below' if white < yellow else 'equal to') if english else ('高于' if white > yellow else '低于' if white < yellow else '等于')
            lines.append(f"- {'White is ' + relation + ' yellow' if english else '白线' + relation + '黄线'}")
            close = context['close']
            previous = context.get('previous_indicator') or {}
            if english:
                lines.append(f'- Close minus white / yellow: {close - white:+,.2f} / {close - yellow:+,.2f}.')
            else:
                lines.append(f'- 收盘距白线 / 黄线：{close - white:+,.2f} / {close - yellow:+,.2f} 亿元。')
            if previous.get('yellow') is not None:
                gap_change = abs(white - yellow) - abs(previous['white'] - previous['yellow'])
                white_move = white - previous['white']
                yellow_move = yellow - previous['yellow']
                label = 'Daily change in white / yellow / absolute gap' if english else '较前日白线 / 黄线 / 双线绝对间距变化'
                lines.append(f'- {label}: {white_move:+,.2f} / {yellow_move:+,.2f} / {gap_change:+,.2f}.')
        direction = ('rising' if point['brick_direction'] > 0 else 'falling' if point['brick_direction'] < 0 else 'flat') if english else ('上升' if point['brick_direction'] > 0 else '下降' if point['brick_direction'] < 0 else '持平')
        lines.append(f"- {'Brick' if english else '砖形图'}: {point['brick']:.2f}, {direction}")
    if thresholds and change is not None and not context['stale']:
        next_return = two_day_limit - change
        next_long = context['close'] * (1 + next_return / 100)
        next_daily_long = context['close'] * (1 + daily_limit / 100)
        next_short = context['close'] * (1 + risk_limit / 100)
        if english:
            lines.append(f'- **Next close to watch**: two-day long threshold requires a daily return of '
                         f'{next_return:+.2f}% (close about {next_long:,.2f}). The single-day long threshold is '
                         f'about {next_daily_long:,.2f}. The single-day short threshold '
                         f'is about {next_short:,.2f} and takes priority.')
        else:
            lines.append(f'- **下一交易日观察**：两日合计达到 {two_day_limit:+g}% 需要当日涨跌幅达到 '
                         f'{next_return:+.2f}%（收盘约 {next_long:,.2f} 亿元）。'
                         f'单日转多仍可在收盘约 {next_daily_long:,.2f} 亿元时触发。'
                         f'单日转空阈值对应约 {next_short:,.2f} 亿元，触发时优先。')
    position = context.get('trade_position')
    if position is not None:
        holding = position['holding']
        status = ('Holding' if holding else 'Flat') if english else ('持仓' if holding else '空仓')
        label = 'MA10 B/S strategy status at the latest recorded close' if english else '按新 B/S 规则（截至数据日收盘信号）'
        lines.append(f'- {label}：{status}' if not english else f'- {label}: {status}')
        last_exit = position.get('last_exit')
        if last_exit:
            reasons = {
                'daily_drop': 'daily decline ≥ 2.3%' if english else '单日跌幅达到 2.3%',
                'below_ma10': 'close below MA10' if english else '收盘低于 MA10',
            }
            reason_text = (' and ' if english else '、').join(reasons[key] for key in last_exit['reasons'])
            lines.append(f"- Last S: {last_exit['date']} ({reason_text})" if english
                         else f"- 上次 S：{last_exit['date']}，由{reason_text}触发。")
        else:
            lines.append('- Last S: no exit in available history.' if english else '- 上次 S：可用历史中尚无离场信号。')
    for signal in context.get('recent_signals', [])[:6]:
        label = signal['signal_type'] if english else signal['label']
        origin = signal['origin'] if english else {'historical': '历史回算', 'incremental': '增量生成', 'recalculated': '修订重算'}.get(signal['origin'], signal['origin'])
        lines.append(f"- {signal['date']}: {label} ({origin})")
    lines.append('- Threshold regimes, trend crossings and bricks are independent observations, not a buy/sell instruction.' if english else '- 阈值多空、双线和砖形是独立观察，不合成为买卖指令。活跃市值变化不等于实际资金净流入。')
    return '\n'.join(lines)
