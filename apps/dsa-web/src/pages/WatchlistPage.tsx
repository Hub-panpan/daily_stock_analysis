import { formatClosePrice } from '../utils/formatClosePrice';
import { useEffect, useState } from 'react';
import { useMemo } from 'react';
import { normalizeStockCode } from '../utils/stockCode';
import { useStockIndex } from '../hooks/useStockIndex';
import { Link, useSearchParams } from 'react-router-dom';
import StrategyPanel from '../components/stock-diagnosis/StrategyPanel';
import type { DiagnosisRule } from '../components/stock-diagnosis/StrategyPanel';
import api from '../api';
import { systemConfigApi } from '../api/systemConfig';
import type { IndexBar, Period, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import IndexChart from '../components/index-board/IndexChart';
import type { ChartSignal } from '../components/index-board/IndexChart';
import { StockAutocomplete } from '../components/StockAutocomplete';

type Observation = {
  code: string; group: string; note: string;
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
  amount?: number | null; signals?: SignalHistory | null;
};
const signalGroups: SignalGroup[] = ['S1', 'B1', 'B2', 'B3'];
const endpoint = '/api/v1/stocks/watchlist/observations';
const subIndicators: [SubIndicator, string][] = [
  ['volume', 'VOL'], ['macd', 'MACD'], ['kdj', 'KDJ'], ['brick', '砖形图'],
];
const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 });
const maOptions = [10, 20, 60];
const emptyIndicators: SeriesIndicator[] = [];
const indicatorButton = (active: boolean) =>
  `rounded-md border px-2 py-1 text-xs ${active ? 'border-border bg-hover text-foreground' : 'border-transparent text-secondary-text hover:bg-hover'}`;
const pct = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
const changeColor = (value: number | null | undefined) => value == null || value === 0
  ? 'var(--text-secondary-text)'
  : value > 0 ? 'var(--home-price-up)' : 'var(--home-price-down)';

