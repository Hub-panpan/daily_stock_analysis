import { reasonLabel, exitSummary, type Costs, type Plan } from './exitRules';
import { useEffect, useState, type ReactNode } from 'react';
import api from '../api';
import { systemConfigApi } from '../api/systemConfig';
import { getParsedApiError } from '../api/error';
import type { Strategy } from './LabTools';
import type { Result } from './RuleBacktestPage';

const metrics = { mean: '平均收益', win_rate: '胜率', payoff: '盈亏比', median: '中位数', count: '成交笔数', worst: '最低收益', best: '最高收益' };
type Metric = keyof typeof metrics;
type Stats = Record<Metric, number | null> & { count: number };
type Row = Stats & {
  plan_index: number; avg_days: number | null; reasons: Record<string,number>;
  execution: { signals?:number; matched_symbols?:number; insufficient?:number; blocked_entries:number; blocked_exits:number; incomplete_signals:number };
  rule: string; days: number; years: Record<string, Stats>;
  months: Record<string, number>; markets: Record<string, Stats>;
};
const markets = { any: '全部环境', bull: '牛市', bear: '熊市', unknown: '未标注' };
const scopes = { watchlist: '自选观察池', custom: '指定列表', stock: '本地 A 股', etf: '本地 ETF' };
export type Batch = {
  id: string; total: number; skipped: string[]; rows: Row[];
  params: { strategy?: Strategy; plans: Plan[]; costs: Costs; start: string; end: string; fee_bps: number; market: keyof typeof markets; scope: keyof typeof scopes };
};
type Rank = Pick<Stats, 'count' | 'mean' | 'win_rate' | 'payoff'> & { code: string; name?: string };
type Sort = 'mean' | 'win_rate' | 'payoff' | 'count';
type Render = (data: Result) => ReactNode;
const keys = Object.keys(metrics) as Metric[];
const panel = 'min-w-0 rounded-xl border border-border bg-card p-3 tabular-nums';
const input = 'rounded-md border border-border bg-card px-2 py-1';
const base = '/api/v1/backtest/rules';
const format = (v: number | null, key: Metric = 'mean') => v == null ? '—' :
  key === 'count' ? v.toLocaleString() : v.toFixed(2) + (key === 'payoff' ? '' : '%');
function tint(v: number | null, max: number, key: Metric = 'mean') {
  if (v == null) return {};
  const color = ['count', 'payoff', 'win_rate'].includes(key) ? '14,165,190' : v >= 0 ? '239,68,68' : '16,160,133';
  return { backgroundColor: 'rgba(' + color + ',' + (0.04 + 0.25 * Math.abs(v) / (max || 1)) + ')' };
}

