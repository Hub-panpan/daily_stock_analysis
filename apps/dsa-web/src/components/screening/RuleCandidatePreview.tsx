import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import type { IndexBar, Period, SeriesIndicator, SubIndicator } from '../../api/indexBoard';
import IndexChart, { type ChartSignal } from '../index-board/IndexChart';
import StrategyPanel, { type DiagnosisRule } from '../stock-diagnosis/StrategyPanel';

type Detail = { bars: IndexBar[]; indicators: SeriesIndicator[]; rules?: DiagnosisRule[]; date: string;
  signals?: { markers: { date: string; group: string; rules: string[] }[] } };
const periods = { daily: '日K', weekly: '周K', monthly: '月K' } as const;

const subs: SubIndicator[] = ['volume', 'macd', 'kdj'];
const cacheLimit = 6;

export default function RuleCandidatePreview({ code, nextCode, date, hits }: {
  code: string; nextCode?: string; date: string; hits: string[];
}) {
  const chartPanel = useRef<HTMLElement>(null);
  const [period, setPeriod] = useState<Period>('daily');
  const [diagnosis, setDiagnosis] = useState(true);
  const pending = useRef(new Map<string, AbortController>());
  const [cache, setCache] = useState(() => new Map<string, Detail>());
  const [failed, setFailed] = useState('');
  const current = useRef('');
  const key = `${date}:${code}:${period}`;
  const detail = cache.get(key);
  const error = failed === key && !detail ? '读取本地诊断失败。' : undefined;
  const markers = useMemo<ChartSignal[]>(() => (detail?.signals?.markers ?? []).map(marker => ({
    date: marker.date,
    label: marker.group,
    detail: marker.rules.join('、'),
    placement: marker.group === 'S1' ? 'above' : 'below',
  })), [detail]);
  useEffect(() => {
    const requests = pending.current;
    return () => {
      requests.forEach(controller => controller.abort());
      requests.clear();
    };
  }, []);

  useEffect(() => {
    current.current = key;
    const nextKey = nextCode && `${date}:${nextCode}:${period}`;
    const requests = pending.current;
    for (const [id, controller] of requests) {
      if (id !== key && id !== nextKey) {
        controller.abort();
        requests.delete(id);
      }
    }
    function load(symbol: string, id: string) {
      if (cache.has(id) || requests.has(id)) return;
      const controller = new AbortController();
      requests.set(id, controller);
      void api.get<Detail>(`/api/v1/stocks/diagnosis/${encodeURIComponent(symbol)}`, {
        params: { period, as_of: date }, signal: controller.signal,
      }).then(({ data }) => {
        if (controller.signal.aborted) return;
        requests.delete(id);
        const visible = current.current;
        setCache(previous => {
          const updated = new Map(previous);
          updated.set(id, data);
          if (updated.size > cacheLimit) {
            const oldest = [...updated.keys()].find(k => k !== visible && k !== id);
            if (oldest) updated.delete(oldest);
          }
          return updated;
        });
      }, () => {
        if (controller.signal.aborted) return;
        requests.delete(id);
        if (id === current.current) setFailed(id);
      });
    }
    if (!detail) {
      if (failed !== key) load(code, key);
      return;
    }
    if (nextCode && nextKey && failed !== nextKey) load(nextCode, nextKey);
  }, [cache, code, date, detail, failed, key, nextCode, period]);

  return <div className={`grid min-w-0 gap-2 ${diagnosis ? 'xl:grid-cols-[minmax(0,1fr)_250px]' : ''}`}>
    <p className="px-1 text-xs text-secondary-text xl:hidden">筛选时命中 <strong className="text-cyan">{hits.join('、')}</strong></p>
    <section ref={chartPanel} className="min-w-0 overflow-hidden fullscreen:overflow-auto rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
        {(Object.keys(periods) as Period[]).map(value => <button key={value} type="button"
          aria-pressed={value === period} className={`rounded px-2 py-1 ${value === period ? 'bg-hover text-cyan' : ''}`}
          onClick={() => setPeriod(value)}>{periods[value]}</button>)}
        <button type="button" className="ml-auto px-2 py-1 text-cyan"
          onClick={() => { void chartPanel.current?.requestFullscreen?.().catch(() => {}); }}>全屏</button>
        <button type="button" className="px-2 py-1 text-cyan" aria-expanded={diagnosis}
          onClick={() => setDiagnosis(value => !value)}>{diagnosis ? '收起诊断' : '显示诊断'}</button>
      </div>
      {detail?.bars?.length ? <IndexChart fitDesktopViewport bars={detail.bars} ma={false}
        subs={subs} unit="" indicators={detail.indicators ?? []}
        trend regimes={false} brickVersion="original" rightOffset={15} initialWindowMonths={6} signals={markers} />
        : <p role="status" className="p-6 text-secondary-text">{error ?? (detail ? '暂无本地 K 线。' : '正在读取 K 线…')}{error && <button type="button" className="ml-2 text-cyan" onClick={() => setFailed('')}>重试</button>}</p>}
      <p className="px-3 py-2 text-xs text-secondary-text"><a href="https://www.tradingview.com/">TradingView Lightweight Charts™</a> · Copyright © 2025 TradingView, Inc.</p>
    </section>
    {diagnosis && <aside className="min-w-0 rounded-xl border border-border bg-card">
      <div className="hidden border-b border-border p-3 xl:block">
        <h3 className="font-semibold">筛选时命中</h3>
        <p className="mt-1 text-cyan">{hits.join('、')}</p>
      </div>
      <p className="px-3 pt-3 text-xs text-secondary-text">下方使用当前规则，按筛选日复算。</p>
      <StrategyPanel key={code} rules={detail?.rules} date={detail?.date} error={error ?? ''} embedded />
    </aside>}
  </div>;
}
