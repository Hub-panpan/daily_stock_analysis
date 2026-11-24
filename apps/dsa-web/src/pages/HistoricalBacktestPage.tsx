import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import { getParsedApiError } from '../api/error';
import { StockAutocomplete } from '../components/StockAutocomplete';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import type { ChartSignal } from '../components/index-board/IndexChart';

const BacktestChart = lazy(() => import('../components/index-board/IndexChart'));

const endpoint = '/api/v1/backtest/historical';
const steps = ['候选池', '回测区间', '买入规则', '卖出规则', '预览运行'];
const fields = 'rounded-md border border-border bg-surface px-2 py-1.5';
const secondary = 'rounded-md border border-border px-3 py-1.5 hover:bg-hover disabled:opacity-50';
const joins = { any: '任一条件（OR）', all: '全部条件（AND）' };
const timing = { next_open: '次日开盘', close: '信号日收盘' };
const triggers = { touch: '日内触及', close: '收盘判定' };
const markets = { any: '不限市场环境', bull: '活跃市值多头', bear: '活跃市值空头' };
const lines = { white: '白线', yellow: '黄线', ma10: 'MA10', ma20: 'MA20', ma60: 'MA60', ma: '自定义均线' };
const reductions = { didi: '滴滴（收盘跌破前低）', brick_green: '红砖转绿', s1: 'S1（试验口径）', ...lines, profit_to_loss: '盈转亏', drawdown: '收盘回撤' };
const operators = { gt: '大于', lt: '小于', gte: '大于等于', lte: '小于等于', cross_up: '上穿', cross_down: '下穿' };
type Join = keyof typeof joins;
type SellGroup = '0' | '1' | '2' | '3';
type GroupJoins = Partial<Record<SellGroup, Join>>;
const sellGroupOptions: Record<SellGroup, string> = { 0: '独立条件', 1: '条件组 1', 2: '条件组 2', 3: '条件组 3' };
type B1Params = { j?: number | null; volume_ratio?: number | null; touch_white?: boolean; touch_yellow?: boolean };
type Condition = { parameters?: B1Params | null; kind: 'rule' | 'indicator'; key: string; operator: keyof typeof operators; value: string | number };
type Group = { join: Join; conditions: Condition[] };
type Options = { rules: Record<string, string>; pending_rules: Record<string, string>; indicators: Record<string, string>; latest_session: string };
type Config = {
  codes: string[]; asset: 'stock' | 'etf'; start: string; end: string; market: keyof typeof markets;
  entry_join: Join; entry_groups: Group[]; entry: keyof typeof timing; trigger: keyof typeof triggers;
  stop_loss_group?: number; stop_groups?: GroupJoins; reduction_groups?: GroupJoins;
  stop_loss: number | null; stop_join: Join; stop_lines: { line: keyof typeof lines; below: number; group?: number; ma_period?: number }[];
  take_profit: { gain: number; portion: number }[];
  reduction_join: Join;
  reductions: { kind: keyof typeof reductions; portion: number; after_profit: boolean; drawdown: number; group?: number; ma_period?: number; below?: number }[];
  max_hold: number | null; force_close: boolean; fee_bps: number;
};
type Fill = { date: string; price: number; portion: number; reason: string; return_pct?: number };
type Trade = { signal_date: string; entry_date: string; entry_price: number; fills: Fill[]; remaining_pct: number; return_pct: number; marked_return_pct: number };
type SymbolResult = {
  code: string; trade_count: number; win_rate: number | null; return_pct: number | null;
  best_trade_pct: number | null; worst_trade_pct: number | null; first_available: string | null; last_available: string | null;
  missing_dates: string[] | null; trades: Trade[]; open_position: Trade | null; reasons: Record<string, number>;
  insufficient: number; market_unknown: number; unfilled_signals: number; signal_dates: string[];
  bars: IndexBar[]; indicators: SeriesIndicator[];
};
type Summary = { id: number; codes: string[]; start: string; end: string; created_at: string };
type Run = Summary & { config: Config; result: { symbols: SymbolResult[] } };
type View = 'history' | 'wizard' | 'result';
type Asset = Config['asset'];
type CandidateSource = 'manual' | 'watchlist' | 'filter';
type Candidate = { code: string; price: number; change: number | null; amount: number | null };
type CandidateResult = { date: string; coverage: number; matched: number; candidates: Candidate[] };
type SignalPreview = { code: string; signal_dates: string[]; entry_dates: string[]; exit_dates: string[]; insufficient: number };
const isEtf = (code: string) => /^(?:51|52|56|58|15|16|18)\d{4}$/.test(code.trim().toUpperCase().replace(/^(SH|SZ|BJ)|\.(SH|SZ|SS|BJ)$/g, ''));
const matchesAsset = (code: string, asset: Asset) => isEtf(code) === (asset === 'etf');
const assetNames = { stock: '股票', etf: 'ETF' };
const sources = { manual: '指定标的', watchlist: '从自选导入', filter: '按条件筛选' };