export default function ResearchMatrix({ batch, rules, renderReplay }: {
  batch: Batch; rules: Record<string, string>; renderReplay: Render;
}) {
  const { rows, params } = batch;
  const [metric, setMetric] = useState<Metric>('mean');
  const leader = rows.filter(r => r.count).sort((a, b) => b.mean! - a.mean!)[0];
  const [row, select] = useState(leader ?? rows[0]);
  const title = (r: Row) => (params.strategy?.entry_groups.length ? '组合条件' : rules[r.rule]) + ' · ' + (r.plan_index+1) + ' ' + params.plans[r.plan_index].name;
  const periods = [...new Set(rows.map(r => r.days))].sort((a, b) => a - b);
  const scale = Math.max(...rows.map(r => Math.abs(r[metric] ?? 0)));
  const monthlyScale = Math.max(...Object.values(row.months).map(Math.abs), 0);
  const annualScale = Math.max(...Object.values(row.years).map(y => Math.abs(y.mean ?? 0)), 0);
  return <div className="space-y-3">
    <section className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{scopes[params.scope]} · {batch.total} 只 · {params.start} 至 {params.end}</h2>
        <span className="text-xs text-secondary-text">{markets[params.market]} · {params.costs.conservative ? '保守成交' : '宽松模拟'} · {params.costs.force_close ? '期末强平' : '仅已平仓'} · 买 {params.fee_bps} / 卖 {params.costs.sell_bps ?? params.fee_bps} 基点 · 税 {params.costs.tax_bps} · 滑点 {params.costs.slip_bps} · 按成交等权，非组合收益</span>
      </header>
      {batch.id.startsWith('saved-') && <p className="text-xs text-secondary-text">排行为保存时的快照。点击个股后按当前本地历史行情重新计算成交图。</p>}
      {batch.skipped.length > 0 && <details className="max-h-28 overflow-auto break-all text-xs">
        <summary>无区间行情 {batch.skipped.length} 只</summary>{batch.skipped.join('、')}</details>}
      <div className="my-3 flex flex-wrap items-center justify-between gap-2">
        <span>{leader ? '平均收益最高 · ' + title(leader) + ' / ' + (params.strategy?.unlimited?'不限':leader.days+' 日') + ' · ' + format(leader.mean) + ' · ' + leader.count + ' 笔' : '没有完成的交易'}</span>
        <select aria-label="对比指标" className={input} value={metric} onChange={e => setMetric(e.target.value as Metric)}>
          {keys.map(k => <option key={k} value={k}>{metrics[k]}</option>)}
        </select>
      </div>
      <div className="overflow-auto"><table className="w-full whitespace-nowrap text-center">
        <thead className="text-xs text-secondary-text"><tr><th className="text-left">战法 · 卖出方案 / 上限</th>
          {periods.map(n => <th className="pb-2" key={n}>{params.strategy?.unlimited?'不限':n+' 日'}</th>)}</tr></thead>
        <tbody>{rows.filter(r => r.days === periods[0]).map(first => <tr key={first.rule + first.plan_index}>
          <th className="pr-3 text-left font-medium">{title(first)}</th>
          {periods.map(n => {
            const item = rows.find(r => r.rule === first.rule && r.plan_index === first.plan_index && r.days === n)!;
            return <td key={n} className="p-0.5"><button style={tint(item[metric], scale, metric)}
              aria-label={title(first) + ' ' + n + ' 日 ' + format(item[metric], metric)} aria-pressed={row === item}
              className="w-full rounded-md px-3 py-2 hover:underline aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-cyan"
              onClick={() => select(item)}>{format(item[metric], metric)}</button></td>;
          })}
        </tr>)}</tbody>
      </table></div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
        <strong>{title(row)} · {params.strategy?.unlimited?'不限':row.days+' 日'}</strong>
        {keys.map(k => <span key={k}><small className="mr-1 text-secondary-text">{metrics[k]}</small>{format(row[k], k)}</span>)}
      </div>
      <p className="mt-2 text-xs text-secondary-text">命中 {row.execution.matched_symbols ?? 0} 只 · 信号 {row.execution.signals ?? 0} 次 · 指标不足 {row.execution.insufficient ?? 0} 个交易日样本 · {params.strategy?.entry==='close'?'信号日收盘':'次日开盘'}</p>
      <p className="mt-2 text-xs text-secondary-text">{exitSummary(params.plans[row.plan_index])} · 平均持有 {row.avg_days?.toFixed(1) ?? '—'} 日 · 买入受阻 {row.execution.blocked_entries} 次 · 持仓不可卖 {row.execution.blocked_exits} 日 · 未完成 {row.execution.incomplete_signals} 次</p>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">已平仓卖出原因（按成交次数）
        {Object.entries(row.reasons).map(([reason,n]) => <span key={reason}>{reasonLabel(reason)} × {n}</span>)}
      </div>
    </section>
    {row.count > 0 && <>
      <section className={panel + ' overflow-auto'}>
        <h3 className="mb-2 font-semibold">信号年度与市场环境 <small className="font-normal text-secondary-text">· 月格显示单笔平均净收益，红涨绿跌</small></h3>
        <table className="w-full whitespace-nowrap text-right text-xs">
          <thead className="text-secondary-text"><tr>{['分组', '笔数', '胜率', '盈亏比', '平均收益'].map(h => <th key={h} className="px-2">{h}</th>)}
            {Array.from({ length: 12 }, (_, i) => <th className="text-center" key={i}>{i+1}月</th>)}</tr></thead>
          <tbody>{Object.entries(row.years).map(([year, stats]) => <tr key={year}>
            <th className="p-2">{year}</th><td>{stats.count}</td><td>{format(stats.win_rate)}</td><td>{format(stats.payoff, 'payoff')}</td>
            <td className="relative px-2"><span className="absolute inset-y-1 left-1 opacity-20"
              style={{ backgroundColor: (stats.mean ?? 0) >= 0 ? '#ef4444' : '#16a085',
                width: Math.abs(stats.mean ?? 0) / (annualScale || 1) * 95 + '%' }} />{format(stats.mean)}</td>
            {Array.from({ length: 12 }, (_, i) => {
              const v = row.months[year + '-' + String(i+1).padStart(2, '0')];
              return <td key={i} className="border-2 border-card px-1 text-center" style={tint(v, monthlyScale)}>{format(v)}</td>;
            })}
          </tr>)}
          {Object.entries(row.markets).map(([key, stats]) => <tr key={key} className="border-t border-border">
            <th className="p-2">{markets[key as keyof typeof markets]}</th><td>{stats.count}</td><td>{format(stats.win_rate)}</td>
            <td>{format(stats.payoff, 'payoff')}</td><td className="px-2">{format(stats.mean)}</td><td colSpan={12} />
          </tr>)}</tbody>
        </table>
      </section>
      <Ranking key={row.rule + ':' + row.days + ':' + row.plan_index} batch={batch} row={row} name={title(row)} renderReplay={renderReplay} />
    </>}
  </div>;
}

