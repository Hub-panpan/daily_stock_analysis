import { useEffect, useState } from 'react';
import { getTodayInShanghai } from '../../utils/format';
import { indexBoardApi } from '../../api/indexBoard';
import type { ImportPreview, Period, SeriesSignal } from '../../api/indexBoard';

type Props = { period: Period; revision: number; onImported: () => void; onFocus: (signal: SeriesSignal) => void };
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

export default function MarketSeriesRecords({ period, revision, onImported, onFocus }: Props) {
  const [files, setFiles] = useState<ImportPreview[] | null>(null);
  const [signals, setSignals] = useState<SeriesSignal[]>([]);
  const [filter, setFilter] = useState('');
  const [{ fromDate, toDate }, setDateRange] = useState(recentSixMonths);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    indexBoardApi.signals(period, filter, fromDate, toDate).then(items => { if (active) setSignals(items); })
      .catch(() => { if (active) setError('信号记录读取失败，请刷新页面重试。'); });
    return () => { active = false; };
  }, [period, filter, fromDate, toDate, revision]);
  async function scan() {
    setBusy(true); setError(''); setMessage('');
    try { setFiles(await indexBoardApi.scanImports()); }
    catch { setError('文件检查失败，请确认导出文件已放入配置目录。'); }
    finally { setBusy(false); }
  }
  async function apply(file: ImportPreview) {
    setApplying(file.file); setError(''); setMessage('');
    try {
      const result = await indexBoardApi.applyImport(file, file.revised > 0);
      setMessage(result.skipped ? '此文件已经导入，已跳过。' : `导入完成：新增 ${result.new} 条，修订 ${result.revised} 条，重建 ${result.signals} 条信号。`);
      setFiles(null); onImported();
    } catch { setError('导入未完成。文件或数据库可能已变化，请重新检查文件预览；历史修订须确认后导入。'); }
    finally { setApplying(null); }
  }
  const matching = signals.filter(signal => (!fromDate || signal.date >= fromDate) && (!toDate || signal.date <= toDate));
  const recentDates = new Set([...new Set(matching.map(signal => signal.date))].sort().reverse().slice(0, 10));
  const visible = matching.filter(signal => recentDates.has(signal.date));
  return <section className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">数据更新与信号记录</h2><p className="mt-1 text-xs text-secondary-text">把人工导出的 dashboard JSON 放入导入目录，再检查文件。活跃市值不自动抓取外站。</p></div><button className="btn-secondary" disabled={busy || applying !== null} onClick={() => void scan()}>{busy ? '检查中…' : '检查导入文件'}</button></div>
    {message && <p role="status" className="text-sm text-success">{message}</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {files && <div className="space-y-3">{!files.length && <p className="text-sm text-secondary-text">目录内没有 JSON 文件，请先放入导出文件。</p>}{files.map(file => <div key={file.file} className="space-y-2 rounded-xl border border-border p-3 text-sm">
      <p className="break-all font-medium">{file.file}</p>
      {file.error ? <p className="text-danger">无法导入：{file.error}</p> : <><p className="text-secondary-text">{file.start} — {file.end} · 新增 {file.new} · 修订 {file.revised} · 未变化 {file.unchanged}</p>
      {file.revised > 0 && <div className="text-xs text-warning"><p>修订范围 {file.revised_start} — {file.revised_end}；导入后重算受影响信号。下列最多展示10条差异。</p>{file.revisions.map(row => <p key={row.date}>{row.date}：{row.changes.map(change => `${change.field} ${change.previous ?? '未知'} → ${change.incoming ?? '未知'}`).join('；')}</p>)}</div>}
      <button className="btn-secondary" disabled={file.already_imported || applying !== null} onClick={() => void apply(file)}>{file.already_imported ? '已导入，跳过' : applying === file.file ? '正在导入…' : file.revised ? '确认导入并修订历史' : '确认导入'}</button></>}
    </div>)}</div>}
    <div className="flex flex-wrap items-center gap-3 text-sm"><select aria-label="信号类型" className="rounded-lg border border-border bg-card px-2 py-2" value={filter} onChange={event => setFilter(event.target.value)}><option value="">全部信号</option>{Object.entries(signalTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><label>从 <input aria-label="信号开始日期" type="date" className="rounded-lg border border-border bg-card px-2 py-1" value={fromDate} onChange={event => setDateRange(range => ({ ...range, fromDate: event.target.value }))} /></label><label>至 <input aria-label="信号结束日期" type="date" className="rounded-lg border border-border bg-card px-2 py-1" value={toDate} onChange={event => setDateRange(range => ({ ...range, toDate: event.target.value }))} /></label></div>
    <p className="text-xs text-secondary-text">当前为{period === 'daily' ? '日' : period === 'weekly' ? '周' : '月'}线，按筛选条件最多显示300条信号，基于已完成交易日的数据；周／月末根信号可能随本周期新数据修订。历史回算不表示当时曾实际发出提醒；点击记录定位图表。</p>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-secondary-text"><tr><th className="py-2">数据日期</th><th>信号</th><th>收盘</th><th>记录来源</th><th>查看</th></tr></thead><tbody>{visible.map(signal => <tr className="border-t border-border" key={`${signal.date}-${signal.signal_type}`}><td className="whitespace-nowrap py-3">{signal.date}</td><td className="whitespace-nowrap">{signal.label}</td><td className="tabular-nums">{signal.values.close.toFixed(2)}</td><td className="whitespace-nowrap text-xs text-secondary-text">{signal.origin === 'historical' ? '历史回算' : signal.origin === 'recalculated' ? '修订重算' : '增量生成'}</td><td><button className="text-cyan underline" onClick={() => onFocus(signal)}>定位</button></td></tr>)}</tbody></table>{!visible.length && <p className="py-5 text-sm text-secondary-text">暂无匹配信号。导入文件后可生成历史记录。</p>}</div>
  </section>;
}
