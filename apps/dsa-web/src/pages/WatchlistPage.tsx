import StockActions from '../components/stock-diagnosis/StockActions';
import StockQuoteSummary from '../components/stock-diagnosis/StockQuoteSummary';
import { Bell, ChevronDown, ChevronLeft, ChevronRight, ListFilter } from 'lucide-react';
import { Drawer } from '../components/common/Drawer';
import { formatClosePrice } from '../utils/formatClosePrice';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { normalizeStockCode } from '../utils/stockCode';
import { useStockIndex } from '../hooks/useStockIndex';
import { Link, useSearchParams } from 'react-router-dom';
import StrategyPanel from '../components/stock-diagnosis/StrategyPanel';
import type { DiagnosisRule } from '../components/stock-diagnosis/StrategyPanel';
import api from '../api';
import { systemConfigApi } from '../api/systemConfig';
import type { IndexBar, Period, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import { indexBoardApi } from '../api/indexBoard';
import { alignAmvBars, mergeAmvRegime } from '../utils/amvOverlay';
import IndexChart from '../components/index-board/IndexChart';
import type { ChartSignal } from '../components/index-board/IndexChart';
import { StockAutocomplete } from '../components/StockAutocomplete';

type Observation = {
  code: string; name?: string | null; group: string; note: string;
  added_date?: string | null;
  reference_price: number | null; reference_date: string | null;
  days: number | null; date: string | null; close: number | null;
  change: number | null; performance: number | null; stale: boolean;
  target: number | null; stop: number | null; alerts: string[];
};
type SignalGroup = 'S1' | 'B1' | 'B2' | 'B3';
type SignalHistory = {
  groups: { id: SignalGroup; pending: string[] }[];
  markers: { date: string; group: SignalGroup; rules: string[]; volume?: number; prior_max_volume?: number; lookback?: number }[];
};
type Detail = Observation & {
  bars: IndexBar[]; indicators: SeriesIndicator[]; rules?: DiagnosisRule[];
  turnover_rate?: number | null; total_mv?: number | null; circ_mv?: number | null;
  amount?: number | null; signals?: SignalHistory | null;
};
function readDiagnosis(code: string, period: Period, asOf: string, signal: AbortSignal) {
  return api.get<Detail>(`/api/v1/stocks/diagnosis/${encodeURIComponent(code)}`, {
    params: { period, as_of: asOf || undefined }, signal,
  }).then(({ data }) => data);
}

const signalGroups: SignalGroup[] = ['S1', 'B1', 'B2', 'B3'];
const endpoint = '/api/v1/stocks/watchlist/observations';
const subIndicators: [SubIndicator, string][] = [
  ['volume', 'VOL'], ['macd', 'MACD'], ['kdj', 'KDJ'], ['brick', '砖形图'],
];
const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 });
const maOptions = [10, 20, 60];
const emptyIndicators: SeriesIndicator[] = [];
const indicatorButton = (active: boolean) =>
  `rounded-md border px-2 py-1 text-xs ${active ? 'selection-control' : 'border-transparent text-secondary-text hover:bg-hover'}`;
const pct = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
const changeColor = (value: number | null | undefined) => value == null || value === 0
  ? 'var(--text-secondary-text)'
  : value > 0 ? 'var(--home-price-up)' : 'var(--home-price-down)';
const diagnosisSignalLabels: Record<string, string> = {
  'MACD底部共振': 'MACD底', '形态红砖': '红砖', '底部暴力K': '暴力K', '周线B1': '周B1',
  '规则Tepu': 'Tepu', '单针': '单针',
};