const ruleCondition = (): Condition => ({ kind: 'rule', key: 'b1', operator: 'gt', value: 0 });
const indicatorCondition = (): Condition => ({ kind: 'indicator', key: 'close', operator: 'cross_up', value: 'ma20' });
function subtractYears(day: string, years: number) {
  const [year, month, date] = day.split('-').map(Number);
  const last = new Date(Date.UTC(year - years, month, 0)).getUTCDate();
  return new Date(Date.UTC(year - years, month - 1, Math.min(date, last))).toISOString().slice(0, 10);
}
function initialConfig(end: string): Config {
  return {
    codes: [], asset: 'stock', start: subtractYears(end, 1), end, market: 'any',
    entry_join: 'any', entry_groups: [{ join: 'any', conditions: [ruleCondition()] }], entry: 'next_open',
    trigger: 'touch', stop_loss: null, stop_join: 'any', stop_lines: [], take_profit: [],
    reduction_join: 'any', reductions: [], max_hold: null, force_close: true, fee_bps: 0,
  };
}
const pct = (value: number | null) => value === null ? '—' : `${value.toFixed(2)}%`;
const price = (value: number) => value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
const replace = <T,>(rows: T[], index: number, value: T) => rows.map((row, i) => i === index ? value : row);
const remove = <T,>(rows: T[], index: number) => rows.filter((_, i) => i !== index);

function Choice<T extends string>({ value, items, change, label }: { value: T; items: Record<T, string>; change: (value: T) => void; label: string }) {
  return <label className="grid gap-1">{label}<select aria-label={label} className={fields} value={value} onChange={e => change(e.target.value as T)}>
    {(Object.keys(items) as T[]).map(key => <option key={key} value={key}>{items[key]}</option>)}
  </select></label>;
}
function Num({ value, label, change, min = 0, max = 100, increment = 0.1 }: {
  value: number | null; label: string; change: (value: number | null) => void; min?: number; max?: number; increment?: number;
}) {
  return <label className="grid gap-1">{label}<input aria-label={label} className={`${fields} w-32`} type="number" min={min} max={max} step={increment} value={value ?? ''} onChange={e => change(e.target.value === '' ? null : e.target.valueAsNumber)} /></label>;
}

function EntrySettings({ config, options, update }: { config: Config; options: Options; update: (patch: Partial<Config>) => void }) {
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-3">
      <Choice label="成交时机" value={config.entry} items={timing} change={entry => update({ entry })} />
      <Choice label="条件组关系" value={config.entry_join} items={joins} change={entry_join => update({ entry_join })} />
    </div>
    {config.entry_groups.map((group, index) => {
      const setGroup = (value: Group) => update({ entry_groups: replace(config.entry_groups, index, value) });
      return <fieldset key={index} className="space-y-2 rounded-lg border border-border p-3">
        <legend className="px-1 font-medium">条件组 {index + 1}</legend>
        <div className="flex flex-wrap items-end gap-2">
          <Choice label="组内关系" value={group.join} items={joins} change={join => setGroup({ ...group, join })} />
          <button type="button" className={secondary} disabled={config.entry_groups.length === 1}
            onClick={() => update({ entry_groups: remove(config.entry_groups, index) })}>删除条件组</button>
        </div>
        {group.conditions.map((condition, row) => {
          const setCondition = (value: Condition) => setGroup({ ...group, conditions: replace(group.conditions, row, value) });
          return <div key={row} className="space-y-2"><div className="flex flex-wrap items-end gap-2">
            <Choice label="条件类型" value={condition.kind} items={{ rule: '内置战法', indicator: '指标条件' }}
              change={kind => setCondition(kind === 'rule' ? ruleCondition() : indicatorCondition())} />
            {condition.kind === 'rule'
              ? <Choice label="战法" value={condition.key} items={options.rules} change={key => setCondition({ ...condition, key, parameters: null })} />
              : <>
                <Choice label="指标" value={condition.key} items={options.indicators} change={key => setCondition({ ...condition, key })} />
                <Choice label="比较" value={condition.operator} items={operators} change={operator => setCondition({ ...condition, operator })} />
                <Choice label="比较对象" value={typeof condition.value === 'number' ? 'constant' : condition.value}
                  items={{ constant: '固定数值', ...options.indicators }} change={key => setCondition({ ...condition, value: key === 'constant' ? 0 : key })} />
                {typeof condition.value === 'number' && <Num label="比较数值" value={condition.value} min={-1e9} max={1e9} increment={0.01}
                  change={value => setCondition({ ...condition, value: value ?? 0 })} />}
              </>}
            <button type="button" className={secondary} disabled={group.conditions.length === 1}
              onClick={() => setGroup({ ...group, conditions: remove(group.conditions, row) })}>删除条件</button>
          </div>
          {condition.kind === 'rule' && ['b1', 'b1_weekly', 'b1_loose'].includes(condition.key) && <details>
            <summary className="cursor-pointer text-secondary-text">战法参数</summary>
            <div className="flex flex-wrap gap-3 pt-2">
              <Num label={`J 阈值（默认 ${condition.key === 'b1_loose' ? 20 : 13}）`} value={condition.parameters?.j ?? null} min={-200} max={200}
                change={j => setCondition({ ...condition, parameters: { ...condition.parameters, j } })} />
              <Num label="前三高／前三低量比（默认 2.40）" value={condition.parameters?.volume_ratio ?? null} min={0.01} increment={0.01}
                change={volume_ratio => setCondition({ ...condition, parameters: { ...condition.parameters, volume_ratio } })} />
              {(['touch_white', 'touch_yellow'] as const).map((key, i) => <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={condition.parameters?.[key] ?? false}
                  onChange={e => setCondition({ ...condition, parameters: { ...condition.parameters, [key]: e.target.checked } })} />
                {i === 0 ? '打到白线' : '打到黄线'}
              </label>)}
            </div>
          </details>}
          </div>;
        })}
        <button type="button" className={secondary} disabled={group.conditions.length >= 12}
          onClick={() => setGroup({ ...group, conditions: [...group.conditions, ruleCondition()] })}>添加条件</button>
      </fieldset>;
    })}
    <button type="button" className={secondary} disabled={config.entry_groups.length >= 8}
      onClick={() => update({ entry_groups: [...config.entry_groups, { join: 'all', conditions: [ruleCondition()] }] })}>添加条件组</button>
    <p className="text-xs text-secondary-text">待核对战法：{Object.values(options.pending_rules).join('、')}。自定义公式和其余战法参数待接入。</p>
  </div>;
}

