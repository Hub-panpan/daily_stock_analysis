import type { IndexBar } from '../../api/indexBoard';

export function movingAverage(bars: IndexBar[], period: number) {
  let sum = 0;
  return bars.flatMap((bar, i) => {
    sum += bar.close;
    if (i >= period) sum -= bars[i - period].close;
    return i >= period - 1 ? [{ time: bar.date, value: sum / period }] : [];
  });
}
export function macd(bars: IndexBar[]) {
  let fast = bars[0]?.close ?? 0; let slow = fast; let signal = 0;
  return bars.map((bar) => {
    fast += (bar.close - fast) * 2 / 13;
    slow += (bar.close - slow) * 2 / 27;
    const dif = fast - slow;
    signal += (dif - signal) * 2 / 10;
    return { time: bar.date, dif, dea: signal, histogram: (dif - signal) * 2 };
  });
}
export function kdj(bars: IndexBar[]) {
  let k = 50; let d = 50;
  return bars.map((bar, i) => {
    const recent = bars.slice(Math.max(0, i - 8), i + 1);
    const low = Math.min(...recent.map(b => b.low));
    const high = Math.max(...recent.map(b => b.high));
    const rsv = high === low ? 50 : (bar.close - low) / (high - low) * 100;
    k = k * 2 / 3 + rsv / 3;
    d = d * 2 / 3 + k / 3;
    return { time: bar.date, k, d, j: 3 * k - 2 * d };
  });
}
