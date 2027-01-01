import ImportLatest from '../components/index-board/ImportLatest';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, RefreshCw } from 'lucide-react';
import type { ChartSignal } from '../components/index-board/IndexChart';
import IndexChart from '../components/index-board/IndexChart';
import MarketSeriesRecords from '../components/index-board/MarketSeriesRecords';
import { indexBoardApi } from '../api/indexBoard';
import type { IndexHistory, IndexKey, Period, WindowRange, SubIndicator, TradeSignalReason } from '../api/indexBoard';

const tradeReasons: Record<TradeSignalReason, string> = {
  daily_rise: '单日涨幅 ≥ 4.0%', two_day_rise: '两日涨跌幅相加 ≥ 4.0%',
  daily_drop: '单日跌幅 ≥ 2.3%', below_ma10: '收盘低于 MA10',
};
const amvMaPeriods = [10, 20, 60] as const;
const indexMaPeriods = [5, ...amvMaPeriods] as const;

const indices: [IndexKey, string][] = [['amv', '活跃市值'], ['sh', '上证'], ['sz', '深证'], ['star50', '科创50'], ['growth', '创业板']];
const button = 'rounded-md px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-cyan hover:bg-hover disabled:opacity-50';
export default function IndexBoardPage() {
  const [key, setKey] = useState<IndexKey>('amv');
  const [period, setPeriod] = useState<Period>('daily');
  const [windows, setWindows] = useState<Record<IndexKey, WindowRange>>({ amv: '1y', sh: '1y', sz: '1y', star50: '1y', growth: '1y' });
  const window = windows[key];
  const setWindow = (value: WindowRange) => setWindows(current => ({ ...current, [key]: value }));
  const [maByKey, setMaByKey] = useState<Record<IndexKey, readonly number[]>>({
    amv: [10], sh: [], sz: [], star50: [], growth: [],
  });
  const ma = maByKey[key];
  const [trendByKey, setTrendByKey] = useState<Record<IndexKey, boolean>>({
    amv: false, sh: true, sz: true, star50: true, growth: true,
  });
  const trend = trendByKey[key];
  const [regimes, setRegimes] = useState(true);
  const [showTurns, setShowTurns] = useState(true);
  const [brickVersion, setBrickVersion] = useState<'original' | 'optimized'>('original');
  const [subs, setSubs] = useState<SubIndicator[]>(['volume', 'macd', 'kdj', 'brick']);
  const [result, setResult] = useState<IndexHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [focusSignal, setFocusSignal] = useState<{date: string; label: string} | null>(null);
  // 手机端默认折叠指标工具行（宽度 <1024px），桌面端默认展开
  const [showTools, setShowTools] = useState(() => globalThis.matchMedia?.('(min-width: 1024px)').matches ?? true);
  const chartPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setResult(null); setSyncing(false);
    indexBoardApi.history(key, period, window, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setError('本地行情读取失败，请重试。'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [key, period, window, revision]);
  const refreshController = useRef<AbortController | null>(null);
  useEffect(() => () => refreshController.current?.abort(), [key, period, window]);
  async function refresh() {
    const controller = new AbortController();
    refreshController.current = controller;
    setSyncing(true); setError('');
    try {
      await indexBoardApi.refresh(key, window, controller.signal);
      if (!controller.signal.aborted) setRevision(v => v + 1);
    } catch {
      if (!controller.signal.aborted) setError('更新未完成，保留本地行情。数据源可能暂时不可用，请稍后重试。');
    } finally { if (!controller.signal.aborted) setSyncing(false); }
  }
  const data = result?.key === key ? result : null;
  const change = data?.change_pct;
  const isAmv = key === 'amv';
  const latestIndicator = data?.indicators?.at(-1);
  const currentRegime = data?.regime;
  const turnMarkers = useMemo(() => {
    if (!showTurns || !isAmv || !data?.trade_signals) return [];
    const markers: ChartSignal[] = [];
    let index = 0;
    for (const turn of data.trade_signals) {
      while (index < data.data.length && (data.data[index].period_end ?? data.data[index].date) < turn.date) index++;
      const bar = data.data[index];
      if (!bar || turn.date < bar.date) continue;
      const entry = turn.kind === 1;
      const label = entry ? 'B' : 'S';
      markers.push({ date: bar.date, label, detail: `${turn.date} ${label} · ${turn.reasons.map(reason => tradeReasons[reason]).join('、')}`,
        placement: entry ? 'below' : 'above', color: entry ? '#ef4444' : '#16a085' });
    }
    return markers;
  }, [data, isAmv, showTurns]);
  return <div className="w-full space-y-3 px-2 pb-3 pt-1">
    <h1 className="sr-only">指数看板</h1>
    {error && <div role="alert" className="flex items-center justify-between rounded-xl border border-danger/30 bg-danger/5 p-3 text-sm text-danger">{error}<button className={button} onClick={() => setRevision(v => v + 1)}>重试读取</button></div>}
    <section ref={chartPanel} className="overflow-hidden rounded-2xl border border-border bg-card text-foreground">
      <div className="flex overflow-x-auto border-b border-border px-1 sm:px-3" role="group" aria-label="指数切换">
        {indices.map(([id, name]) => (
          <button
            key={id}
            type="button"
            className={`min-h-10 flex-1 shrink-0 whitespace-nowrap border-b-2 px-2 text-sm transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan sm:flex-none sm:px-4 ${key === id ? 'selection-control font-semibold' : 'border-transparent text-secondary-text'}`}
            aria-pressed={key === id}
            onClick={() => { setKey(id); setFocusSignal(null); }}
          >{name}</button>
        ))}
      </div>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-3 py-2 sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-sm text-secondary-text">{data?.name ?? indices.find(i => i[0] === key)?.[1]} <span className="ml-2 text-xs">{data?.code}</span></h2>
            {isAmv && (currentRegime ? <>
              <span className={`inline-flex items-center gap-2 rounded-lg border px-2 py-1 text-xs leading-tight ${currentRegime.kind === 1
                ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'}`}>
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                <strong className="text-sm font-bold">{currentRegime.kind === 1 ? '多头区间' : '空头区间'}</strong>
                <span className="border-l border-current/25 pl-2 tabular-nums">{currentRegime.days} 个数据日</span>
              </span>
              {currentRegime.as_of !== data?.coverage_end && <span className="text-xs text-secondary-text">日线状态截至 {currentRegime.as_of}</span>}
            </> : <span className="text-xs text-secondary-text">多空状态待导入</span>)}
          </div>
          <div className="mt-1 flex items-baseline gap-3 tabular-nums"><strong className="text-3xl font-semibold">{data?.latest?.close.toLocaleString('zh-CN', { maximumFractionDigits: 2, minimumFractionDigits: 2 }) ?? '—'}</strong><span className="text-xs text-secondary-text">{data?.unit ?? (key === 'amv' ? '亿元' : '点')}</span><span style={{ color: change == null ? undefined : change >= 0 ? '#ef4444' : '#16a085' }}>{change == null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}</span></div>
        </div>
        <div className="relative min-w-0 space-y-1 text-xs text-secondary-text sm:text-right">
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 sm:justify-end">
            <span>行情日期 {data?.coverage_end ?? '尚未下载'}{data?.is_partial ? ' · 未收盘' : ''}{data?.is_stale ? ' · 数据滞后' : ''}</span>
          </p>
          <p>{data?.source ?? '等待数据'}{data?.updated_at ? ` · 更新 ${data.updated_at.replace('T', ' ').slice(0, 19)}` : ''}</p>
          <p>{data?.coverage_start ? `本地覆盖 ${data.coverage_start} — ${data.coverage_end}` : ''}{data?.data.length ? ` / ${data.data.length} 根` : ''}</p>
          {isAmv && <>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 sm:justify-end">
              {latestIndicator?.yellow != null && <span>{latestIndicator.white > latestIndicator.yellow ? '白线在黄线上' : latestIndicator.white < latestIndicator.yellow ? '白线在黄线下' : '白黄线相等'} <span className="text-xs text-secondary-text">（{period === 'daily' ? '日' : period === 'weekly' ? '周' : '月'}线）</span></span>}
              <details>
                <summary className="cursor-pointer rounded-md border border-border px-2 py-1 font-medium text-foreground hover:bg-muted">规则</summary>
                <div className="absolute right-0 top-full z-20 mt-1 w-64 max-w-[calc(100vw-3rem)] rounded-lg border border-border bg-card p-3 text-left leading-relaxed shadow-soft-card max-sm:left-0 max-sm:right-auto">
                  {currentRegime && <p className="mb-1">自 {currentRegime.start} · 日线状态截至 {currentRegime.as_of}</p>}
                  <p>{currentRegime ? `多头：单日 ≥ ${(currentRegime.thresholds.long_daily * 100).toFixed(1)}% 或连续两日涨跌幅相加 ≥ ${(currentRegime.thresholds.long_2d * 100).toFixed(1)}%；空头：单日 ≤ ${(currentRegime.thresholds.short_daily * 100).toFixed(1)}%；未触发时延续状态。` : '导入带区间和阈值的 dashboard 文件后显示历史多空背景。'}{period !== 'daily' && '背景取周期末日线状态，周期内可能发生切换。'}</p>
                </div>
              </details>
              <ImportLatest current={data?.coverage_end} disabled={loading || !!error} onImported={() => setRevision(value => value + 1)} />
            </div>
          </>}
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-3 py-1">
        <div className="flex gap-1" role="group" aria-label="K线周期">{([['daily', '日K'], ['weekly', '周K'], ['monthly', '月K']] as const).map(([id, name]) => <button className={`${button} ${period === id ? 'selection-control font-medium' : 'text-secondary-text'}`} aria-pressed={period === id} key={id} onClick={() => setPeriod(id)}>{name}</button>)}</div>
        <div className="flex gap-1" role="group" aria-label="历史范围">{([['1y', '近1年'], ['5y', '近5年'], ['all', '全部']] as const).map(([id, name]) => <button className={`${button} ${window === id ? 'selection-control font-medium' : 'text-secondary-text'}`} aria-pressed={window === id} key={id} onClick={() => setWindow(id)}>{name}</button>)}</div>
        <div className="ml-auto flex items-center gap-1">
          {key !== 'amv' && <button className={`${button} flex items-center gap-2`} aria-label="更新行情" disabled={syncing || loading} onClick={() => void refresh()}><RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />{syncing ? <span>正在下载…</span> : <span className="max-sm:hidden">更新行情</span>}</button>}
          <button className={button} aria-label="全屏图表" onClick={() => { void chartPanel.current?.requestFullscreen().catch(() => setError('浏览器暂不支持全屏，请放大窗口查看。')); }}><Maximize2 size={16} /></button>
          <button className={`${button} ${showTools ? 'selection-control font-medium' : 'text-secondary-text'}`} aria-expanded={showTools} onClick={() => setShowTools(v => !v)}>指标{showTools ? ' ▲' : ' ▼'}</button>
        </div>
      </div>
      {showTools && <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <div className="flex gap-1" role="group" aria-label="均线指标">
          {(isAmv ? amvMaPeriods : indexMaPeriods).map(n => <button key={n} className={`${button} ${ma.includes(n) ? 'selection-control' : 'text-secondary-text'}`}
            aria-pressed={ma.includes(n)} onClick={() => setMaByKey(current => ({ ...current, [key]: ma.includes(n) ? ma.filter(value => value !== n) : [...ma, n] }))}>MA{n}</button>)}
        </div>
        <div className="flex gap-1" role="group" aria-label="副图指标">{([['volume', 'VOL'], ['macd', 'MACD'], ['kdj', 'KDJ'], ...(isAmv ? [['brick', '砖形图'] as const] : [])] as const).map(([id, label]) => <button key={id} className={`${button} ${subs.includes(id) ? 'selection-control' : 'text-secondary-text'}`} aria-pressed={subs.includes(id)} onClick={() => setSubs(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])}>{label}</button>)}</div>
        <button className={`${button} ${trend ? 'selection-control' : ''}`} aria-pressed={trend} onClick={() => setTrendByKey(current => ({ ...current, [key]: !current[key] }))}>白黄线</button>
        {isAmv && <><button className={`${button} ${regimes ? 'selection-control' : ''}`} aria-pressed={regimes} onClick={() => setRegimes(v => !v)}>多空背景</button><button className={`${button} ${showTurns ? 'selection-control' : ''}`}
          aria-pressed={showTurns} onClick={() => setShowTurns(v => !v)}>B / S（MA10）</button>
          {subs.includes('brick') && <select aria-label="砖形图版本" className="rounded-lg border border-border bg-card px-2 py-2 text-sm" value={brickVersion} onChange={event => setBrickVersion(event.target.value as typeof brickVersion)}><option value="original">原版砖形</option><option value="optimized">优化版砖形</option></select>}
        </>}
        {focusSignal && <button className={button} onClick={() => setFocusSignal(null)}>清除定位</button>}
      </div>}
      {loading ? <div role="status" className="flex h-[55vh] items-center justify-center text-secondary-text">正在读取本地行情…</div> : data?.data.length ? <IndexChart fitDesktopViewport bars={data.data} ma={ma} subs={subs.filter(sub => isAmv || sub !== 'brick')} unit={data.unit} indicators={data.indicators ?? []} trend={trend} signals={turnMarkers} regimes={isAmv && regimes} brickVersion={brickVersion} focusSignal={focusSignal} rightOffset={15} changeLabel={isAmv ? (period === 'daily' ? '当日涨跌幅' : period === 'weekly' ? '本周涨跌幅' : '本月涨跌幅') : undefined} /> : <div className="flex h-[55vh] flex-col items-center justify-center gap-4 px-4 text-center"><p className="text-secondary-text">{key === 'amv' ? '所选范围暂无活跃市值数据，请检查导入文件或切换范围。' : '所选范围暂无本地行情，下载后即可离线查看。'}</p>{key !== 'amv' && <button className="btn-primary" disabled={syncing} onClick={() => void refresh()}>{syncing ? '正在下载历史，请稍候…' : '下载历史行情'}</button>}</div>}
      <p className="px-4 pb-3 text-xs text-secondary-text">图表支持拖动、缩放和十字线。周／月K的最后一根可能尚未完成；指标按所选周期计算。图表由 <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="underline">TradingView Lightweight Charts™</a> 提供。Copyright © 2026 TradingView, Inc. Apache-2.0.</p>
    </section>
    {isAmv && <MarketSeriesRecords period={period} revision={revision} onFocus={signal => {
      setWindow('all'); setFocusSignal({ date: signal.date, label: signal.label });
      chartPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }} />}
  </div>;
}
