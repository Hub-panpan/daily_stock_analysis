import { Choice, Num } from './ExitSettings';
import { fields, secondary, joins, timing, markets, operators, type Join, type Condition, type Group, type Options, type Config, pct, replace, remove, reasonLabel, exitSummary } from './exitRules';
import type { Result } from './RuleBacktestPage';
import type { Batch } from './ResearchMatrix';
import type { Costs, Plan } from './exitRules';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import { getParsedApiError } from '../api/error';

import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import type { ChartSignal } from '../components/index-board/IndexChart';

const BacktestChart = lazy(() => import('../components/index-board/IndexChart'));

const endpoint = '/api/v1/backtest/historical';
type Fill = { date: string; price: number; portion: number; reason: string; return_pct?: number };
type Trade = { signal_date: string; entry_date: string; entry_price: number; fills: Fill[]; remaining_pct: number; return_pct: number; marked_return_pct: number };
type SymbolResult = {
  code: string; trade_count: number; win_rate: number | null; return_pct: number | null;
  best_trade_pct: number | null; worst_trade_pct: number | null; first_available: string | null; last_available: string | null;
  missing_dates: string[] | null; trades: Trade[]; open_position: Trade | null; reasons: Record<string, number>;
  insufficient: number; market_unknown: number; unfilled_signals: number; signal_dates: string[];
  bars: IndexBar[]; indicators: SeriesIndicator[];
};
type Summary = { scope?: string; id: number; codes: string[]; start: string; end: string; created_at: string };
export type Run = Summary & { config: Config; result: { symbols: SymbolResult[] } };
type Candidate = { code: string; price: number; change: number | null; amount: number | null };
type CandidateResult = { date: string; coverage: number; matched: number; candidates: Candidate[] };
const ruleCondition = (): Condition => ({ kind: 'rule', key: 'b1', operator: 'gt', value: 0 });
const indicatorCondition = (): Condition => ({ kind: 'indicator', key: 'close', operator: 'cross_up', value: 'ma20' });
const price = (value: number) => value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
export function EntrySettings({ config, options, update }: { config: Strategy; options: Options; update: (patch: Partial<Strategy>) => void }) {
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

function describe(config: Config, options: Options) {
  const conditionLabel = (condition: Condition) => condition.kind === 'rule' ? [
    options.rules[condition.key], condition.parameters?.j != null && `J < ${condition.parameters.j}`,
    condition.parameters?.volume_ratio != null && `量比 ≥ ${condition.parameters.volume_ratio}`,
    condition.parameters?.touch_white && '打到白线', condition.parameters?.touch_yellow && '打到黄线',
  ].filter(Boolean).join(' · ') :
    `${options.indicators[condition.key]} ${operators[condition.operator]} ${typeof condition.value === 'string' ? options.indicators[condition.value] : condition.value}`;
  const joinWith = (join: Join) => join === 'all' ? ' 且 ' : ' 或 ';
  return [
    ['候选池', `${config.asset === 'etf' ? 'ETF' : '股票'} · ${config.codes.join('、')}`],
    ['回测区间', `${config.start} 至 ${config.end} · ${markets[config.market]}`],
    ['买入规则', `${config.entry_groups.map(group => `(${group.conditions.map(conditionLabel).join(joinWith(group.join))})`).join(joinWith(config.entry_join))} · ${timing[config.entry]}`],
    ['卖出规则', [exitSummary(config),
      config.max_hold && `持有上限 ${config.max_hold} 根`, config.force_close ? '期末强平' : '期末保留持仓',
      `单边费率 ${config.fee_bps} 基点`].filter(Boolean).join(' · ')],
  ];
}
function Preview({ config, options }: { config: Config; options: Options }) {
  return <dl className="grid gap-2">{describe(config, options).map(([label, value]) =>
    <div key={label} className="grid gap-1 border-b border-border pb-2 sm:grid-cols-[7rem_1fr]"><dt className="text-secondary-text">{label}</dt><dd>{value}</dd></div>)}</dl>;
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

export function Results({ run, options }: { run: Run; options: Options }) {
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

export function CandidateFilter({ latest, selected, add }: { latest: string; selected: string[]; add: (code: string, date: string) => void }) {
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
        disabled={selected.includes(row.code) || selected.length >= 500} onClick={() => add(row.code, result.date)}>
        {row.code} · {price(row.price)} · {pct(row.change)} · {selected.includes(row.code) ? '已添加' : '加入'}
      </button>)}
    </>}
  </div>;
}


export type Strategy = Pick<Config, 'entry' | 'entry_join' | 'entry_groups'> & {unlimited?:boolean};
export type LabConfig = {
  scope?: string; codes?: string[]; rule?: string; code?: string; rules?: string[]; periods?: number[];
  plan?: Plan; plans?: Plan[]; hold_days?: number; start: string; end: string;
  market: string; fee_bps: number; costs: Costs; strategy: Strategy;
};
type Saved = Summary & {config: LabConfig; result: Batch | Result};
export type RecordData = Run | Saved;

