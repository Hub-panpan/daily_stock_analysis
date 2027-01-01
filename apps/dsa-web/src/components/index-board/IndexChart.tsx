import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { CandlestickSeries, HistogramSeries, LineType, LineSeries, createChart, ColorType, CrosshairMode, LineStyle, createSeriesMarkers } from 'lightweight-charts';
import type { AutoscaleInfoProvider, SeriesMarker, Time } from 'lightweight-charts';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../../api/indexBoard';
import { formatAmv } from '../../utils/amvOverlay';
import { extremaOverlay, gapOverlay, priceGap } from './priceAnnotations';
import { regimeBackground } from './RegimeBackground';
import { movingAverage, macd, kdj } from './indicators';

export type ChartSignal = { date: string; label: string; detail: string; color?: string; shape?: 'circle'; placement?: 'above' | 'below' };

export type ChartLevel = { price: number; color: string; title: string };
export type ChartOverlay = { title: string; color: string; points: readonly { date: string; value: number | null | undefined }[] };
type ReportChartOptions = { levels: ChartLevel[]; overlays: ChartOverlay[]; rsi?: ChartOverlay; locale: string; pricePrecision: number };
type ReviewBar = IndexBar & { amount?: number | null; unit_cost?: number | null };
type ReviewOptions = { cost: boolean; onPick: (date: string) => void; focus?: string };
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 });
function ReviewQuote({bar, previous, cost, signals}: {
  bar: ReviewBar; previous?: IndexBar; cost: boolean; signals?: readonly ChartSignal[];
}) {
  const diff = previous ? bar.close - previous.close : 0;
  const sign = diff > 0 ? '+' : '';
  const details = signals?.filter(item => item.date === bar.date).map(item => item.detail).join(' · ');
  return <div className="review-quote" aria-live="off">
    <div className={diff > 0 ? 'text-red-500' : diff < 0 ? 'text-emerald-500' : ''}>
      <strong>{bar.close.toFixed(3)}</strong>
      {!!previous?.close && <span>{sign}{diff.toFixed(3)} · {sign}{(diff / previous.close * 100).toFixed(2)}%</span>}
    </div>
    <div className="text-secondary-text">
      <span>{bar.date}{bar.period_end && bar.period_end !== bar.date ? ' — '+bar.period_end : ''}</span>
      <span>开 {bar.open.toFixed(3)}</span><span>高 {bar.high.toFixed(3)}</span><span>低 {bar.low.toFixed(3)}</span>
      <span>量 {bar.volume == null ? '—' : compact.format(bar.volume)}</span>
      <span>额 {bar.amount == null ? '—' : compact.format(bar.amount)}</span>
      {cost && bar.unit_cost != null && <span className="text-amber-500">摊薄成本 {bar.unit_cost.toFixed(4)}</span>}
    </div>
    {details && <div className="review-tooltip">{details}</div>}
  </div>;
}
type Props = { pricePrecision?: number; review?: ReviewOptions; replayMode?: boolean; fitDesktopViewport?: boolean | 'all'; report?: ReportChartOptions; changeLabel?: string; showExtrema?: boolean; showGaps?: boolean; signals?: readonly ChartSignal[]; initialWindowMonths?: number; rightOffset?: number; showCrossovers?: boolean; levels?: { entry?: number; target: number | null; stop: number | null }; bars: IndexBar[]; ma: boolean | readonly number[]; subs: SubIndicator[]; unit: string; indicators: SeriesIndicator[]; trend: boolean | 'white' | 'yellow'; regimes: boolean; brickVersion: 'original' | 'optimized'; focusSignal?: {date: string; label: string} | null; amvBars?: readonly IndexBar[] };
const maStyles = [[5, '#d99b23'], [10, '#7c83f5'], [20, '#2b9ec4'], [60, '#cf6eaf']] as const;
const up = '#ef4444'; const down = '#16a085';
export default function IndexChart({ pricePrecision, review, replayMode, bars, ma, subs, unit, indicators, trend, regimes, brickVersion, focusSignal, levels, showCrossovers, initialWindowMonths, rightOffset = 15, signals, showExtrema, showGaps, changeLabel, amvBars, report, fitDesktopViewport }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const { resolvedTheme } = useTheme();
  const [hover, setHover] = useState<IndexBar | null>(null);
  const selected = hover && bars.includes(hover) ? hover : (focusSignal ? bars.find(bar => bar.date === focusSignal.date) : null) ?? bars.at(-1);
  useEffect(() => {
    const chart = container.current;
    const section = chart?.parentElement;
    if (!fitDesktopViewport || !chart || !section) return;

    const resizeToViewport = () => {
      let footerHeight = 0;
      for (let sibling = chart.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        footerHeight += sibling.getBoundingClientRect().height;
      }
      const available = Math.floor(window.innerHeight - chart.getBoundingClientRect().top - footerHeight - 12);
      chart.style.setProperty('--viewport-chart-height', `${available}px`);
    };
    resizeToViewport();
    window.addEventListener('resize', resizeToViewport);
    document.addEventListener('fullscreenchange', resizeToViewport);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resizeToViewport);
    for (const child of section.children) {
      if (child !== chart) observer?.observe(child);
    }
    return () => {
      window.removeEventListener('resize', resizeToViewport);
      document.removeEventListener('fullscreenchange', resizeToViewport);
      observer?.disconnect();
      chart.style.removeProperty('--viewport-chart-height');
    };
  }, [fitDesktopViewport, subs.length]);

  useEffect(() => {
    if (!container.current || !bars.length) return;
    const dark = resolvedTheme === 'dark';
    const intraday = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(bars[0].date);
    // The axis uses UTC ticks. Keep the supplied exchange wall time in every pane.
    const chartTime = (date: string): Time => intraday
      ? (Date.parse(date.replace(' ', 'T') + ':00Z') / 1000) as Time : date as Time;
    const chart = createChart(container.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: dark ? '#111827' : '#ffffff' }, textColor: dark ? '#aebbd0' : '#526176', attributionLogo: false, panes: { separatorColor: dark ? '#28364a' : '#e2e8f0', enableResize: true } },
      grid: { vertLines: { visible: false }, horzLines: { color: dark ? '#1f2937' : '#edf1f6' } },
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: { borderVisible: false, rightOffset, timeVisible: intraday, secondsVisible: false },
      rightPriceScale: { borderVisible: false },
      localization: { locale: report?.locale ?? 'zh-CN' },
    });
    const precision = pricePrecision ?? report?.pricePrecision ?? (replayMode || review ? 3 : 2);
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down,
      priceLineVisible: !report, lastValueVisible: !report,
      priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
      ...(report?.levels.length ? {
        autoscaleInfoProvider: (original: Parameters<AutoscaleInfoProvider>[0]) => {
          const info = original();
          if (!info?.priceRange) return info;
          const prices = report.levels.map(level => level.price);
          return { ...info, priceRange: {
            minValue: Math.min(info.priceRange.minValue, ...prices),
            maxValue: Math.max(info.priceRange.maxValue, ...prices),
          } };
        },
      } : {}),
    });
    candles.setData(bars.map(b => ({ time: chartTime(b.date), open: b.open, high: b.high, low: b.low, close: b.close })));
    if (review) {
      chart.subscribeClick(event => { if (event.time) review.onPick(String(event.time)); });
      if (review.cost) {
        const line = chart.addSeries(LineSeries, {
          color: '#e89c28', lineStyle: LineStyle.Dashed, lineType: LineType.WithSteps,
          lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        });
        line.setData(bars.flatMap((bar: ReviewBar) => bar.unit_cost == null ? [] :
          [{ time: chartTime(bar.date), value: bar.unit_cost }]));
      }
    }
    for (const level of report?.levels ?? []) {
      candles.createPriceLine({ ...level, lineStyle: LineStyle.Dashed });
    }
    for (const overlay of report?.overlays ?? []) {
      const series = chart.addSeries(LineSeries, { title: overlay.title, color: overlay.color,
        lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      series.setData(overlay.points.flatMap(point => point.value == null ? [] : [{ time: chartTime(point.date), value: point.value }]));
    }
    if (levels?.entry != null) candles.createPriceLine({ price: levels.entry, color: '#438aff', title: '模拟成本' });
    if (levels?.target != null) candles.createPriceLine({ price: levels.target, color: up, title: '目标价' });
    if (levels?.stop != null) candles.createPriceLine({ price: levels.stop, color: down, title: '止损价' });
    if (showExtrema) candles.attachPrimitive(extremaOverlay(chart, candles, bars, dark, chartTime, pricePrecision));
    if (showGaps) candles.attachPrimitive(gapOverlay(chart, candles, bars));
    if (regimes) candles.attachPrimitive(regimeBackground(chart, bars, dark));
    if (amvBars?.length) {
      const amv = chart.addSeries(LineSeries, {
        priceScaleId: 'left', title: '活跃市值',
        color: dark ? '#AFA9EC' : '#534AB7', lineWidth: 2,
        priceLineVisible: false, lastValueVisible: true,
        priceFormat: { type: 'custom', formatter: formatAmv },
      });
      amv.setData(amvBars.filter(bar => bar.close != null).map(bar => ({ time: chartTime(bar.date), value: bar.close })));
      chart.priceScale('left').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
    }
    if (trend) {
      (['white', 'yellow'] as const).filter(field => trend === true || trend === field).forEach(field => {
        const line = chart.addSeries(LineSeries, {
          ...(pricePrecision ? {priceFormat: {type: 'price' as const, precision, minMove: 10 ** -precision}} : {}),
          title: field === 'white' ? '白线' : '黄线',
          color: field === 'white' ? (dark ? '#f8fafc' : '#53667c') : (dark ? '#facc15' : '#b18100'),
          lineWidth: 2, priceLineVisible: false, lastValueVisible: true,
        });
        line.setData(indicators.filter(item => item[field] !== null).map(item => ({ time: chartTime(item.date), value: item[field]! })));
      });
    }
    maStyles.forEach(([period, color]) => {
      if (ma !== true && (!ma || !ma.includes(period))) return;
      const line = chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: `MA${period}` });
      line.setData(movingAverage(bars, period).map(b => ({ ...b, time: chartTime(b.time) })));
    });
    subs.forEach((sub, index) => {
      const pane = index + 1;
      if (sub === 'volume') {
        const volume = chart.addSeries(HistogramSeries, { title: 'VOL', priceFormat: { type: 'volume' }, priceLineVisible: false }, pane);
        volume.setData(bars.filter(b => b.volume !== null).map(b => ({ time: chartTime(b.date), value: b.volume!, color: b.close >= b.open ? '#ef444499' : '#16a08599' })));
      } else if (sub === 'macd') {
        const values = macd(bars);
        const format = pricePrecision && pricePrecision > 2
          ? {priceFormat: {type: 'price' as const, precision, minMove: 10 ** -precision}} : {};
        const hist = chart.addSeries(HistogramSeries, { ...format, title: 'MACD', priceLineVisible: false }, pane);
        hist.setData(values.map(b => ({ time: chartTime(b.time), value: b.histogram, color: b.histogram >= 0 ? up : down })));
        (['dif', 'dea'] as const).forEach((field, i) => {
          const line = chart.addSeries(LineSeries, { ...format, title: field.toUpperCase(), color: ['#d99b23', '#7c83f5'][i], lineWidth: 1, priceLineVisible: false }, pane);
          line.setData(values.map(b => ({ time: chartTime(b.time), value: b[field] })));
        });
      } else if (sub === 'kdj') {
        const values = kdj(bars);
        (['k', 'd', 'j'] as const).forEach((field, i) => {
          const line = chart.addSeries(LineSeries, { title: field.toUpperCase(), color: ['#d99b23', '#7c83f5', '#2b9ec4'][i], lineWidth: 1, priceLineVisible: false }, pane);
          line.setData(values.map(b => ({ time: chartTime(b.time), value: b[field] })));
          if (review && field === 'j') {
            const turns: { time: Time; value: number; color: string }[] = [];
            for (let i = 2; i < values.length; i++) {
              const previous = values[i - 1].j;
              const rising = values[i].j > previous && previous < values[i - 2].j && previous < 20;
              const falling = values[i].j < previous && previous > values[i - 2].j && previous > 80;
              if (rising || falling) turns.push({ time: chartTime(values[i].time), value: values[i].j, color: rising ? up : down });
            }
            if (turns.length) {
              const dots = chart.addSeries(LineSeries, {
                lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2,
                priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
              }, pane);
              dots.setData(turns);
            }
          }
        });
      } else if (sub === 'brick') {
        const bricks = chart.addSeries(CandlestickSeries, {
          title: '砖形图', upColor: up, downColor: down, borderVisible: false,
          wickVisible: false, priceLineVisible: false,
        }, pane);
        bricks.setData(indicators.filter(item => item.brick_previous !== null).map(item => {
          const previous = item.brick_previous!;
          const color = brickVersion === 'optimized' && item.brick_blue ? '#3b82f6' : item.brick_direction > 0 ? up : down;
          return { time: chartTime(item.date), open: previous, close: item.brick,
            high: Math.max(previous, item.brick), low: Math.min(previous, item.brick), color };
        }));
      }
    });
    if (report?.rsi) {
      const pane = chart.panes().length;
      const rsi = chart.addSeries(LineSeries, { title: report.rsi.title, color: report.rsi.color,
        lineWidth: 1, priceLineVisible: false }, pane);
      rsi.setData(report.rsi.points.flatMap(point => point.value == null ? [] : [{ time: chartTime(point.date), value: point.value }]));
      for (const price of [30, 70]) {
        rsi.createPriceLine({ price, color: '#8895a8', lineStyle: LineStyle.Dashed, axisLabelVisible: false });
      }
    }
    chart.panes()[0].setStretchFactor(review ? 3 : 4);
    chart.panes().slice(1).forEach(pane => pane.setStretchFactor(1));
    const lookup = new Map(bars.map(b => [String(chartTime(b.date)), b]));
    chart.subscribeCrosshairMove(param => setHover(lookup.get(String(param.time)) ?? null));
    const markers: SeriesMarker<Time>[] = (signals ?? []).map(signal => ({
      time: chartTime(signal.date),
      position: signal.placement === 'above' ? 'aboveBar' : 'belowBar',
      color: signal.color ?? (signal.placement === 'above' ? '#d97706' : '#2563eb'),
      shape: signal.shape ?? (signal.placement === 'above' ? 'arrowDown' : 'arrowUp'),
      text: signal.label,
    }));
    if (showCrossovers) {
      let lastSide = 0;
      for (const point of indicators) {
        if (point.yellow === null) {
          lastSide = 0;
          continue;
        }
        const side = Math.sign(point.white - point.yellow);
        if (side && lastSide && side !== lastSide) {
          markers.push({
            time: chartTime(point.date), position: side > 0 ? 'belowBar' : 'aboveBar',
            color: side > 0 ? up : down, shape: side > 0 ? 'arrowUp' : 'arrowDown',
            text: side > 0 ? '金叉' : '死叉',
          });
        }
        if (side) lastSide = side;
      }
    }
    const focusIndex = focusSignal ? bars.findIndex(bar => bar.date === focusSignal.date) : -1;
    const picked = review?.focus ? bars.findIndex(bar => bar.date === review.focus) : -1;
    if (picked >= 0) {
      const to = Math.min(bars.length - 1 + rightOffset, picked + 30);
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(-0.5, to - 65), to });
      markers.push({time: chartTime(bars[picked].date), position: 'inBar', color: '#459aff', shape: 'circle', size: 1});
    } else if (focusSignal && focusIndex >= 0) {
      markers.push({ time: chartTime(focusSignal.date), position: 'belowBar', color: '#38bdf8', shape: 'arrowUp', text: focusSignal.label });
      const lastIndex = bars.length - 1;
      const exitIndex = replayMode ? bars.findIndex(b => b.date === signals?.at(-1)?.date) : -1;
      const endIndex = Math.max(focusIndex + 25, exitIndex + 5);
      const to = endIndex >= lastIndex ? lastIndex + rightOffset : endIndex;
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, focusIndex - 25), to });
    } else if (initialWindowMonths) {
      const latest = bars[bars.length - 1];
      const cutoff = new Date(intraday ? Number(chartTime(latest.date)) * 1000 : latest.period_end ?? latest.date);
      const day = cutoff.getUTCDate();
      cutoff.setUTCDate(1);
      cutoff.setUTCMonth(cutoff.getUTCMonth() - initialWindowMonths);
      const monthEnd = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
      cutoff.setUTCDate(Math.min(day, monthEnd));
      const cutoffDate = cutoff.toISOString().slice(0, 10);
      const firstVisible = bars.findIndex(bar => (bar.period_end ?? bar.date) >= cutoffDate);
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, firstVisible) - 0.5, to: bars.length - 1 + rightOffset });
    } else chart.timeScale().fitContent();
    if (markers.length) {
      createSeriesMarkers(candles, markers.sort((a, b) => String(a.time).localeCompare(String(b.time))));
    }
    return () => chart.remove();
  }, [pricePrecision, review, replayMode, bars, ma, subs, resolvedTheme, indicators, trend, regimes, brickVersion, focusSignal, levels, showCrossovers, initialWindowMonths, rightOffset, signals, showExtrema, showGaps, amvBars, report]);
  const selectedIndex = selected ? bars.indexOf(selected) : -1;
  const previousBar = selectedIndex > 0 ? bars[selectedIndex - 1] : undefined;
  const selectedGap = showGaps && previousBar && selected ? priceGap(previousBar, selected) : null;
  const change = selected && previousBar && previousBar.close > 0
    ? (selected.close / previousBar.close - 1) * 100
    : NaN;
  const selectedIndicator = indicators.find(item => item.date === selected?.date);
  const selectedAmv = amvBars?.find(bar => bar.date === selected?.date)?.close ?? null;
  const precision = pricePrecision ?? report?.pricePrecision ?? (replayMode || review ? 3 : 2);
  const [openLabel, highLabel, lowLabel, closeLabel] = report?.locale === 'en-US'
    ? ['O', 'H', 'L', 'C'] : report?.locale === 'ko-KR' ? ['시', '고', '저', '종'] : ['开', '高', '低', '收'];
  return <>
    {review && selected ? <ReviewQuote bar={selected} previous={previousBar} cost={review.cost} signals={signals}/> :
    <div className="flex min-h-9 flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2 text-xs text-secondary-text tabular-nums" aria-live="off">
      <span>{selected?.date ?? '—'}</span>
      {selected && <><span>{openLabel} {selected.open.toFixed(precision)}</span><span>{highLabel} {selected.high.toFixed(precision)}</span><span>{lowLabel} {selected.low.toFixed(precision)}</span><span>{closeLabel} {selected.close.toFixed(precision)} {unit}</span>
        {changeLabel && <span>{changeLabel} {Number.isFinite(change) ? `${change > 0 ? '+' : ''}${change.toFixed(2)}%` : '—'}</span>}
      </>}
      {(trend === true || trend === 'white') && selectedIndicator && <span className="text-foreground">白 {selectedIndicator.white.toFixed(pricePrecision ?? 2)}</span>}
      {(trend === true || trend === 'yellow') && selectedIndicator && <span style={{ color: '#c99b12' }}>黄 {selectedIndicator.yellow?.toFixed(pricePrecision ?? 2) ?? '不足114根'}</span>}
      {selectedGap && <span>{selectedGap.direction === 'up' ? '向上缺口' : '向下缺口'} {selectedGap.low.toFixed(2)}–{selectedGap.high.toFixed(2)}</span>}
      {signals?.filter(signal => signal.date === selected?.date).map(signal =>
        <span key={signal.detail} className="text-cyan">{signal.detail}</span>
      )}
      {regimes && selected?.regime != null && <span>{selected.regime === 1 ? '多头区间' : '空头区间'}</span>}
      {amvBars?.length ? <span style={{ color: '#534AB7' }}>AMV {selectedAmv != null ? formatAmv(selectedAmv) : '—'}</span> : null}
      {!!report?.overlays.length && <span className="ml-auto inline-flex flex-wrap gap-2">
        {report.overlays.map(overlay => <span key={overlay.title} style={{ color: overlay.color }}>{overlay.title}</span>)}
      </span>}
      {(ma === true || (ma && ma.length > 0)) && <span className="ml-auto inline-flex gap-2">
        {maStyles.filter(([period]) => ma === true || (ma && ma.includes(period))).map(([period, color]) =>
          <span key={period} style={{ color }}>MA{period}</span>
        )}
      </span>}
    </div>}
    <div ref={container} className={replayMode ? "h-[clamp(300px,44vh,520px)] w-full" : report ? "h-[min(75vh,680px)] min-h-[420px] w-full" : fitDesktopViewport === 'all' ? "h-[var(--viewport-chart-height,65vh)] min-h-[360px] w-full" : fitDesktopViewport ? "h-[90vh] min-h-[720px] w-full xl:h-[var(--viewport-chart-height,90vh)] xl:min-h-[480px]" : "h-[90vh] min-h-[720px] w-full"} data-testid="index-chart" />
  </>;
}
