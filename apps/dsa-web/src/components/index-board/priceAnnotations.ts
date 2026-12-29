import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, Logical } from 'lightweight-charts';
import type { IndexBar } from '../../api/indexBoard';

export function visibleExtrema(bars: IndexBar[], range: { from: number; to: number }) {
  const visible = bars.slice(Math.max(0, Math.ceil(range.from)), Math.max(0, Math.floor(range.to) + 1));
  let high = visible[0];
  let low = visible[0];
  for (const bar of visible) {
    if (bar.high > high.high) high = bar;
    if (bar.low < low.low) low = bar;
  }
  return high && low ? { high, low } : null;
}

export function priceGap(previous: IndexBar, current: IndexBar) {
  if (current.low > previous.high) return { low: previous.high, high: current.low, direction: 'up' as const };
  if (current.high < previous.low) return { low: current.high, high: previous.low, direction: 'down' as const };
  return null;
}

export function gapOverlay(chart: IChartApi, candles: ISeriesApi<'Candlestick'>, bars: IndexBar[]): ISeriesPrimitive {
  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context }) => {
        const scale = chart.timeScale();
        const visible = scale.getVisibleLogicalRange();
        if (!visible) return;
        for (let index = Math.max(1, Math.floor(visible.from)); index <= Math.min(bars.length - 1, Math.ceil(visible.to) + 1); index++) {
          const gap = priceGap(bars[index - 1], bars[index]);
          if (!gap) continue;
          const left = scale.logicalToCoordinate((index - 1) as Logical);
          const right = scale.logicalToCoordinate(index as Logical);
          const top = candles.priceToCoordinate(gap.high);
          const bottom = candles.priceToCoordinate(gap.low);
          if (left == null || right == null || top == null || bottom == null) continue;
          context.fillStyle = gap.direction === 'up' ? 'rgba(239, 68, 68, 0.25)' : 'rgba(22, 160, 133, 0.28)';
          context.fillRect(left, top, right - left, Math.max(1, bottom - top));
        }
      });
    },
  };
  const views = [{ zOrder: () => 'bottom' as const, renderer: () => renderer }];
  return { paneViews: () => views };
}

export function extremaOverlay(chart: IChartApi, candles: ISeriesApi<'Candlestick'>, bars: IndexBar[], dark: boolean, toTime: (date: string) => import('lightweight-charts').Time = date => date, precision = 2): ISeriesPrimitive {
  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        const scale = chart.timeScale();
        const range = scale.getVisibleLogicalRange();
        const extrema = range ? visibleExtrema(bars, range) : null;
        if (!extrema) return;

        context.font = '11px system-ui, sans-serif';
        context.textBaseline = 'middle';
        context.fillStyle = dark ? '#e2e8f0' : '#334155';
        context.strokeStyle = dark ? '#94a3b8' : '#64748b';
        context.lineWidth = 1;
        for (const [bar, price, title] of [
          [extrema.high, extrema.high.high, '高'],
          [extrema.low, extrema.low.low, '低'],
        ] as const) {
          const x = scale.timeToCoordinate(toTime(bar.date));
          const y = candles.priceToCoordinate(price);
          if (x == null || y == null) continue;

          const label = `${title} ${price.toFixed(precision)}`;
          const textWidth = context.measureText(label).width;
          const lineLength = 22;
          const labelGap = 4;
          const side = x + lineLength + labelGap + textWidth + 4 <= mediaSize.width ? 1 : -1;
          const end = x + side * lineLength;
          context.beginPath();
          context.moveTo(x, y);
          context.lineTo(end, y);
          context.stroke();
          context.textAlign = side > 0 ? 'left' : 'right';
          context.fillText(label, end + side * labelGap, Math.max(7, Math.min(mediaSize.height - 7, y)));
        }
      });
    },
  };
  const views = [{ zOrder: () => 'top' as const, renderer: () => renderer }];
  return { paneViews: () => views };
}
