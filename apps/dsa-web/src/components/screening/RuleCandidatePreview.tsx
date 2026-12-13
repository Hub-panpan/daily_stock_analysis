import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import type { IndexBar, Period, SeriesIndicator } from '../../api/indexBoard';
import IndexChart, { type ChartSignal } from '../index-board/IndexChart';
import StrategyPanel, { type DiagnosisRule } from '../stock-diagnosis/StrategyPanel';

type Detail = { bars: IndexBar[]; indicators: SeriesIndicator[]; rules?: DiagnosisRule[]; date: string;
  signals?: { markers: { date: string; group: string; rules: string[] }[] } };
const periods = { daily: '日K', weekly: '周K', monthly: '月K' } as const;

export default function RuleCandidatePreview({ code, date, hits }: {
  code: string; date: string; hits: string[];
}) {
  const chartPanel = useRef<HTMLElement>(null);
  const [period, setPeriod] = useState<Period>('daily');
  const [diagnosis, setDiagnosis] = useState(true);
  const [response, setResponse] = useState<{ key: string; data?: Detail; error?: string }>();
  const key = `${date}:${code}:${period}`;
  const detail = response?.key === key ? response.data : undefined;
  const error = response?.key === key ? response.error : undefined;
  const markers = useMemo<ChartSignal[]>(() => (detail?.signals?.markers ?? []).map(marker => ({
    date: marker.date,
    label: marker.group,
    detail: marker.rules.join('、'),
    placement: marker.group === 'S1' ? 'above' : 'below',
  })), [detail]);
  useEffect(() => {
    const controller = new AbortController();
    void api.get<Detail>(`/api/v1/stocks/diagnosis/${encodeURIComponent(code)}`, {
      params: { period, as_of: date }, signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setResponse({ key, data });
    }, () => {
      if (!controller.signal.aborted) setResponse({ key, error: '读取本地诊断失败。' });
    });
    return () => controller.abort();
  }, [code, date, period, key]);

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
        subs={['volume', 'macd', 'kdj']} unit="" indicators={detail.indicators ?? []}
        trend regimes={false} brickVersion="original" rightOffset={15} initialWindowMonths={6} signals={markers} />
        : <p role="status" className="p-6 text-secondary-text">{error ?? (detail ? '暂无本地 K 线。' : '正在读取 K 线…')}</p>}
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