function Ranking({ batch, row, name, renderReplay }: { batch: Batch; row: Row; name: string; renderReplay: Render }) {
  const [items, setItems] = useState<Rank[]>();
  const [minimum, setMinimum] = useState(5);
  const [sort, setSort] = useState<Sort>('mean');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const [code, setCode] = useState('');
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const { rule, days } = row;
  const { id, params } = batch;
  useEffect(() => {
    const controller = new AbortController();
    api.get<Rank[]>((id.startsWith('saved-') ? '/api/v1/backtest/historical/runs/'+id.slice(6) : base+'/tasks/'+id)+'/ranking', { params: { rule, days, plan_index:row.plan_index }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setItems(data); })
      .catch(err => { if (!controller.signal.aborted) setError(getParsedApiError(err).message || '排行加载失败'); });
    return () => controller.abort();
  }, [id, rule, days, row.plan_index]);
  useEffect(() => {
    if (!code) return;
    const controller = new AbortController();
    const { start, end, market, fee_bps } = params;
    api.post<Result>(base + '/run', { code, rule, strategy:params.strategy, hold_days: days, start, end, market, fee_bps, costs:params.costs, plan:params.plans[row.plan_index], include_bars: true },
      { signal: controller.signal, timeout: 120000 })
      .then(({ data }) => { if (!controller.signal.aborted) setResult(data); })
      .catch(err => { if (!controller.signal.aborted) setError(getParsedApiError(err).message || '复盘失败'); });
    return () => controller.abort();
  }, [code, rule, days, params, row.plan_index]);

  async function add(symbol: string) {
    setAdding(true);
    setError('');
    try {
      await systemConfigApi.addToWatchlist(symbol);
      setAdded(previous => [...previous, symbol]);
    } catch (err) {
      setError(getParsedApiError(err).message || '加入自选失败');
    } finally {
      setAdding(false);
    }
  }
  const filtered = items?.filter(r => r.count >= minimum && (sort !== 'payoff' || r.payoff != null) && (r.code + ' ' + (r.name ?? '')).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => ((b[sort] ?? -Infinity) - (a[sort] ?? -Infinity)) || b.count - a.count || a.code.localeCompare(b.code));
  return <section className={panel + ' space-y-3'}>
    <header className="flex flex-wrap items-center gap-3">
      <h3 className="mr-auto font-semibold">个股排行 · {name} / {params.strategy?.unlimited?'不限':days+' 日'} · {filtered?.length ?? '—'} 只</h3>
      <input className={input + ' w-36'} placeholder="代码或名称" aria-label="筛选证券" value={query} onChange={e => setQuery(e.target.value)} />
      <label>至少 <input type="number" className={input + ' w-16'} min={1} value={minimum} onChange={e => setMinimum(Number(e.target.value))} /> 笔</label>
      <select aria-label="排行指标" className={input} value={sort} onChange={e => setSort(e.target.value as Sort)}>
        {(['mean', 'win_rate', 'payoff', 'count'] as const).map(k => <option key={k} value={k}>{metrics[k]} ↓</option>)}
      </select>
    </header>
    {sort === 'payoff' && <p className="text-xs text-secondary-text">仅列出同时有盈利和亏损交易的证券。</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {code && <div className="space-y-2">
      <button className="text-cyan" onClick={() => { setCode(''); setResult(undefined); setError(''); }}>收起复盘 ×</button>
      {result ? renderReplay(result) : !error && <span> 正在加载 {code}…</span>}
    </div>}
    {!items && !error && <p>正在加载排行…</p>}
    {filtered?.length === 0 && <p>没有符合条件的证券。<button className="text-cyan" onClick={() => { setMinimum(1); setQuery(''); setSort('mean'); }}>查看全部成交标的</button></p>}
    {!!filtered?.length && <div className="max-h-96 overflow-auto">
      <table className="w-full whitespace-nowrap text-right">
        <thead className="sticky top-0 bg-card text-xs text-secondary-text"><tr>
          {['排名', '证券', '笔数', '胜率', '平均收益', '盈亏比', '操作'].map(h => <th className="px-2 py-2" key={h}>{h}</th>)}</tr></thead>
        <tbody>{filtered.slice(0, limit).map((r, i) => <tr key={r.code} className={'border-t border-border hover:bg-hover ' + (code === r.code ? 'bg-cyan/10' : '')}>
          <td className="p-2">{i+1}</td><td className="px-2">{r.name} {r.code}</td><td className="px-2">{r.count}</td>
          <td className="px-2">{format(r.win_rate)}</td><td className="px-2">{format(r.mean)}</td><td className="px-2">{format(r.payoff, 'payoff')}</td>
          <td className="space-x-3 px-2 text-cyan"><button onClick={() => {
            if (code !== r.code) { setError(''); setResult(undefined); setCode(r.code); }
          }}>K 线复盘</button>
            {params.scope !== 'watchlist' && <button disabled={adding || added.includes(r.code)} onClick={() => void add(r.code)}>
              {added.includes(r.code) ? '已加入' : '加入自选'}</button>}</td>
        </tr>)}</tbody>
      </table>
      {filtered.length > limit && <button className="w-full py-2 text-cyan" onClick={() => setLimit(limit + 50)}>再显示 50 只</button>}
    </div>}
  </section>;
}
