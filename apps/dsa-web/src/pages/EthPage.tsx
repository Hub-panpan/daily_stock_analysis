import { ethAlerts, type Monitor } from '../api/ethAlerts';
import { EthPositions } from '../components/alerts/EthPositions';
import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import api from '../api';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import IndexChart, { type ChartSignal } from '../components/index-board/IndexChart';
import StrategyPanel, { type DiagnosisRule } from '../components/stock-diagnosis/StrategyPanel';

interface Snapshot extends Series {
  weekly: Series | null;
  quote: IndexBar & { change_pct: number };
  updated: string;
}
interface Series {
  date: string;
  bars: IndexBar[];
  indicators: SeriesIndicator[];
  rules: DiagnosisRule[];
  signals: { markers: { date: string; group: string; rules: string[] }[] };
}
const panels: [SubIndicator, string][] = [['volume', '成交量'], ['macd', 'MACD'], ['kdj', 'KDJ'], ['brick', '砖形图']];
const assets = ['ETH', 'BTC', 'DOGE', 'BNB'] as const;
type Asset = typeof assets[number];
const button = 'rounded-md border border-border px-2.5 py-1.5 hover:bg-hover aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-primary';

export default function EthPage() {
  const [asset, setAsset] = useState<Asset>('ETH');
  const endpoint = '/api/v1/stocks/crypto/' + asset.toLowerCase();
  const precision = asset === 'DOGE' ? 5 : 2;
  const price = useMemo(() => new Intl.NumberFormat('en-US', {
    minimumFractionDigits: precision, maximumFractionDigits: precision,
  }), [precision]);
  const [data, setData] = useState<Snapshot>();
  const [info, setInfo] = useState<Monitor>();
  const [paper, setPaper] = useState(false);
  const [selected, select] = useState('A');
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const [trend, setTrend] = useState(true);
  const [marks, setMarks] = useState(true);
  const [subs, setSubs] = useState<SubIndicator[]>(['volume', 'kdj', 'brick']);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setBusy(true);
      if (asset === 'ETH') void ethAlerts.read(controller.signal).then(result => {
        if (!controller.signal.aborted) setInfo(result);
      }).catch(() => { if (!controller.signal.aborted) setInfo(undefined); });
      try {
        const result = await api.get<Snapshot>(endpoint, { signal: controller.signal, timeout: 20000 });
        if (!controller.signal.aborted) {
          setData(previous => previous?.date === result.data.date
            ? { ...previous, quote: result.data.quote, updated: result.data.updated } : result.data);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [revision, asset, endpoint]);

  const [period, setPeriod] = useState<'daily' | 'weekly' | '4h'>('daily');
  const weekly = period === 'weekly';
  const fourHour = period === '4h';
  const [four, setFour] = useState<Series>();
  const [fourFailed, setFourFailed] = useState(false);
  useEffect(() => {
    if (!fourHour) return;
    const controller = new AbortController();
    async function loadFour() {
      try {
        const {data: next} = await api.get<Series>(endpoint, {
          params: {period: '4h'}, signal: controller.signal, timeout: 30000,
        });
        if (controller.signal.aborted) return;
        setFour(old => old?.date === next.date ? old : next);
        setFourFailed(false);
      } catch {
        if (!controller.signal.aborted) setFourFailed(true);
      }
    }
    void loadFour();
    const timer = window.setInterval(() => { if (!document.hidden) void loadFour(); }, 60000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [fourHour, revision, endpoint]);
  const series = fourHour ? four : weekly ? data?.weekly : data;
  const history = series?.signals;
  const signals = useMemo<ChartSignal[]>(() => !marks ? [] : (history?.markers ?? [])
    .filter(m => !fourHour || m.group === 'short_double' || (m.rules.includes('4H KDJ转头') && m.rules.includes('4H 砖形图转红')))
    .map((m): ChartSignal => fourHour && m.group === 'short_double' ? {
      date: m.date, label: '双空', color: '#10b981', placement: 'above', detail: m.rules.join('、'),
    } : ({
    date: m.date,
    ...(fourHour ? {color: '#fbbf24'} : {}),
    label: fourHour ? '双' : m.rules.length === 1 && m.rules[0] === '规则B1宽松版' ? 'B1宽松' : m.group,
    detail: m.rules.join('、'), placement: m.group === 'S1' ? 'above' : 'below',
  })), [history, marks, fourHour]);
  const trade = info?.state.open?.[selected];
  const levels = useMemo(() => paper && period === 'daily' && trade ? {entry: trade.entry, target: null, stop:trade.stop} : undefined, [paper,period,trade]);
  const marked = useMemo(() => {
    if (!info || !paper || period !== 'daily' || !marks) return signals;
    const day = (stamp:number) => new Date(stamp*1000).toISOString().slice(0,10);
    const items = [...signals];
    for (const t of [...info.trades, ...(trade ? [trade] : [])]) {
      if (t.name !== selected) continue;
      items.push({date:day(t.entered),label:selected+' 买',detail:'模拟开仓 '+t.entry,placement:'below',color:'#18b387'});
      if (t.closed) items.push({date:day(t.closed),label:selected+' 卖',detail:'模拟'+t.reason,placement:'above',color:'#ef5350'});
    }
    return items.filter(m => m.date <= (data?.date ?? '')).sort((a,b) => a.date.localeCompare(b.date));
  },[info,paper,period,marks,signals,trade,selected,data?.date]);
  function switchAsset(next: Asset) {
    if (asset === next) return;
    setAsset(next);
    setData(undefined);
    setFour(undefined);
    setInfo(undefined);
    setPaper(false);
    setBusy(true);
    setFailed(false);
    setFourFailed(false);
  }
  const q = data?.quote;
  return <div className="grid min-w-0 items-start gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(285px,23%)]">
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card text-xs">
      <header className="space-y-3 border-b border-border p-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 tabular-nums">
          <div role="group" aria-label="交易对" className="flex gap-0.5 rounded-lg border border-border bg-background p-0.5">
            {assets.map(name => <button key={name} aria-pressed={asset === name}
              className="rounded-md px-2 py-1.5 font-semibold text-secondary-text hover:bg-hover aria-pressed:bg-primary/20 aria-pressed:text-primary"
              onClick={() => switchAsset(name)}>{name}</button>)}
          </div>
          <h1 className="text-sm font-bold text-foreground">{asset}/USDT</h1>
          {q && <>
            <strong className="text-xl">{price.format(q.close)}</strong>
            <span className={q.change_pct >= 0 ? 'text-price-up' : 'text-price-down'}>今日 {q.change_pct > 0 ? '+' : ''}{q.change_pct.toFixed(2)}%</span>
            <span className="text-secondary-text">高 {price.format(q.high)} · 低 {price.format(q.low)}</span>
          </>}
          <button className="ml-auto flex items-center gap-1 text-secondary-text" disabled={busy} onClick={() => refresh(n => n + 1)}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />刷新
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button className={button} aria-pressed={fourHour} onClick={() => setPeriod('4h')}>4 小时 K</button>
          <button className={button} aria-pressed={period === 'daily'} onClick={() => setPeriod('daily')}>日 K</button>
          <button className={button} aria-pressed={weekly} disabled={!data?.weekly} onClick={() => setPeriod('weekly')}>周 K</button>
          <button className={button} aria-pressed={trend} onClick={() => setTrend(!trend)}>多空线</button>
          <button className={button} aria-pressed={marks} onClick={() => setMarks(!marks)}>战法标记</button>
          {panels.map(([id, name]) => <button key={id} className={button} aria-pressed={subs.includes(id)}
            onClick={() => setSubs(subs.includes(id) ? subs.filter(x => x !== id) : [...subs, id])}>{name}</button>)}
        </div>
        <p className="text-secondary-text">币安现货 · UTC 日界 · 图表与战法仅使用已收盘{fourHour ? '4 小时线（北京时间收盘）' : weekly ? '周线（周一至周日）' : '日线'}
          {fourHour && marks && <> · <span style={{color:'#fbbf24'}}>↑ 双 · 低位转头转红</span> · <span style={{color:'#10b981'}}>↓ 双空 · 高位转头转绿</span></>}
          {data && <> · 报价更新于 {new Date(data.updated).toLocaleTimeString()}</>}</p>
        {fourHour && fourFailed && <p role="alert" className="text-amber-500">4 小时行情更新失败，{four ? '保留上次数据' : '请稍后重试'}</p>}
        {failed && <p role="alert" className="text-amber-500">行情更新失败，{data ? '保留上次报价' : '请稍后重试'}</p>}
      </header>
      {series ? <IndexChart key={asset+period} pricePrecision={precision} fitDesktopViewport="all" bars={series.bars} ma={false} subs={subs} unit="" indicators={series.indicators}
        trend={trend} regimes={false} brickVersion="original" levels={levels} signals={marked} initialWindowMonths={fourHour ? 1 : weekly ? 30 : 6} rightOffset={15} showExtrema />
        : (fourHour ? !fourFailed : busy) && <p role="status" className="p-8 text-center text-secondary-text">正在加载 {asset} 行情…</p>}
      <p className="px-3 py-2 text-secondary-text"><a href="https://www.tradingview.com/">TradingView Lightweight Charts™</a> · Copyright © 2026 TradingView, Inc.</p>
    </section>
    <aside className="min-w-0 rounded-xl border border-border bg-card">
      <div className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm">
        <button className="aria-pressed:text-primary" aria-pressed={!paper} onClick={()=>setPaper(false)}>战法诊断</button>
        {asset === 'ETH' && <><button className="aria-pressed:text-primary" aria-pressed={paper} onClick={()=>setPaper(true)}>模拟持仓</button>
        <a className="ml-auto text-xs text-primary" href="/alerts?tab=eth">告警设置</a></>}
      </div>
      {paper ? info ? <EthPositions info={info} selected={selected} select={select} price={failed ? undefined : q?.close}/> :
        <p className="p-3 text-sm">模拟持仓暂不可用</p> :
        series && <StrategyPanel embedded key={period} rules={series.rules} date={series.date} error="" />}
    </aside>
  </div>;
}