export default function WatchlistPage({ diagnosis = false }: { diagnosis?: boolean }) {
  const [params, setParams] = useSearchParams();
  const requestedCode = params.get('code')?.trim() ?? '';
  const asOf = diagnosis ? params.get('as_of') ?? '' : '';
  const [loadedRevision, setLoadedRevision] = useState(-1);
  const [rows, setRows] = useState<Observation[]>([]);
  const [watchlistCode, setWatchlistCode] = useState('');
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const code = rows.find(row => normalizeStockCode(row.code) === normalizeStockCode(requestedCode))?.code
    || requestedCode || watchlistCode || rows[0]?.code || '';
  const setCode = (value: string) => {
    setWatchlistCode(value);
    setMobileListOpen(false);
    setParams(asOf ? { code: value, as_of: asOf } : { code: value }, { replace: true });
  };
  const [detail, setDetail] = useState<{ code: string; period: Period; asOf: string; revision: number; data: Detail | null } | null>(null);
  const prefetched = useRef<{ code: string; controller: AbortController; request: Promise<Detail> } | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [sort, setSort] = useState('default');
  const [selected, setSelected] = useState<string[]>([]);
  const [period, setPeriod] = useState<Period>('daily');
  const [white, setWhite] = useState(true);
  const [yellow, setYellow] = useState(true);
  const [enabledSignals, setEnabledSignals] = useState<SignalGroup[]>(signalGroups);
  const [showExtrema, setShowExtrema] = useState(true);
  const [showGaps, setShowGaps] = useState(false);
  const [showCrossovers, setShowCrossovers] = useState(false);
  const [showRegimeBg, setShowRegimeBg] = useState(false);
  const [showAmv, setShowAmv] = useState(false);
  const [amv, setAmv] = useState<{ period: Period; bars: IndexBar[] } | null>(null);
  const [ma, setMa] = useState<number[]>([]);
  const [subcharts, setSubcharts] = useState<SubIndicator[]>(['volume', 'macd', 'kdj', 'brick']);
  const [brickVersion, setBrickVersion] = useState<'original' | 'optimized'>('original');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [rightPanel, setRightPanel] = useState<'diagnosis' | 'observation'>('diagnosis');

  useEffect(() => {
    const controller = new AbortController();
    api.get<Observation[]>(endpoint, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setRows(data);
      setLoadedRevision(revision);
      setGroup(current => current && data.some(row => row.group === current) ? current : '');
      setWatchlistCode(current => data.some(row => row.code === current) ? current : data[0]?.code ?? '');
      setSelected(current => current.filter(value => data.some(row => row.code === value)));
    }).catch(() => { if (!controller.signal.aborted) setMessage('读取自选失败，请刷新重试。'); });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => () => {
    prefetched.current?.controller.abort();
    prefetched.current = null;
  }, [period, revision, asOf]);

  useEffect(() => {
    if (!code) return;
    const preload = prefetched.current;
    prefetched.current = null;
    const reuse = preload?.code === code ? preload : null;
    if (preload && !reuse) preload.controller.abort();
    const controller = reuse?.controller ?? new AbortController();
    setDetail(null);
    const load = () => readDiagnosis(code, period, asOf, controller.signal);
    const request = reuse ? reuse.request.catch(error => {
      if (controller.signal.aborted) throw error;
      return load();
    }) : load();
    void request.then(data => {
      if (!controller.signal.aborted) setDetail({ code, period, asOf, revision, data });
    }).catch(() => {
      if (!controller.signal.aborted) setDetail({ code, period, asOf, revision, data: null });
    });
    return () => controller.abort();
  }, [code, period, revision, asOf]);

  useEffect(() => {
    if (!showRegimeBg && !showAmv) return;
    if (amv?.period === period) return;
    const controller = new AbortController();
    indexBoardApi.history('amv', period, '2y', controller.signal)
      .then(data => { if (!controller.signal.aborted) setAmv({ period, bars: data.data }); })
      .catch(() => { if (!controller.signal.aborted) setMessage('活跃市值数据读取失败，叠加功能暂不可用。'); });
    return () => controller.abort();
  }, [showRegimeBg, showAmv, period, amv]);

  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true); setMessage('');
    try {
      await action();
      setMessage(success);
      setRevision(value => value + 1);
    } catch {
      setMessage('操作未完成，请检查输入或稍后重试。已保存的数据仍可查看。');
      setRevision(value => value + 1);
    } finally { setBusy(false); }
  }

  const { index: stockIndex } = useStockIndex();
  const names = useMemo(() => {
    const result = new Map(stockIndex.filter(item => item.assetType !== 'index')
      .map(item => [normalizeStockCode(item.canonicalCode), item.nameZh]));
    for (const row of rows) {
      if (row.name?.trim()) result.set(normalizeStockCode(row.code), row.name.trim());
    }
    return result;
  }, [stockIndex, rows]);
  const nameOf = (symbol: string) => names.get(normalizeStockCode(symbol)) || symbol;
  const groups = [...new Set(rows.map(row => row.group).filter(Boolean))];
  const visible = rows.filter(row => (!group || row.group === group) && `${row.code} ${nameOf(row.code)}`.toLowerCase().includes(query.toLowerCase()));
  if (sort !== 'default') visible.sort((a, b) => (b[sort as 'change' | 'performance'] ?? -Infinity) - (a[sort as 'change' | 'performance'] ?? -Infinity));
  const index = visible.findIndex(row => row.code === code);
  const saved = rows.some(row => row.code === code);
  function toggleWatchlist() {
    setCode(code);
    void act(async () => {
      if (saved) {
        await api.post(`${endpoint}/remove`, { codes: [code] });
      } else {
        await systemConfigApi.addToWatchlist(code);
        await refreshOne(code);
      }
    }, saved ? '已移出自选。' : '已加入自选。');
  }
  const currentDetail = detail?.code === code && detail.period === period
    && detail.asOf === asOf && detail.revision === revision ? detail : null;
  const current = currentDetail?.data;
  const detailError = currentDetail?.data === null ? '读取观察详情失败，请稍后重试。' : '';
  const nextCode = index >= 0 ? visible[index + 1]?.code : undefined;
  const chartReady = Boolean(current?.bars.length);
  useEffect(() => {
    if (!chartReady || !nextCode || busy) return;
    const timer = window.setTimeout(() => {
      if (prefetched.current?.code === nextCode) return;
      prefetched.current?.controller.abort();
      const controller = new AbortController();
      const request = readDiagnosis(nextCode, period, asOf, controller.signal);
      const preload = { code: nextCode, controller, request };
      prefetched.current = preload;
      void request.catch(() => {
        if (prefetched.current === preload) prefetched.current = null;
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [chartReady, nextCode, period, asOf, revision, busy]);
  const signalHistory = period === 'daily' ? current?.signals : null;
  const amvBars = amv?.period === period && amv.bars.length ? amv.bars : null;
  const displayBars = useMemo(
    () => (current?.bars?.length ? (showRegimeBg && amvBars ? mergeAmvRegime(current.bars, amvBars) : current.bars) : []),
    [current, showRegimeBg, amvBars],
  );
  // Only the line is clipped; the full AMV series still drives the regime background.
  const amvLineBars = useMemo(
    () => (current?.bars?.length && amvBars ? alignAmvBars(current.bars, amvBars) : null),
    [current, amvBars],
  );
  const chartSignals = useMemo<ChartSignal[]>(() =>
    (signalHistory?.markers ?? []).filter(marker => enabledSignals.includes(marker.group)).map(marker => ({
      date: marker.date,
      label: marker.rules.length === 1 && marker.rules[0] === '规则B1宽松版' ? 'B1宽松' : marker.group,
      detail: marker.group === 'S1'
        ? `S1 · 当日量 ${compactNumber.format(marker.volume ?? 0)} · 前 ${marker.lookback} 根最大量 ${compactNumber.format(marker.prior_max_volume ?? 0)}`
        : marker.rules.join('、'),
      placement: marker.group === 'S1' ? 'above' : 'below',
    })), [enabledSignals, signalHistory]);
  const currentRuleSignals = useMemo<ChartSignal[]>(() => {
    if (period !== 'daily' || !current?.date) return [];
    return (current.rules ?? [])
      .filter(rule => rule.status === 'matched' && diagnosisSignalLabels[rule.name])
      .map(rule => ({
        date: current.date!,
        label: diagnosisSignalLabels[rule.name],
        detail: `${rule.name} · ${rule.factors.filter(factor => factor.status === 'passed').length} 项条件通过`,
        placement: 'below' as const,
      }));
  }, [current, period]);
  const allChartSignals = useMemo<ChartSignal[]>(() => {
    const signals = [...chartSignals, ...currentRuleSignals];
    const added = current?.added_date;
    if (!added || !displayBars.length || added < displayBars[0].date) return signals;
    const bar = displayBars.find(item => (item.period_end ?? item.date) >= added);
    if (!bar) return signals;
    const reference = current.reference_price;
    signals.push({
      date: bar.date,
      label: '自',
      detail: `${added} 加入自选${reference == null ? '' : ` · 参考价 ${formatClosePrice(reference)}`}`,
      color: '#38bdf8',
      shape: 'circle',
      placement: 'below',
    });
    return signals;
  }, [chartSignals, currentRuleSignals, current, displayBars]);
  const pendingSignals = signalHistory?.groups.filter(group => enabledSignals.includes(group.id))
    .flatMap(group => group.pending) ?? [];
  const latestBar = current?.bars.at(-1);
  const latestVolume = period === 'daily' && latestBar?.date === current?.date ? latestBar?.volume : null;
  const firstSelected = visible.find(row => selected.includes(row.code))?.code ?? selected[0];
  const fresh = rows.filter(row => !row.stale && row.change != null);
  const returns = rows.filter(row => !row.stale && row.performance != null);
  const dailyMean = fresh.length ? fresh.reduce((sum, row) => sum + row.change!, 0) / fresh.length : null;
  const sinceMean = returns.length ? returns.reduce((sum, row) => sum + row.performance!, 0) / returns.length : null;
  const meanLabel = `今日平均涨跌幅（${fresh.length}只） / 加入后平均收益率（${returns.length}只）`;
  const alertCount = rows.filter(row => row.alerts.length).length;
  const refreshOne = (symbol: string) => api.post(`${endpoint}/${encodeURIComponent(symbol)}/refresh`, null, { timeout: 240000 });

  const summary = current ?? rows.find(row => row.code === code);
  const desktopList = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = desktopList.current;
    if (!list) return;
    const reveal = () => {
      const bounds = list.getBoundingClientRect();
      if (!bounds.width) return;
      list.style.maxHeight = `${Math.max(96, window.innerHeight - bounds.top - 24)}px`;
      const item = list.children[index]?.getBoundingClientRect();
      if (!item) return;
      const bottom = bounds.top + list.clientHeight;
      if (item.bottom > bottom) list.scrollTop += Math.ceil(item.bottom - bottom);
      else if (item.top < bounds.top) list.scrollTop -= Math.ceil(bounds.top - item.top);
    };
    reveal();
    window.addEventListener('resize', reveal);
    return () => window.removeEventListener('resize', reveal);
  }, [code, index, message, firstSelected, asOf, rows, group, query, sort]);

  const watchlistContent = (desktop: boolean) => <>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h2 className="whitespace-nowrap font-semibold">自选池 · {rows.length}</h2>
          <div role="group" aria-label="最新有效行情" className="flex w-full items-center justify-between gap-0.5 whitespace-nowrap text-xs tabular-nums">
            <span title="上涨家数" className="font-medium text-price-up">↑{fresh.filter(row => row.change! > 0).length}</span>
            <span title="下跌家数" className="font-medium text-price-down">↓{fresh.filter(row => row.change! < 0).length}</span>
            <span title={meanLabel} className="text-secondary-text">
              <span className="sr-only">今日平均涨跌幅</span>
              <span style={{ color: changeColor(dailyMean) }}>{pct(dailyMean)}</span>/
              <span className="sr-only">加入后平均收益率</span>
              <span style={{ color: changeColor(sinceMean) }}>{pct(sinceMean)}</span>
            </span>
            <span title={`提醒 ${alertCount} 只`} className={`inline-flex items-center gap-0.5 ${alertCount ? 'text-danger' : 'text-muted-text'}`}>
              <Bell size={12} aria-hidden="true" /><span className="sr-only">提醒 </span>{alertCount}
            </span>
          </div>
        </div>
        <StockAutocomplete value={query} onChange={setQuery} disabled={busy} onSubmit={symbol => void act(async () => {
          await systemConfigApi.addToWatchlist(symbol);
          setQuery(''); setCode(symbol);
          await refreshOne(symbol);
        }, '标的已加入观察池。')} placeholder="搜索代码或名称并加入" />
    <div className="grid grid-cols-2 gap-2">
          <select aria-label="分组筛选" className="min-w-0 w-full rounded border border-border bg-card p-1" value={group} onChange={e => {
            const value = e.target.value;
            setGroup(value);
            const next = rows.filter(row => (!value || row.group === value)
              && `${row.code} ${nameOf(row.code)}`.toLowerCase().includes(query.toLowerCase()));
            if (sort !== 'default') next.sort((a, b) => (b[sort as 'change' | 'performance'] ?? -Infinity) - (a[sort as 'change' | 'performance'] ?? -Infinity));
            if (!next.some(row => row.code === code) && next[0]) setCode(next[0].code);
          }}><option value="">全部分组</option>{groups.map(value => <option key={value}>{value}</option>)}</select>
          <select aria-label="排序" className="min-w-0 w-full rounded border border-border bg-card p-1" value={sort} onChange={e => setSort(e.target.value)}><option value="default">默认排序</option><option value="change">最新涨跌</option><option value="performance">加入后表现</option></select>
        </div>
        <div className="grid grid-cols-2 items-center gap-1.5">
        <button className="btn-secondary min-w-0 whitespace-nowrap rounded-lg! px-1.5! py-1.5! text-xs" disabled={busy || !selected.length} onClick={() => void act(() => api.post(`${endpoint}/remove`, { codes: selected }), '已移出选中标的。')}>批量移出 {selected.length || ''}</button>
      <button className="btn-secondary min-w-0 whitespace-nowrap rounded-lg! px-1.5! py-1.5! text-xs" disabled={busy || !rows.length} onClick={() => void act(async () => {
        let failed = 0;
        for (const row of rows) {
          try { await refreshOne(row.code); } catch { failed++; }
        }
        if (failed) throw new Error('部分行情更新失败');
      }, '行情已更新，触达提醒已检查。')}>{busy ? '处理中…' : '更新观察池'}</button>
        </div>
        {firstSelected && <button type="button" className="text-sm text-cyan underline" onClick={() => setCode(firstSelected)}>查看选中股</button>}
        <ul ref={desktop ? desktopList : undefined} className="max-h-[calc(100dvh-20rem)] lg:max-h-[calc(100dvh-18rem)] space-y-1 overflow-auto">{visible.map(row => <li key={row.code} className={`flex items-start gap-2 rounded-md border px-2 py-1.5 ${code === row.code ? 'selection-surface' : 'border-transparent'}`}>
          <input type="checkbox" aria-label={`选中 ${row.code}`} className="mt-1" checked={selected.includes(row.code)} onChange={e => setSelected(e.target.checked ? [...selected, row.code] : selected.filter(value => value !== row.code))} />
          <button className="min-w-0 flex-1 text-left" disabled={busy} onClick={() => setCode(row.code)} aria-pressed={code === row.code}>
            <span className="font-semibold">{nameOf(row.code)}</span> <span className="text-xs">{row.code}</span> {row.alerts.length > 0 && <span className="text-xs text-danger">触达</span>}
            <span className="block text-xs text-secondary-text">{row.group || '默认'} · {row.date ?? '暂无行情'}{row.stale ? ' · 待更新' : ''}</span>
            <span className="block text-xs tabular-nums">
              <span style={{ color: changeColor(row.change) }}>{pct(row.change)}</span>
              <span className="text-secondary-text"> · {row.days != null ? `加${row.days}天` : '加入后'} </span>
              <span style={{ color: changeColor(row.performance) }}>{pct(row.performance)}</span>
            </span>
          </button>
        </li>)}</ul>
        {!visible.length && <p className="text-sm text-secondary-text">暂无匹配自选。</p>}
  </>;

  return <main className="w-full space-y-2 px-2 pt-1 pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-3">
    <h1 className="sr-only">自选观察池</h1>
    {asOf && <Link to="/screening" className="btn-secondary">返回战法选股</Link>}
    {message && <p role="status" className="text-sm text-secondary-text">{message}</p>}
        {!fullscreen && <div className="sticky top-16 z-30 rounded-xl border border-border bg-card shadow-sm lg:hidden">
      <button type="button" aria-label="展开自选列表" aria-expanded={mobileListOpen}
        className="flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left"
        onClick={() => setMobileListOpen(true)}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><strong className="truncate">{code ? nameOf(code) : '选择自选证券'}</strong>
            <span className="shrink-0 text-xs text-secondary-text">{code}</span></div>
          <div className="mt-1 flex items-center gap-2 text-xs">
            <span className="max-w-36 truncate text-secondary-text">{group || '全部分组'} · {index >= 0 ? index + 1 : 0}/{visible.length}</span>
            <span className="font-semibold tabular-nums">{formatClosePrice(summary?.close)}</span>
            <span className="tabular-nums" style={{ color: changeColor(summary?.change) }}>{pct(summary?.change)}</span>
          </div>
        </div>
        <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-secondary-text" />
      </button>
    </div>}
    <Drawer isOpen={mobileListOpen} onClose={() => setMobileListOpen(false)} title="选择自选证券" width="max-w-md" zIndex={80}>
      <div className="space-y-3">{watchlistContent(false)}</div>
    </Drawer>
    <div className="grid min-w-0 gap-2 xl:grid-cols-[232px_minmax(0,1fr)_minmax(280px,22%)]">
      <aside className="hidden min-w-0 space-y-3 rounded-xl border border-border bg-card p-3 lg:block">
        {watchlistContent(true)}
      </aside>
      <section className={`${fullscreen ? 'fixed inset-0 z-50 overflow-auto' : 'min-w-0'} rounded-xl border border-border bg-card`}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-3 py-1 text-sm">
          <div className={`flex flex-wrap ${fullscreen ? '' : 'xl:hidden'} items-baseline gap-x-2 gap-y-1 tabular-nums`}>
            <strong>{code ? nameOf(code) : '个股走势'}</strong>
            {code && <span className="text-xs text-secondary-text">{code}</span>}
            {current?.close != null && <>
              <span className="font-semibold">{formatClosePrice(current.close)}</span>
              <span style={{ color: changeColor(current.change) }}>{pct(current.change)}</span>
              <span className="text-xs text-secondary-text">{current.date}{current.stale ? ' · 行情过期' : ''}</span>
            </>}
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 text-xs">
            <span className={fullscreen ? 'contents' : 'contents xl:hidden'}>
            <button className="hidden disabled:opacity-40 lg:inline-block" disabled={busy || index < 1} onClick={() => setCode(visible[index - 1].code)}>上一只</button>
            {index >= 0 && <span className="hidden tabular-nums text-secondary-text lg:inline">{index + 1}/{visible.length}</span>}
            <button className="hidden disabled:opacity-40 lg:inline-block" disabled={busy || index < 0 || index >= visible.length - 1} onClick={() => setCode(visible[index + 1].code)}>下一只</button>
            </span>
            {!fullscreen && current?.date && <span className="hidden text-secondary-text xl:inline">{current.date}{current.stale ? ' · 行情过期' : ''}</span>}
            {latestVolume != null && <span className="hidden text-secondary-text xl:inline">量 {compactNumber.format(latestVolume)}</span>}
            <div role="group" aria-label="K 线周期" className="inline-flex items-center gap-0.5 rounded-md border border-border p-0.5">
              {([['daily', '日K'], ['weekly', '周K'], ['monthly', '月K']] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}
                  className={`whitespace-nowrap rounded px-2 py-1 focus-visible:outline focus-visible:outline-cyan ${period === value ? 'selection-control font-semibold' : 'text-secondary-text hover:bg-hover'}`}>
                  {label}
                </button>
              )}
            </div>
            <button type="button" className={indicatorButton(indicatorsOpen)} aria-expanded={indicatorsOpen}
              aria-controls="watchlist-chart-indicators" onClick={() => setIndicatorsOpen(value => !value)}>指标</button>
            <button className={indicatorButton(fullscreen)} onClick={() => setFullscreen(value => !value)}>{fullscreen ? '退出全屏' : '全屏'}</button>
          </div>
        </div>
        <div id="watchlist-chart-indicators" hidden={!indicatorsOpen} className="border-b border-border px-3 py-2 text-xs">
          <div className="grid gap-2">
            <div role="group" aria-label="主图指标" className="flex flex-wrap items-center gap-1">
              <span className="w-16 text-secondary-text">主图</span>
              <button aria-pressed={white} className={indicatorButton(white)} onClick={() => setWhite(value => !value)}>白线</button>
              <button aria-pressed={yellow} className={indicatorButton(yellow)} onClick={() => setYellow(value => !value)}>黄线</button>
              {maOptions.map(days => <button key={days} aria-pressed={ma.includes(days)} className={indicatorButton(ma.includes(days))}
                onClick={() => setMa(values => values.includes(days) ? values.filter(value => value !== days) : [...values, days])}>MA{days}</button>)}
              <button aria-pressed={showRegimeBg} className={indicatorButton(showRegimeBg)}
                aria-label="多空背景：按活跃市值判定的多空区间给个股 K 线着色"
                onClick={() => setShowRegimeBg(value => !value)}>多空背景</button>
              <button aria-pressed={showAmv} className={indicatorButton(showAmv)}
                aria-label="活跃市值：左轴叠加活跃市值曲线，开启时自动显示多空背景"
                onClick={() => {
                  const next = !showAmv;
                  setShowAmv(next);
                  if (next) setShowRegimeBg(true);
                }}>活跃市值</button>
            </div>
            <div role="group" aria-label="图表标记" className="flex flex-wrap items-center gap-1">
              <span className="w-16 text-secondary-text">图表标记</span>
              <button aria-pressed={showExtrema} className={indicatorButton(showExtrema)}
                onClick={() => setShowExtrema(value => !value)}>高低点</button>
              <button aria-pressed={showGaps} className={indicatorButton(showGaps)}
                onClick={() => setShowGaps(value => !value)}>缺口</button>
              <button aria-pressed={showCrossovers} className={indicatorButton(showCrossovers)}
                aria-label="黄白线金叉死叉：白线上穿黄线为金叉，下穿为死叉" onClick={() => setShowCrossovers(value => !value)}>黄白线金叉／死叉</button>
              {signalGroups.map(group => <button key={group}
                aria-pressed={enabledSignals.includes(group)} disabled={period !== 'daily'}
                className={`${indicatorButton(enabledSignals.includes(group))} disabled:opacity-40`}
                aria-label={group === 'S1' ? 'S1：阴线成交量超过此前最多 30 根日 K 的最大量' : group === 'B1' ? 'B1：标准 B1 和宽松 B1 的日线命中' : `${group} 的日线命中`}
                onClick={() => setEnabledSignals(values => values.includes(group) ? values.filter(value => value !== group) : [...values, group])}>
                {group}
              </button>)}
              {period !== 'daily' && <span className="text-secondary-text">S1、B1、B2、B3 标记仅在日 K 显示</span>}
            </div>
            <div role="group" aria-label="副图指标" className="flex flex-wrap items-center gap-1">
              <span className="w-16 text-secondary-text">副图</span>
              {subIndicators.map(([id, label]) => <button key={id} aria-pressed={subcharts.includes(id)} className={indicatorButton(subcharts.includes(id))}
                onClick={() => setSubcharts(values => subIndicators.map(([key]) => key).filter(key => key === id ? !values.includes(key) : values.includes(key)))}>{label}</button>)}
              {subcharts.includes('brick') && <select aria-label="砖形图版本" className="rounded-md border border-border bg-card px-2 py-1 text-xs"
                value={brickVersion} onChange={event => setBrickVersion(event.target.value === 'optimized' ? 'optimized' : 'original')}>
                <option value="original">原版砖形</option><option value="optimized">优化版砖形</option>
              </select>}
            </div>
          </div>
        </div>
        {pendingSignals.length > 0 && <p role="status" className="px-3 py-1 text-xs text-secondary-text">
          {pendingSignals.join('、')}的部分规则口径待核实，暂不绘制对应命中。
        </p>}
        {current?.bars.length ? <IndexChart fitDesktopViewport bars={displayBars} ma={ma} subs={subcharts} unit="" indicators={current.indicators ?? emptyIndicators}
          trend={white ? (yellow ? true : 'white') : (yellow ? 'yellow' : false)} regimes={showRegimeBg && !!amvBars?.length} amvBars={showAmv && amvLineBars?.length ? amvLineBars : undefined} brickVersion={brickVersion} levels={current} showCrossovers={showCrossovers} signals={allChartSignals} initialWindowMonths={6} rightOffset={15} showExtrema={showExtrema} showGaps={showGaps} />
          : <p role={detailError ? 'alert' : 'status'} className="p-8 text-center text-secondary-text">
            {!code ? '请先选择一个标的。' : detailError || (currentDetail ? '暂无本地 K 线，可更新行情后再查看。' : '正在读取本地 K 线…')}
          </p>}
        <p className="px-3 py-2 text-xs text-secondary-text"><a href="https://www.tradingview.com/">TradingView Lightweight Charts™</a> · Copyright © 2025 TradingView, Inc.</p>
      </section>
      <aside className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
        {code && <div className="flex flex-wrap items-center gap-2 border-b border-border p-3 text-sm">
          <StockQuoteSummary name={nameOf(code)} candidate={current ?? { code }} date={current?.date ?? '暂无行情'} />
          <div className="flex w-full flex-wrap items-center gap-1 whitespace-nowrap text-xs">
            <div className="hidden items-center gap-1 xl:flex">
            <button className="rounded-lg border border-border p-1 disabled:opacity-40" disabled={busy || index < 1} onClick={() => setCode(visible[index - 1].code)} aria-label="上一只"><ChevronLeft size={16} /></button>
            {index >= 0 && <span className="tabular-nums text-secondary-text">{index + 1} / {visible.length}</span>}
            <button className="rounded-lg border border-border p-1 disabled:opacity-40" disabled={busy || index < 0 || index >= visible.length - 1} onClick={() => setCode(visible[index + 1].code)} aria-label="下一只"><ChevronRight size={16} /></button>
            </div>
            <StockActions code={code} stockName={nameOf(code)} saved={saved}
              busy={busy || loadedRevision !== revision} onToggle={toggleWatchlist} />
          </div>
        </div>}
        <div role="tablist" aria-label="个股侧栏" className="flex border-b border-border px-3">
          {([['diagnosis', '战法诊断'], ['observation', '止盈止损']] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={rightPanel === id}
              className={`min-h-9 whitespace-nowrap border-b-2 px-2.5 text-xs transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan ${rightPanel === id ? 'selection-control font-semibold' : 'border-transparent text-secondary-text'}`}
              onClick={() => setRightPanel(id)}>{label}</button>
          ))}
        </div>
        {rightPanel === 'diagnosis'
          ? <StrategyPanel key={code} rules={current?.rules} date={current?.date} error={code ? detailError : '请先从自选池选择一只股票。'} embedded />
          : <div className="p-4"><h2 className="font-semibold">止盈止损与观察</h2>
        {current && <form key={`${code}-${revision}`} className="mt-3 space-y-3 text-sm" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void act(() => api.put(`${endpoint}/${encodeURIComponent(code)}`, {
            group: String(form.get('group')).trim(), note: form.get('note'),
            target: form.get('target') ? Number(form.get('target')) : null,
            stop: form.get('stop') ? Number(form.get('stop')) : null,
          }), '观察设置已保存。');
        }}>
          <p>参考价 {formatClosePrice(current.reference_price, '暂无基准')} {current.reference_date}</p>
          <p>最新收盘 {formatClosePrice(current.close)} {current.date}</p>
          <p>加入后表现 {pct(current.performance)}</p>
          {current.alerts.length > 0 && <p className="text-danger">{current.alerts.map(value => value === 'target' ? '目标价已触达' : '止损价已触达').join('、')}</p>}
          <label className="block">分组<input className="block w-full rounded border border-border bg-card p-2" name="group" maxLength={50} list="watchlist-groups" defaultValue={current.group} /></label>
          <datalist id="watchlist-groups">{groups.map(name => <option key={name} value={name} />)}</datalist>
          <label className="block">目标价<input className="block w-full rounded border border-border bg-card p-2" name="target" type="number" min="0.000001" step="any" defaultValue={current.target ?? ''} /></label>
          <label className="block">止损价<input className="block w-full rounded border border-border bg-card p-2" name="stop" type="number" min="0.000001" step="any" defaultValue={current.stop ?? ''} /></label>
          <label className="block">观察备注<textarea className="block w-full rounded border border-border bg-card p-2" rows={4} name="note" maxLength={3000} defaultValue={current.note} /></label>
          <button className="btn-primary" disabled={busy}>保存设置</button>
          <p className="text-xs text-secondary-text">从设置后的下一交易日开始，更新行情时按已完成日线收盘价检查触达。</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="text-cyan underline" disabled={busy} onClick={() => void act(() => refreshOne(code), '行情已更新。')}>更新此股</button>
          </div>
        </form>}</div>}
      </aside>
    </div>
    {!fullscreen && <nav aria-label="自选证券切换" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-lg lg:hidden">
      <div className="mx-auto grid max-w-lg grid-cols-[1fr_auto_1fr] items-center gap-3">
        <button type="button" className="flex min-h-11 items-center justify-center gap-1 rounded-lg border border-border text-sm font-medium disabled:opacity-35"
          disabled={busy || index < 1} onClick={() => setCode(visible[index - 1].code)}><ChevronLeft size={18} aria-hidden="true" />上一只</button>
        <button type="button" className="flex min-h-11 flex-col items-center justify-center px-2 text-xs" aria-label="打开分组与自选列表" onClick={() => setMobileListOpen(true)}>
          <span className="flex items-center gap-1"><ListFilter size={14} aria-hidden="true" /><span className="max-w-24 truncate">{group || '全部分组'}</span></span>
          <span className="mt-0.5 tabular-nums text-secondary-text">{index >= 0 ? index + 1 : 0} / {visible.length}</span>
        </button>
        <button type="button" className="flex min-h-11 items-center justify-center gap-1 rounded-lg border border-border text-sm font-medium disabled:opacity-35"
          disabled={busy || !visible.length || index >= visible.length - 1} onClick={() => setCode(visible[index + 1].code)}>下一只<ChevronRight size={18} aria-hidden="true" /></button>
      </div>
    </nav>}
  </main>;
}