function SellGroupSettings({ group, change }: { group?: number; change: (group: number) => void }) {
  return <Choice label="所属条件组" items={sellGroupOptions} value={String(group ?? 0) as SellGroup}
    change={value => change(Number(value))} />;
}

function SellGroupJoins({ used, joinsByGroup, change }: { used: (number | undefined)[]; joinsByGroup?: GroupJoins; change: (joins: GroupJoins) => void }) {
  const groups = [...new Set(used.filter(group => group))].sort();
  if (!groups.length) return null;
  return <div className="flex flex-wrap gap-2">{groups.map(group => {
    const key = String(group) as SellGroup;
    return <Choice key={key} label={`${sellGroupOptions[key]}组内关系`} value={joinsByGroup?.[key] ?? 'all'}
      items={joins} change={join => change({ ...joinsByGroup, [key]: join })} />;
  })}</div>;
}

function ExitSettings({ config, update }: { config: Config; update: (patch: Partial<Config>) => void }) {
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-3">
      <Choice label="触发模式" value={config.trigger} items={triggers} change={trigger => update({ trigger })} />
      <Num label="最长持有（日 K）" min={1} max={1300} increment={1} value={config.max_hold} change={max_hold => update({ max_hold })} />
      <Num label="单边费率（基点）" value={config.fee_bps} change={fee_bps => update({ fee_bps: fee_bps ?? 0 })} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={config.force_close} onChange={e => update({ force_close: e.target.checked })} />期末强平</label>
    </div>
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 font-medium">止损</legend>
      <div className="flex flex-wrap gap-3">
        <Num label="固定止损 (%)" value={config.stop_loss} min={0.1} max={99.9} change={stop_loss => update({ stop_loss })} />
        {config.stop_loss != null && <SellGroupSettings group={config.stop_loss_group} change={stop_loss_group => update({ stop_loss_group })} />}
        <Choice label="止损整体关系" value={config.stop_join} items={joins} change={stop_join => update({ stop_join })} />
      </div>
      {config.stop_lines.map((value, i) => <div key={i} className="flex flex-wrap items-end gap-2">
        <Choice label="止损参考线" value={value.line} items={lines}
          change={line => update({ stop_lines: replace(config.stop_lines, i, { ...value, line }) })} />
        {value.line === 'ma' && <Num label="均线周期（日 K）" min={2} max={250} increment={1} value={value.ma_period ?? 20}
          change={ma_period => update({ stop_lines: replace(config.stop_lines, i, { ...value, ma_period: ma_period ?? 20 }) })} />}
        <SellGroupSettings group={value.group} change={group => update({ stop_lines: replace(config.stop_lines, i, { ...value, group }) })} />
        <Num label="跌破幅度 (%)" max={99.9} value={value.below}
          change={below => update({ stop_lines: replace(config.stop_lines, i, { ...value, below: below ?? 0 }) })} />
        <button type="button" className={secondary} onClick={() => update({ stop_lines: remove(config.stop_lines, i) })}>移除</button>
      </div>)}
      <button type="button" className={secondary} disabled={config.stop_lines.length >= 5}
        onClick={() => update({ stop_lines: [...config.stop_lines, { line: 'white', below: 0 }] })}>添加线位止损</button>
      <SellGroupJoins used={[config.stop_loss != null ? config.stop_loss_group : undefined, ...config.stop_lines.map(item => item.group)]}
        joinsByGroup={config.stop_groups} change={stop_groups => update({ stop_groups })} />
    </fieldset>
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 font-medium">分批止盈</legend>
      {config.take_profit.map((value, i) => <div key={i} className="flex flex-wrap items-end gap-2">
        <Num label="止盈涨幅 (%)" min={0.1} max={1000} value={value.gain}
          change={gain => update({ take_profit: replace(config.take_profit, i, { ...value, gain: gain ?? 0 }) })} />
        <Num label="卖出比例 (%)" min={0.1} value={value.portion}
          change={portion => update({ take_profit: replace(config.take_profit, i, { ...value, portion: portion ?? 0 }) })} />
        <button type="button" className={secondary} onClick={() => update({ take_profit: remove(config.take_profit, i) })}>移除</button>
      </div>)}
      {!!config.take_profit.length && <p className="text-xs text-secondary-text">已规划卖出 {pct(config.take_profit.reduce((total, target) => total + target.portion, 0))}。各档按涨幅从低到高执行。</p>}
      <button type="button" className={secondary} disabled={config.take_profit.length >= 10} onClick={() => update({
        take_profit: [...config.take_profit, { gain: (config.take_profit.at(-1)?.gain ?? 0) + 10, portion: 50 }],
      })}>添加止盈档位</button>
    </fieldset>
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 font-medium">减仓与清仓</legend>
      <div className="flex gap-2"><Choice label="同阶段减仓条件关系" value={config.reduction_join} items={joins} change={reduction_join => update({ reduction_join })} /></div>
      {config.reductions.map((value, i) => {
        const set = (change: Partial<typeof value>) => update({ reductions: replace(config.reductions, i, { ...value, ...change }) });
        return <div key={i} className="flex flex-wrap items-end gap-2">
          <Choice label="退出条件" value={value.kind} items={reductions} change={kind => set({ kind })} />
          <Choice label="适用阶段" value={value.after_profit ? 'after' : 'all'} items={{ all: '全程', after: '仅止盈后' }} change={stage => set({ after_profit: stage === 'after' })} />
          <Choice label="执行动作" value={value.portion === 100 ? 'close' : 'reduce'} items={{ close: '清仓', reduce: '减仓' }}
            change={action => set({ portion: action === 'close' ? 100 : 50 })} />
          {value.portion !== 100 && <Num label="减仓比例 (%)" value={value.portion} min={0.1} max={99.9}
            change={portion => set({ portion: portion ?? 0 })} />}
          {value.kind === 'ma' && <Num label="均线周期（日 K）" min={2} max={250} increment={1} value={value.ma_period ?? 20}
            change={ma_period => set({ ma_period: ma_period ?? 20 })} />}
          {value.kind in lines && <Num label="跌破幅度 (%)" max={99.9} value={value.below ?? 0} change={below => set({ below: below ?? 0 })} />}
          <SellGroupSettings group={value.group} change={group => set({ group })} />
          {value.kind === 'drawdown' && <Num label="回撤 (%)" min={0.1} max={99.9} value={value.drawdown} change={drawdown => set({ drawdown: drawdown ?? 0 })} />}
          <button type="button" className={secondary} onClick={() => update({ reductions: remove(config.reductions, i) })}>移除</button>
        </div>;
      })}
      <button type="button" className={secondary} disabled={config.reductions.length >= 12}
        onClick={() => update({ reductions: [...config.reductions, { kind: 'didi', portion: 50, after_profit: false, drawdown: 5 }] })}>添加退出条件</button>
      <SellGroupJoins used={config.reductions.map(item => item.group)} joinsByGroup={config.reduction_groups}
        change={reduction_groups => update({ reduction_groups })} />
    </fieldset>
    <p className="text-xs text-secondary-text">同日顺序：止损 → 全程清仓与减仓 → 已止盈后的清仓与减仓 → 分批止盈 → 符合条件的止盈后退出 → 持有上限 → 期末强平。</p>
    <p className="text-xs text-secondary-text">固定止损、止盈和线位规则使用所选触发模式。滴滴、S1、砖色和盈转亏按收盘确认。减仓条件在各自适用阶段内组合。</p>
  </div>;
}

