import type { IndexBar } from '../api/indexBoard';

/** Map AMV regime values onto stock bars by date; unmatched bars keep 0/1 regime from AMV only. */
export function mergeAmvRegime(bars: readonly IndexBar[], amvBars: readonly IndexBar[] | null | undefined): IndexBar[] {
  if (!amvBars?.length) return [...bars];
  const regimeByDate = new Map(amvBars.map(bar => [bar.date, bar.regime ?? null]));
  return bars.map(bar => ({ ...bar, regime: regimeByDate.get(bar.date) ?? null }));
}

/** Format AMV values (unit: 亿元) for the chart axis and info bar. */
export function formatAmv(value: number): string {
  if (Math.abs(value) >= 10000) return `${(value / 10000).toFixed(1)}万亿`;
  return `${value.toFixed(0)}亿`;
}

/**
 * Keep only AMV points whose dates exist on the stock bars.
 *
 * All series share one logical time scale, so an AMV point outside the stock
 * bars extends the axis and shifts the visible window away from the latest bar.
 * The requested AMV window (two years in the watchlist) already limits the
 * range; this alignment keeps the rightmost bar on the latest trading day.
 */
export function alignAmvBars(
  bars: readonly IndexBar[],
  amvBars: readonly IndexBar[] | null | undefined,
): IndexBar[] {
  if (!bars.length || !amvBars?.length) return [];
  const stockDates = new Set(bars.map(bar => bar.date));
  return amvBars.filter(bar => stockDates.has(bar.date));
}