function metrics(item: RecordData) {
  const data = item.result;
  if ('rows' in data) return data.rows.map(row => ({
    label: (data.params.strategy?.entry_groups.length ? '组合条件' : row.rule) + ' · ' + data.params.plans[row.plan_index].name + ' · ' + (data.params.strategy?.unlimited?'不限':row.days+'日'),
    count:row.count, mean:row.mean, rate:row.win_rate,
  }));
  return ('symbols' in data ? data.symbols : [data]).map(row => ({
    label:row.code, count:row.trade_count, rate:row.win_rate,
    mean:row.trades.length ? row.trades.reduce((sum,t) => sum+t.return_pct,0)/row.trades.length : null,
  }));
}

const pageSize = 20;
export function LabRecords({ open }: {open: (item: RecordData, reuse: boolean) => void}) {
  const [offset,setOffset] = useState(0);
  const [items,setItems] = useState<Summary[]>([]);
  const [compare,setCompare] = useState<RecordData[]>([]);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const [revision,refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.get<Summary[]>(endpoint+'/runs',{params:{limit:pageSize+1,offset},signal:controller.signal})
      .then(({data}) => { if (!controller.signal.aborted) setItems(data); })
      .catch(e => { if (!controller.signal.aborted) setError(getParsedApiError(e).message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  },[offset,revision]);
  async function act(id:number, action:'open'|'compare'|'reuse'|'delete') {
    if (action==='delete' && !window.confirm('永久删除回测记录 #'+id+'？行情和其他记录会保留。')) return;
    setError(''); setLoading(true);
    try {
      const url = endpoint+'/runs/'+id;
      if (action==='delete') {
        await api.delete(url);
        setCompare(compare.filter(x=>x.id!==id));
        if (items.length===1 && offset) setOffset(offset-pageSize);
        else refresh(v=>v+1);
        return;
      }
      if (action==='compare' && compare.some(x=>x.id===id)) {
        setCompare(compare.filter(x=>x.id!==id)); return;
      }
      const {data} = await api.get<RecordData>(url);
      if (action==='compare') setCompare([...compare,data]);
      else open(data,action==='reuse');
    } catch(e) { setError(getParsedApiError(e).message); }
    finally { setLoading(false); }
  }
  return <section className="space-y-2 rounded-xl border border-border bg-card p-3">
    {error && <p role="alert">{error}</p>}
    {!!compare.length && <div className="max-h-72 overflow-auto rounded-lg bg-surface p-3">
      <strong>记录对比 · 按平仓交易等权统计，最多 4 条记录</strong>
      {compare.map(item=><div key={item.id} className="mt-2">
        <button className={secondary} onClick={()=>setCompare(compare.filter(x=>x.id!==item.id))}>#{item.id} · {item.start} 至 {item.end} ×</button>
        {metrics(item).map((row,i)=><div key={i} className="grid grid-cols-2 gap-2 py-1 tabular-nums md:grid-cols-4">
          <span>{row.label}</span><span>{row.count} 笔</span><span>平均 {pct(row.mean)}</span><span>胜率 {pct(row.rate)}</span>
        </div>)}
      </div>)}
    </div>}
    {loading && <p>正在读取记录…</p>}
    {!loading && !error && !items.length && <p>暂无回测记录</p>}
    {items.slice(0,pageSize).map(item=>{
      const checked=compare.some(x=>x.id===item.id);
      return <fieldset disabled={loading} key={item.id} className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border py-2">
        <button className={secondary} aria-pressed={checked} disabled={!checked && compare.length>=4} onClick={()=>act(item.id,'compare')}>{checked?'取消对比':'对比'}</button>
        <button className="min-w-0 flex-1 text-left hover:text-cyan" onClick={()=>act(item.id,'open')}>
          #{item.id} · {item.scope==='stock'?'全市场':item.scope==='etf'?'ETF':item.codes.slice(0,3).join('、')+(item.codes.length>3?' 等 '+item.codes.length+' 只':'')}
          <span className="ml-3">{item.start} 至 {item.end}</span>
          <span className="block text-xs text-secondary-text">{new Date(item.created_at).toLocaleString('zh-CN')}</span>
        </button>
        <button className={secondary} onClick={()=>act(item.id,'open')}>查看</button>
        <button className={secondary} onClick={()=>act(item.id,'reuse')}>复用配置</button>
        <button className="text-danger" onClick={()=>act(item.id,'delete')}>删除</button>
      </fieldset>;
    })}
    {(offset>0 || items.length>pageSize) && <div className="flex gap-2">
      <button disabled={loading || !offset} onClick={()=>setOffset(offset-pageSize)}>上一页</button>
      <button disabled={loading || items.length<=pageSize} onClick={()=>setOffset(offset+pageSize)}>下一页</button>
    </div>}
  </section>;
}