function describe(config: Config, options: Options) {
  const conditionLabel = (condition: Condition) => condition.kind === 'rule' ? [
    options.rules[condition.key], condition.parameters?.j != null && `J < ${condition.parameters.j}`,
    condition.parameters?.volume_ratio != null && `量比 ≥ ${condition.parameters.volume_ratio}`,
    condition.parameters?.touch_white && '打到白线', condition.parameters?.touch_yellow && '打到黄线',
  ].filter(Boolean).join(' · ') :
    `${options.indicators[condition.key]} ${operators[condition.operator]} ${typeof condition.value === 'string' ? options.indicators[condition.value] : condition.value}`;
  const joinWith = (join: Join) => join === 'all' ? ' 且 ' : ' 或 ';
  const groupLabel = (group: number | undefined, groupJoins?: GroupJoins) => group
    ? `（组 ${group} · ${joinWith(groupJoins?.[String(group) as SellGroup] ?? 'all').trim()}）` : '';
  const lineName = (line: keyof typeof lines, period?: number) => line === 'ma' ? `MA${period ?? 20}` : lines[line];
  return [
    ['候选池', `${config.asset === 'etf' ? 'ETF' : '股票'} · ${config.codes.join('、')}`],
    ['回测区间', `${config.start} 至 ${config.end} · ${markets[config.market]}`],
    ['买入规则', `${config.entry_groups.map(group => `(${group.conditions.map(conditionLabel).join(joinWith(group.join))})`).join(joinWith(config.entry_join))} · ${timing[config.entry]}`],
    ['卖出规则', [triggers[config.trigger], config.stop_loss && `止损 -${config.stop_loss}%${groupLabel(config.stop_loss_group, config.stop_groups)}`,
      ...config.stop_lines.map(item => `跌破${lineName(item.line, item.ma_period)} ${item.below}%${groupLabel(item.group, config.stop_groups)}`),
      (config.stop_lines.length > 0 && (config.stop_loss != null || config.stop_lines.length > 1)) && `止损整体${joinWith(config.stop_join).trim()}`,
      ...config.take_profit.map(item => `止盈 +${item.gain}% 卖 ${item.portion}%`),
      ...config.reductions.map(item => `${item.kind in lines ? `跌破${lineName(item.kind as keyof typeof lines, item.ma_period)} ${item.below ?? 0}%` : reductions[item.kind]}${item.kind === 'drawdown' ? ` ${item.drawdown}%` : ''}卖 ${item.portion}%（${item.after_profit ? '仅止盈后' : '全程'}）${groupLabel(item.group, config.reduction_groups)}`),
      config.reductions.length > 1 && `减仓整体${joinWith(config.reduction_join).trim()}`,
      config.max_hold && `持有上限 ${config.max_hold} 根`, config.force_close ? '期末强平' : '期末保留持仓',
      `单边费率 ${config.fee_bps} 基点`].filter(Boolean).join(' · ')],
  ];
}
function Preview({ config, options }: { config: Config; options: Options }) {
  return <dl className="grid gap-2">{describe(config, options).map(([label, value]) =>
    <div key={label} className="grid gap-1 border-b border-border pb-2 sm:grid-cols-[7rem_1fr]"><dt className="text-secondary-text">{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function reasonLabel(reason: string) {
  const [type, detail] = reason.split(':');
  if (type === 'all' || type === 'after_profit') return `${reductions[detail as keyof typeof reductions] ?? detail}${type === 'after_profit' ? '（止盈后）' : ''}`;
  if (type === 'take_profit') return `第 ${detail} 档止盈`;
  return ({ end: '期末强平', max_hold: '持有上限', stop_loss: '止损' })[type] ?? reason;
}

function TradeDetails({ trades, code }: { trades: Trade[]; code: string }) {
  return <div className="overflow-x-auto"><table className="w-full min-w-[43rem] text-left tabular-nums">
    <thead className="text-secondary-text"><tr>{['信号日', '买入', '退出成交', '剩余仓位', '已实现净收益'].map(label => <th key={label} className="px-2 py-1">{label}</th>)}</tr></thead>
    <tbody>{trades.map(trade => <tr key={trade.signal_date} className="border-t border-border align-top">
      <td className="px-2 py-1"><Link className="text-cyan underline" to={`/diagnose?${new URLSearchParams({ code, as_of: trade.signal_date })}`}>{trade.signal_date}</Link></td>
      <td className="px-2 py-1">{trade.entry_date} · {price(trade.entry_price)}</td>
      <td className="px-2 py-1">{trade.fills.length ? trade.fills.map((fill, index) => <div key={index}>
        {fill.date} · {price(fill.price)} · {pct(fill.portion)} · {reasonLabel(fill.reason)}{fill.return_pct != null && ` · ${pct(fill.return_pct)}`}
      </div>) : '尚未卖出'}</td>
      <td className="px-2 py-1">{pct(trade.remaining_pct)}</td><td className="px-2 py-1">{pct(trade.return_pct)}</td>
    </tr>)}</tbody>
  </table></div>;
}

function ResultChart({ symbol }: { symbol: SymbolResult }) {
  const [show, setShow] = useState(false);
  const [trend, setTrend] = useState(false);
  const [sub, setSub] = useState<'none' | SubIndicator>('none');
  if (!symbol.bars?.length) return null;
  const markers: ChartSignal[] = [...symbol.trades, ...(symbol.open_position ? [symbol.open_position] : [])].flatMap(trade => [
    { date: trade.entry_date, label: '买入', detail: price(trade.entry_price), placement: 'below' },
    ...trade.fills.map(fill => ({ date: fill.date, label: reasonLabel(fill.reason), detail: `${price(fill.price)} · ${pct(fill.portion)}`, placement: 'above' as const })),
  ]);
  return <div className="space-y-2">
    <button type="button" className={secondary} aria-expanded={show} onClick={() => setShow(value => !value)}>{show ? '收起日 K 成交图' : '查看日 K 成交图'}</button>
    {show && <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        <Choice label="副图指标" value={sub} items={{ none: '无', volume: '成交量', macd: 'MACD', kdj: 'KDJ', brick: '砖形图' }} change={setSub} />
        <label className="flex items-center gap-2"><input type="checkbox" checked={trend} onChange={e => setTrend(e.target.checked)} />显示白线和黄线</label>
      </div>
      <Suspense fallback={<p>正在加载成交图…</p>}>
        <BacktestChart bars={symbol.bars} indicators={symbol.indicators} signals={markers} trend={trend}
          ma={false} subs={sub === 'none' ? [] : [sub]} unit="" regimes={false} brickVersion="original" />
      </Suspense>
    </div>}
  </div>;
}

function Results({ run, options }: { run: Run; options: Options }) {
  return <div className="space-y-4">
    <Preview config={run.config} options={options} />
    {run.result.symbols.map(symbol => <section key={symbol.code} className="space-y-2 rounded-lg border border-border p-3">
      <h3 className="font-semibold">{symbol.code} · {symbol.trade_count} 笔平仓</h3>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[
        ['胜率', symbol.win_rate], ['累计净收益（复合）', symbol.return_pct],
        ['最佳单笔', symbol.best_trade_pct], ['最差单笔', symbol.worst_trade_pct],
      ].map(([label, value]) => <div key={label}><dt className="text-secondary-text">{label}</dt><dd>{pct(value as number | null)}</dd></div>)}</dl>
      <p className="text-xs text-secondary-text">信号 {symbol.signal_dates?.length ?? 0} 次 · 区间内行情 {symbol.first_available ?? '—'} 至 {symbol.last_available ?? '—'} · 指标不足 {symbol.insufficient} 日 · 市场状态缺失 {symbol.market_unknown} 日 · 期末未成交 {symbol.unfilled_signals} 次</p>
      {symbol.missing_dates === null ? <p className="text-xs text-secondary-text">交易日历不可用，无法核对缺失日期。</p> :
        symbol.missing_dates.length > 0 && <details className="text-xs text-secondary-text"><summary className="cursor-pointer">缺少 {symbol.missing_dates.length} 个交易日的日线（可能包含停牌）</summary>
          <p className="break-words">{symbol.missing_dates.join('、')}</p>
        </details>}
      {Object.keys(symbol.reasons).length > 0 && <p className="text-xs text-secondary-text">平仓交易的卖出原因 · {Object.entries(symbol.reasons).map(([reason, count]) => `${reasonLabel(reason)} ${count} 次`).join(' · ')}</p>}
      <ResultChart symbol={symbol} />
      {!!symbol.trades.length && <details open><summary className="cursor-pointer font-medium">交易明细 · {symbol.trade_count} 笔</summary><TradeDetails trades={symbol.trades} code={symbol.code} /></details>}
      {symbol.open_position && <><h4 className="font-medium">期末持仓 · 估值净收益 {pct(symbol.open_position.marked_return_pct)}</h4>
        <TradeDetails trades={[symbol.open_position]} code={symbol.code} /></>}
      {!symbol.trades.length && !symbol.open_position && <p className="text-secondary-text">{symbol.first_available ? '区间内没有模拟成交。' : '区间内没有本地日线。'}</p>}
    </section>)}
  </div>;
}

function CandidateFilter({ latest, selected, add }: { latest: string; selected: string[]; add: (code: string) => void }) {
  const [day, setDay] = useState(latest);
  const [minPrice, setMinPrice] = useState<number | null>(null);
  const [maxPrice, setMaxPrice] = useState<number | null>(null);
  const [minChange, setMinChange] = useState<number | null>(null);
  const [maxChange, setMaxChange] = useState<number | null>(null);
  const [sort, setSort] = useState('amount');
  const [order, setOrder] = useState('desc');
  const [result, setResult] = useState<CandidateResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function search() {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.get<CandidateResult>(`${endpoint}/candidates`, { params: {
        day, min_price: minPrice, max_price: maxPrice, min_change: minChange, max_change: maxChange, sort, descending: order === 'desc',
      } });
      setResult(data);
    } catch (e) {
      setResult(undefined);
      setError(getParsedApiError(e).message || '筛选失败。');
    } finally {
      setBusy(false);
    }
  }
  return <div className="space-y-2 rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1">筛选交易日<input className={fields} type="date" value={day} max={latest} onChange={e => setDay(e.target.value)} /></label>
      <Num label="最低股价" value={minPrice} change={setMinPrice} max={1e7} />
      <Num label="最高股价" value={maxPrice} change={setMaxPrice} max={1e7} />
      <Num label="最低涨幅 (%)" value={minChange} change={setMinChange} min={-100} max={1000} />
      <Num label="最高涨幅 (%)" value={maxChange} change={setMaxChange} min={-100} max={1000} />
      <Choice label="排序指标" value={sort} items={{ amount: '成交额', price: '股价', change: '涨跌幅' }} change={setSort} />
      <Choice label="排序方向" value={order} items={{ desc: '降序', asc: '升序' }} change={setOrder} />
      <button type="button" className={secondary} disabled={busy || !day || day > latest} onClick={() => void search()}>{busy ? '筛选中…' : '筛选候选'}</button>
    </div>
    <p className="text-xs text-secondary-text">按所选日期已有的本地 A 股日线筛选。行业、概念、历史市值、换手和估值条件待接入。</p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {result && <>
      <p className="text-secondary-text">{result.date} · 本地行情覆盖 {result.coverage} 只 · 符合 {result.matched} 只 · 显示 {result.candidates.length} 只</p>
      {result.candidates.map(row => <button type="button" key={row.code} className={`${secondary} mr-2 mb-2`}
        disabled={selected.includes(row.code) || selected.length >= 10} onClick={() => add(row.code)}>
        {row.code} · {price(row.price)} · {pct(row.change)} · {selected.includes(row.code) ? '已添加' : '加入'}
      </button>)}
    </>}
  </div>;
}

const pageSize = 20;
export default function HistoricalBacktestPage() {
  const [options, setOptions] = useState<Options>();
  const [config, setConfig] = useState<Config>();
  const [history, setHistory] = useState<Summary[]>([]);
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState<View>('history');
  const [step, setStep] = useState(0);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<CandidateSource>('manual');
  const [signals, setSignals] = useState<SignalPreview[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [run, setRun] = useState<Run>();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.get<Options>(`${endpoint}/options`, { signal: controller.signal })
      .then(({ data }) => setOptions(data)).catch(e => { if (!controller.signal.aborted) setError(getParsedApiError(e).message); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (view !== 'history') return;
    const controller = new AbortController();
    api.get<Summary[]>(`${endpoint}/runs`, { params: { limit: pageSize + 1, offset }, signal: controller.signal })
      .then(({ data }) => setHistory(data)).catch(e => { if (!controller.signal.aborted) setError(getParsedApiError(e).message); });
    return () => controller.abort();
  }, [view, offset, retry]);

  function update(patch: Partial<Config>) {
    setConfig(current => current && ({ ...current, ...patch }));
    setSignals(undefined);
    setError('');
  }
  function start(saved?: Config) {
    if (!options) return;
    setConfig(saved ?? initialConfig(options.latest_session));
    setStep(saved ? 4 : 0);
    setQuery('');
    setSource('manual');
    setSignals(undefined);
    setError('');
    setView('wizard');
  }
  function add(code: string) {
    const value = code.trim().toUpperCase();
    if (config && value && !matchesAsset(value, config.asset)) {
      setError(`${value} 与所选标的类型不一致。`);
      return;
    }
    if (config && value && config.codes.length < 10 && !config.codes.includes(value)) update({ codes: [...config.codes, value] });
    setQuery('');
  }
  async function importWatchlist() {
    if (!config) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await api.get<{ stock_codes: string[] }>('/api/v1/stocks/watchlist');
      const matching = data.stock_codes.filter(code => matchesAsset(code, config.asset));
      if (!matching.length) {
        setError(`自选中没有${assetNames[config.asset]}。`);
        return;
      }
      const codes = [...new Set([...config.codes, ...matching])];
      update({ codes: codes.slice(0, 10) });
      if (codes.length > 10) setError('候选池最多 10 只，本次导入到上限。');
    } catch (e) {
      setError(getParsedApiError(e).message);
    } finally {
      setBusy(false);
    }
  }
  async function previewSignals() {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post<{ symbols: SignalPreview[] }>(`${endpoint}/preview`, config, { timeout: 120000 });
      setSignals(data.symbols);
    } catch (e) {
      setError(getParsedApiError(e).message || '信号预览失败。');
    } finally {
      setBusy(false);
    }
  }
  async function execute(id?: number) {
    setBusy(true);
    setError('');
    try {
      const { data } = id === undefined
        ? await api.post<Run>(`${endpoint}/run`, config, { timeout: 120000 })
        : await api.get<Run>(`${endpoint}/runs/${id}`);
      if (id === undefined) setOffset(0);
      setRun(data);
      setView('result');
    } catch (e) {
      setError(getParsedApiError(e).message || '历史回测请求失败。');
    } finally {
      setBusy(false);
    }
  }

  return <main className="space-y-3 px-2 pb-6 text-sm">
    <header className="flex flex-wrap items-center gap-2">
      <h1 className="mr-auto text-base font-semibold">历史回测</h1>
      <button type="button" className={secondary} disabled={busy} onClick={() => { setView('history'); setError(''); }}>回测历史</button>
      <button type="button" className="btn-primary" disabled={busy || !options} onClick={() => start()}>新建回测</button>
    </header>
    {error && <p role="alert" className="text-danger">{error} {!options && <button className={secondary} onClick={() => { setError(''); setRetry(value => value + 1); }}>重试</button>}</p>}
    {view === 'history' && <section className="space-y-2 rounded-xl border border-border bg-card p-3" aria-label="回测历史">
      {history.length === 0 && <p className="text-secondary-text">{offset ? '这一页没有历史回测记录。' : '暂无历史回测记录。'}</p>}
      {history.slice(0, pageSize).map(item => <button type="button" key={item.id} disabled={busy || !options}
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left hover:bg-hover"
        onClick={() => void execute(item.id)}>
        <span>{item.codes.join('、')} · {item.start} 至 {item.end}</span>
        <time dateTime={item.created_at} className="text-secondary-text">{new Date(item.created_at).toLocaleString('zh-CN')}</time>
      </button>)}
      {(offset > 0 || history.length > pageSize) && <div className="flex gap-2">
        <button type="button" className={secondary} disabled={!offset || busy} onClick={() => setOffset(value => value - pageSize)}>上一页</button>
        <button type="button" className={secondary} disabled={history.length <= pageSize || busy} onClick={() => setOffset(value => value + pageSize)}>下一页</button>
      </div>}
    </section>}
    {view === 'result' && run && options && <section className="space-y-3 rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">回测结果</h2>
        <button type="button" className={secondary} onClick={() => start(run.config)}>沿用配置新建</button></div>
      <Results run={run} options={options} />
    </section>}
    {view === 'wizard' && config && options && <section className="space-y-3 rounded-xl border border-border bg-card p-3">
      <ol className="flex flex-wrap gap-2" aria-label="回测步骤">{steps.map((label, index) => <li key={label}>
        <button type="button" className={`${secondary} ${step === index ? 'border-cyan font-semibold' : ''}`}
          aria-current={step === index ? 'step' : undefined} disabled={busy || index > step} onClick={() => { setError(''); setStep(index); }}>{index + 1}. {label}</button>
      </li>)}</ol>
      <form className="space-y-3" onSubmit={e => {
        e.preventDefault();
        if (step === steps.length - 1) void execute();
        else { setError(''); setStep(step + 1); }
      }}>
        <fieldset disabled={busy} className="space-y-3">
          {step === 0 && <>
            <div className="flex flex-wrap items-end gap-2">
              <Choice label="标的类型" value={config.asset} items={assetNames}
                change={asset => { if (asset !== config.asset) { update({ asset, codes: [] }); setSource('manual'); setQuery(''); } }} />
              <button type="button" className={secondary} disabled={!config.codes.length} onClick={() => update({ codes: [] })}>清空候选池</button>
            </div>
            <div className="flex flex-wrap gap-2" aria-label="候选池来源">{(Object.keys(sources) as CandidateSource[])
              .filter(key => config.asset === 'stock' || key !== 'filter').map(key =>
                <button type="button" key={key} className={`${secondary} ${source === key ? 'border-cyan' : ''}`}
                  aria-pressed={source === key} onClick={() => setSource(key)}>{sources[key]}</button>)}</div>
            {source === 'manual' && <div className="flex max-w-lg items-center gap-2"><StockAutocomplete value={query} onChange={setQuery} onSubmit={add} disabled={busy || config.codes.length >= 10}
              placeholder="输入代码或名称，选择后添加" ariaLabel="添加候选标的" />
              <button type="button" className={secondary} disabled={!query.trim() || config.codes.length >= 10} onClick={() => add(query)}>添加代码</button></div>}
            {source === 'watchlist' && <button type="button" className={secondary} disabled={config.codes.length >= 10}
              onClick={() => void importWatchlist()}>导入全部自选{assetNames[config.asset]}</button>}
            {source === 'filter' && <CandidateFilter latest={options.latest_session} selected={config.codes} add={add} />}
            <ul className="flex flex-wrap gap-2" aria-label="已选标的">{config.codes.map(code => <li key={code}>
              <button type="button" className={secondary} aria-label={`移除 ${code}`} onClick={() => update({ codes: config.codes.filter(item => item !== code) })}>{code} ×</button>
            </li>)}</ul>
            <p className="text-xs text-secondary-text">已选 {config.codes.length}/10</p>
          </>}
          {step === 1 && <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">开始日期<input className={fields} type="date" value={config.start} required
                min={config.end ? subtractYears(config.end, 5) : undefined} max={config.end} onChange={e => update({ start: e.target.value })} /></label>
              <label className="grid gap-1">结束日期<input className={fields} type="date" value={config.end} required min={config.start}
                max={options.latest_session} onChange={e => update({ end: e.target.value })} /></label>
              <Choice label="市场环境" value={config.market} items={markets} change={market => update({ market })} />
            </div>
            <div className="flex flex-wrap gap-2">{[1, 2, 3, 5].map(years =>
              <button type="button" className={secondary} key={years} onClick={() => update({
                start: subtractYears(options.latest_session, years), end: options.latest_session,
              })}>近 {years} 年</button>)}</div>
            <p className="text-xs text-secondary-text">最长五年。市场环境使用本地活跃市值逐日多空状态。</p>
          </>}
          {step === 2 && <>
            <EntrySettings config={config} options={options} update={update} />
            <button type="button" className={secondary} onClick={() => void previewSignals()}>预览买卖点</button>
            {signals?.map(item => <details key={item.code} open className="rounded-md border border-border p-2">
              <summary className="cursor-pointer">{item.code} · 信号 {item.signal_dates.length} 次 · 买入 {item.entry_dates.length} 次 · 卖出 {item.exit_dates.length} 次</summary>
              <p>触发日期：{item.signal_dates.join('、') || '—'}</p>
              <p>买入：{item.entry_dates.join('、') || '—'}</p>
              <p>卖出：{item.exit_dates.join('、') || '—'}</p>
              {!!item.insufficient && <p className="text-secondary-text">指标数据不足 {item.insufficient} 日</p>}
            </details>)}
          </>}
          {step === 3 && <ExitSettings config={config} update={update} />}
          {step === 4 && <><Preview config={config} options={options} />
            <p className="text-xs text-secondary-text">使用本地日线模拟。分批卖出比例按初始仓位计算。同日成交优先级和统计口径仍需与参考网站逐笔对账。</p></>}
        </fieldset>
        <div className="flex gap-2">
          {step > 0 && <button type="button" className={secondary} disabled={busy} onClick={() => { setStep(step - 1); setError(''); }}>上一步</button>}
          <button className="btn-primary" disabled={busy || !config.codes.length}>
            {busy ? '处理中…' : step === steps.length - 1 ? '运行回测' : `下一步 · ${steps[step + 1]}`}
          </button>
        </div>
      </form>
    </section>}
  </main>;
}
