import { useEffect, useState } from 'react';
import { getTodayInShanghai } from '../../utils/format';
import { indexBoardApi } from '../../api/indexBoard';
import type { Period, SeriesSignal } from '../../api/indexBoard';

type Props = { period: Period; revision: number; onFocus: (signal: SeriesSignal) => void };
const signalTypes = { regime_long: '转多头', regime_short: '转空头', trend_golden: '白黄线金叉', trend_death: '白黄线死叉', brick_green_red: '砖形绿转红', brick_blue: '优化版蓝砖' };
function recentSixMonths() {
  const toDate = getTodayInShanghai();
  const start = new Date(`${toDate}T12:00:00Z`);
  const day = start.getUTCDate();
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - 6);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, lastDay));
  return { fromDate: start.toISOString().slice(0, 10), toDate };
}

export default function MarketSeriesRecords({ period, revision, onFocus }: Props) {
  const [signals, setSignals] = useState<SeriesSignal[]>([]);
  const [filter, setFilter] = useState('');
  const [{ fromDate, toDate }, setDateRange] = useState(recentSixMonths);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    indexBoardApi.signals(period, filter, fromDate, toDate).then(items => { if (active) { setError(''); setSignals(items); } })
      .catch(() => { if (active) setError('信号记录读取失败，请刷新页面重试。'); });
    return () => { active = false; };
  }, [period, filter, fromDate, toDate, revision]);
  const matching = signals.filter(signal => (!fromDate || signal.date >= fromDate) && (!toDate || signal.date <= toDate));
  const recentDates = new Set([...new Set(matching.map(signal => signal.date))].sort().reverse().slice(0, 10));
  const visible = matching.filter(signal => recentDates.has(signal.date));
  return <section className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
    <h2 className="font-semibold">信号记录</h2>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="flex flex-wrap items-center gap-3 text-sm"><select aria-label="信号类型" className="rounded-lg border border-border bg-card px-2 py-2" value={filter} onChange={event => setFilter(event.target.value)}><option value="">全部信号</option>{Object.entries(signalTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><label>从 <input aria-label="信号开始日期" type="date" className="rounded-lg border border-border bg-card px-2 py-1" value={fromDate} onChange={event => setDateRange(range => ({ ...range, fromDate: event.target.value }))} /></label><label>至 <input aria-label="信号结束日期" type="date" className="rounded-lg border border-border bg-card px-2 py-1" value={toDate} onChange={event => setDateRange(range => ({ ...range, toDate: event.target.value }))} /></label></div>
    <p className="text-xs text-secondary-text">当前为{period === 'daily' ? '日' : period === 'weekly' ? '周' : '月'}线，按筛选条件最多显示300条信号，基于已完成交易日的数据；周／月末根信号可能随本周期新数据修订。历史回算不表示当时曾实际发出提醒；点击记录定位图表。</p>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-secondary-text"><tr><th className="py-2">数据日期</th><th>信号</th><th>收盘</th><th>记录来源</th><th>查看</th></tr></thead><tbody>{visible.map(signal => <tr className="border-t border-border" key={`${signal.date}-${signal.signal_type}`}><td className="whitespace-nowrap py-3">{signal.date}</td><td className="whitespace-nowrap">{signal.label}</td><td className="tabular-nums">{signal.values.close.toFixed(2)}</td><td className="whitespace-nowrap text-xs text-secondary-text">{signal.origin === 'historical' ? '历史回算' : signal.origin === 'recalculated' ? '修订重算' : '增量生成'}</td><td><button className="text-cyan underline" onClick={() => onFocus(signal)}>定位</button></td></tr>)}</tbody></table>{!visible.length && <p className="py-5 text-sm text-secondary-text">暂无匹配信号。导入文件后可生成历史记录。</p>}</div>
  </section>;
}