export default function WatchlistPage({ diagnosis = false }: { diagnosis?: boolean }) {
  const [params, setParams] = useSearchParams();
  const requestedCode = params.get('code')?.trim() ?? '';
  const asOf = diagnosis ? params.get('as_of') ?? '' : '';
  const [rows, setRows] = useState<Observation[]>([]);
  const [watchlistCode, setWatchlistCode] = useState('');
  const code = diagnosis
    ? rows.find(row => normalizeStockCode(row.code) === normalizeStockCode(requestedCode))?.code || requestedCode || rows[0]?.code || ''
    : watchlistCode;
  const setCode = (value: string) => {
    if (diagnosis) setParams(asOf ? { code: value, as_of: asOf } : { code: value }, { replace: true });
    else setWatchlistCode(value);
  };
  const [detail, setDetail] = useState<{ code: string; period: Period; asOf: string; data: Detail } | null>(null);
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
  const [ma, setMa] = useState<number[]>([]);
  const [subcharts, setSubcharts] = useState<SubIndicator[]>(['volume', 'macd', 'kdj', 'brick']);
  const [brickVersion, setBrickVersion] = useState<'original' | 'optimized'>('original');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.get<Observation[]>(endpoint, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setRows(data);
      setWatchlistCode(current => data.some(row => row.code === current) ? current : data[0]?.code ?? '');
      setSelected(current => current.filter(value => data.some(row => row.code === value)));
    }).catch(() => { if (!controller.signal.aborted) setMessage('读取自选失败，请刷新重试。'); });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    const detailEndpoint = diagnosis ? '/api/v1/stocks/diagnosis' : endpoint;
    if (code) api.get<Detail>(`${detailEndpoint}/${encodeURIComponent(code)}`, { params: { period, as_of: asOf || undefined }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setDetail({ code, period, asOf, data }); })
      .catch(() => { if (!controller.signal.aborted) setMessage('读取观察详情失败。'); });
    return () => controller.abort();
  }, [code, period, revision, diagnosis, asOf]);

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
  const names = useMemo(() => new Map(stockIndex.filter(item => item.assetType !== 'index')
    .map(item => [normalizeStockCode(item.canonicalCode), item.nameZh])), [stockIndex]);
  const nameOf = (symbol: string) => names.get(normalizeStockCode(symbol)) || symbol;
  const groups = [...new Set(rows.map(row => row.group).filter(Boolean))];
  const visible = diagnosis ? rows : rows.filter(row => (!group || row.group === group) && `${row.code} ${nameOf(row.code)}`.toLowerCase().includes(query.toLowerCase()));
  if (!diagnosis && sort !== 'default') visible.sort((a, b) => (b[sort as 'change' | 'performance'] ?? -Infinity) - (a[sort as 'change' | 'performance'] ?? -Infinity));
  const index = visible.findIndex(row => row.code === code);
  const current = detail?.code === code && detail.period === period && detail.asOf === asOf ? detail.data : null;
  const signalHistory = diagnosis && period === 'daily' ? current?.signals : null;
  const chartSignals = useMemo<ChartSignal[]>(() =>
    (signalHistory?.markers ?? []).filter(marker => enabledSignals.includes(marker.group)).map(marker => ({
      date: marker.date,
      label: marker.rules.length === 1 && marker.rules[0] === '规则B1宽松版' ? 'B1宽松' : marker.group,
      detail: marker.group === 'S1'
        ? `S1 · 当日量 ${compactNumber.format(marker.volume ?? 0)} · 前 ${marker.lookback} 根最大量 ${compactNumber.format(marker.prior_max_volume ?? 0)}`
        : marker.rules.join('、'),
      placement: marker.group === 'S1' ? 'above' : 'below',
    })), [enabledSignals, signalHistory]);
  const pendingSignals = signalHistory?.groups.filter(group => enabledSignals.includes(group.id))
    .flatMap(group => group.pending) ?? [];
  const latestBar = current?.bars.at(-1);
  const latestVolume = period === 'daily' && latestBar?.date === current?.date ? latestBar?.volume : null;
  const diagnosisUrl = (symbol: string) => `/diagnose?code=${encodeURIComponent(symbol)}`;
  const firstSelected = visible.find(row => selected.includes(row.code))?.code ?? selected[0];
  const fresh = rows.filter(row => !row.stale && row.change != null);
  const alertCount = rows.filter(row => row.alerts.length).length;
  const refreshOne = (symbol: string) => api.post(`${endpoint}/${encodeURIComponent(symbol)}/refresh`, null, { timeout: 240000 });

  return <main className="w-full space-y-3 px-2 py-3">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      {diagnosis ? <>
        <h1 className="text-2xl font-semibold">个股详情</h1>
        <div className="flex gap-3 text-sm">
          {asOf && <Link to="/screening" className="text-cyan underline">返回战法选股</Link>}
          <Link to="/watchlist" className="text-cyan underline">返回自选观察池</Link>
          {code && <Link to="/" state={{ stockCode: code, stockName: nameOf(code) }} className="text-cyan underline">去首页分析</Link>}
        </div>
      </> : <>
      <div><h1 className="text-2xl font-semibold">自选观察池</h1><p className="mt-2 text-sm text-secondary-text">观察 {rows.length} 只 · 最新有效行情 {fresh.filter(row => row.change! > 0).length} 涨 / {fresh.filter(row => row.change! < 0).length} 跌 · 平均 {pct(fresh.length ? fresh.reduce((sum, row) => sum + row.change!, 0) / fresh.length : null)} · 提醒 {alertCount} 只</p></div>
      <div className="flex items-center gap-2">
      {code && <Link to={diagnosisUrl(code)} className="btn-secondary">诊断当前股</Link>}
      <button className="btn-secondary" disabled={busy || !rows.length} onClick={() => void act(async () => {
        let failed = 0;
        for (const row of rows) {
          try { await refreshOne(row.code); } catch { failed++; }
        }
        if (failed) throw new Error('部分行情更新失败');
      }, '行情已更新，触达提醒已检查。')}>{busy ? '处理中…' : '更新观察池'}</button>
      </div>
      </>}
    </header>
    {message && <p role="status" className="text-sm text-secondary-text">{message}</p>}
    <div className={`grid min-w-0 gap-2 ${diagnosis ? 'xl:grid-cols-[192px_minmax(0,1fr)_minmax(270px,23%)]' : 'xl:grid-cols-[232px_minmax(0,1fr)_232px]'}`}>
      <aside className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-3">
        {diagnosis ? <h2 className="font-semibold">自选池 · {rows.length}</h2> : <>
        <StockAutocomplete value={query} onChange={setQuery} disabled={busy} onSubmit={symbol => void act(async () => {
          await systemConfigApi.addToWatchlist(symbol);
          setQuery(''); setCode(symbol);
          await refreshOne(symbol);
        }, '标的已加入观察池。')} placeholder="搜索代码或名称并加入" />
        <div className="grid grid-cols-2 gap-2">
          <select aria-label="分组筛选" className="min-w-0 w-full rounded border border-border bg-card p-1" value={group} onChange={e => setGroup(e.target.value)}><option value="">全部分组</option>{groups.map(value => <option key={value}>{value}</option>)}</select>
          <select aria-label="排序" className="min-w-0 w-full rounded border border-border bg-card p-1" value={sort} onChange={e => setSort(e.target.value)}><option value="default">默认排序</option><option value="change">最新涨跌</option><option value="performance">加入后表现</option></select>
        </div>
        <button className="btn-secondary" disabled={busy || !selected.length} onClick={() => void act(() => api.post(`${endpoint}/remove`, { codes: selected }), '已移出选中标的。')}>批量移出 {selected.length || ''}</button>
        {firstSelected && <Link to={diagnosisUrl(firstSelected)} className="ml-2 text-sm text-cyan underline">去诊断</Link>}
        </>}
        <ul className={`${diagnosis ? 'max-h-[calc(100dvh-9rem)]' : 'max-h-[65vh]'} space-y-1 overflow-auto`}>{visible.map(row => <li key={row.code} className={`flex items-start gap-2 rounded-lg border px-2 py-2 ${code === row.code ? 'border-cyan bg-hover' : 'border-transparent'}`}>
          {!diagnosis && <input type="checkbox" aria-label={`选中 ${row.code}`} className="mt-1" checked={selected.includes(row.code)} onChange={e => setSelected(e.target.checked ? [...selected, row.code] : selected.filter(value => value !== row.code))} />}
          <button className="min-w-0 flex-1 text-left" disabled={busy} onClick={() => setCode(row.code)} aria-pressed={code === row.code}>
            <span className="font-semibold">{nameOf(row.code)}</span> <span className="text-xs">{row.code}</span> {row.alerts.length > 0 && <span className="text-xs text-danger">触达</span>}
            <span className="block text-xs text-secondary-text">{row.group || '默认'} · {row.date ?? '暂无行情'}{row.stale ? ' · 待更新' : ''}</span>
            <span className="block text-xs tabular-nums">
              <span style={{ color: changeColor(row.change) }}>{pct(row.change)}</span>
              <span className="text-secondary-text"> · 加入后 </span>
              <span style={{ color: changeColor(row.performance) }}>{pct(row.performance)}</span>
              {row.days != null && <span className="text-secondary-text"> · {row.days} 天</span>}
            </span>
          </button>
        </li>)}</ul>
        {!visible.length && <p className="text-sm text-secondary-text">暂无匹配自选。</p>}
      </aside>
      <section className={`${fullscreen ? 'fixed inset-0 z-50 overflow-auto' : 'min-w-0'} rounded-xl border border-border bg-card`}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
            <strong>{code ? nameOf(code) : '个股走势'}</strong>
            {diagnosis && code && <span className="text-xs text-secondary-text">{code}</span>}
            {current?.close != null && <>
              <span className="font-semibold">{formatClosePrice(current.close)}</span>
              <span style={{ color: changeColor(current.change) }}>{pct(current.change)}</span>
              <span className="text-xs text-secondary-text">{current.date}{current.stale ? ' · 行情过期' : ''}</span>
              {diagnosis && current.amount != null && <span className="text-xs text-secondary-text">额 {compactNumber.format(current.amount)}</span>}
              {latestVolume != null && <span className="text-xs text-secondary-text">量 {compactNumber.format(latestVolume)}</span>}
            </>}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button className="disabled:opacity-40" disabled={busy || index < 1} onClick={() => setCode(visible[index - 1].code)}>上一只</button>
            {index >= 0 && <span className="tabular-nums text-secondary-text">{index + 1}/{visible.length}</span>}
            <button className="disabled:opacity-40" disabled={busy || index < 0 || index >= visible.length - 1} onClick={() => setCode(visible[index + 1].code)}>下一只</button>
            {diagnosis ? <div role="group" aria-label="K 线周期" className="inline-flex items-center gap-0.5 rounded-md border border-border p-0.5">
              {([['daily', '日K'], ['weekly', '周K'], ['monthly', '月K']] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}
                  className={`whitespace-nowrap rounded px-2 py-1 focus-visible:outline focus-visible:outline-cyan ${period === value ? 'bg-hover font-semibold text-foreground' : 'text-secondary-text hover:bg-hover'}`}>
                  {label}
                </button>
              )}
            </div> :
              <select aria-label="K 线周期" className="rounded-md border border-border bg-card px-2 py-1"
                value={period} onChange={event => setPeriod(event.target.value as Period)}>
                <option value="daily">日K</option><option value="weekly">周K</option><option value="monthly">月K</option>
              </select>}
            <button className={indicatorButton(fullscreen)} onClick={() => setFullscreen(value => !value)}>{fullscreen ? '退出全屏' : '全屏'}</button>
          </div>
        </div>
        <details className="border-b border-border px-3 py-2 text-xs">
          <summary className="w-fit cursor-pointer rounded-md border border-border px-2 py-1">指标</summary>
          <div className="mt-2 grid gap-2">
            <div role="group" aria-label="主图指标" className="flex flex-wrap items-center gap-1">
              <span className="w-16 text-secondary-text">主图</span>
              <button aria-pressed={white} className={indicatorButton(white)} onClick={() => setWhite(value => !value)}>白线</button>
              <button aria-pressed={yellow} className={indicatorButton(yellow)} onClick={() => setYellow(value => !value)}>黄线</button>
              {maOptions.map(days => <button key={days} aria-pressed={ma.includes(days)} className={indicatorButton(ma.includes(days))}
                onClick={() => setMa(values => values.includes(days) ? values.filter(value => value !== days) : [...values, days])}>MA{days}</button>)}
            </div>
            <div role="group" aria-label="图表标记" className="flex flex-wrap items-center gap-1">
              <span className="w-16 text-secondary-text">图表标记</span>
              <button aria-pressed={showExtrema} className={indicatorButton(showExtrema)}
                onClick={() => setShowExtrema(value => !value)}>高低点</button>
              <button aria-pressed={showGaps} className={indicatorButton(showGaps)}
                onClick={() => setShowGaps(value => !value)}>缺口</button>
              <button aria-pressed={showCrossovers} className={indicatorButton(showCrossovers)}
                title="白线上穿黄线为金叉，下穿为死叉" onClick={() => setShowCrossovers(value => !value)}>黄白线金叉／死叉</button>
              {diagnosis && signalGroups.map(group => <button key={group}
                aria-pressed={enabledSignals.includes(group)} disabled={period !== 'daily'}
                className={`${indicatorButton(enabledSignals.includes(group))} disabled:opacity-40`}
                title={group === 'S1' ? '阴线成交量超过此前最多 30 根日 K 的最大量' : group === 'B1' ? '标准 B1 和宽松 B1 的日线命中' : `${group} 的日线命中`}
                onClick={() => setEnabledSignals(values => values.includes(group) ? values.filter(value => value !== group) : [...values, group])}>
                {group}
              </button>)}
              {diagnosis && period !== 'daily' && <span className="text-secondary-text">S1、B1、B2、B3 标记仅在日 K 显示</span>}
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
        </details>
        {pendingSignals.length > 0 && <p role="status" className="px-3 py-1 text-xs text-secondary-text">
          {pendingSignals.join('、')}的部分规则口径待核实，暂不绘制对应命中。
        </p>}
        {current?.bars.length ? <IndexChart bars={current.bars} ma={ma} subs={subcharts} unit="" indicators={current.indicators ?? emptyIndicators}
          trend={white ? (yellow ? true : 'white') : (yellow ? 'yellow' : false)} regimes={false} brickVersion={brickVersion} levels={current} showCrossovers={showCrossovers} signals={diagnosis ? chartSignals : undefined} initialWindowMonths={6} showExtrema={showExtrema} showGaps={showGaps} />
          : <p className="p-8 text-center text-secondary-text">暂无本地 K 线，选择标的后更新行情。</p>}
        <p className="px-3 py-2 text-xs text-secondary-text"><a href="https://www.tradingview.com/">TradingView Lightweight Charts™</a> · Copyright © 2025 TradingView, Inc.</p>
      </section>
      {diagnosis ? <StrategyPanel key={code} rules={current?.rules} date={current?.date} error={code ? message : '请先从自选池选择一只股票。'} /> : <aside className="min-w-0 rounded-xl border border-border bg-card p-4">
        <h2 className="font-semibold">观察详情</h2>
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
            <Link className="text-cyan underline" to={diagnosisUrl(code)}>去诊断</Link>
            <Link className="text-cyan underline" to="/" state={{ stockCode: code, stockName: nameOf(code) }}>去首页分析</Link>
          </div>
        </form>}
      </aside>}
    </div>
  </main>;
}
