import type { IChartApi, IPrimitivePaneRenderer, ISeriesPrimitive, Logical } from 'lightweight-charts';
import type { IndexBar } from '../../api/indexBoard';

/** Background bands follow the chart's logical scale while zooming or resizing. */
export function regimeBackground(chart: IChartApi, bars: IndexBar[], dark: boolean): ISeriesPrimitive {
  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        const scale = chart.timeScale();
        const visible = scale.getVisibleLogicalRange();
        if (!visible) return;
        for (let i = Math.max(0, Math.floor(visible.from)); i <= Math.min(bars.length - 1, Math.ceil(visible.to)); i++) {
          const kind = bars[i].regime;
          if (kind !== 0 && kind !== 1) continue;
          // Lightweight Charts maps non-integer logical indices to zero.
          const center = scale.logicalToCoordinate(i as Logical);
          const next = scale.logicalToCoordinate((i + 1) as Logical);
          if (center === null || next === null) continue;
          const width = Math.abs(next - center);
          const left = center - width / 2;
          context.fillStyle = kind === 1
            ? (dark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.07)')
            : (dark ? 'rgba(22,160,133,0.13)' : 'rgba(22,160,133,0.08)');
          context.fillRect(left, 0, Math.max(1, width + 0.5), mediaSize.height);
        }
      });
    },
  };
  const views = [{ zOrder: () => 'bottom' as const, renderer: () => renderer }];
  return { paneViews: () => views };
}
