import { describe, expect, it } from 'vitest';
import { movingAverage, kdj, macd } from './indicators';
import type { IndexBar } from '../../api/indexBoard';
const bars = [1, 2, 3, 4, 5].map((close, i): IndexBar => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, open: close, high: close + 1, low: close - 1, close, volume: 100 }));
describe('index indicators', () => {
  it('does not fabricate MA values before warmup', () => {
    expect(movingAverage(bars, 3).map(b => b.value)).toEqual([2, 3, 4]);
    expect(movingAverage(bars, 10)).toEqual([]);
  });
  it('has zero MACD and neutral KDJ on a flat series', () => {
    const flat = bars.map(b => ({ ...b, open: 10, high: 10, low: 10, close: 10 }));
    expect(macd(flat).every(b => b.dif === 0 && b.dea === 0 && b.histogram === 0)).toBe(true);
    expect(kdj(flat).every(b => b.k === 50 && b.d === 50 && b.j === 50)).toBe(true);
  });
  it('calculates recursive MACD and KDJ from the provided bars', () => {
    const values = macd(bars);
    expect(values[1].dif).toBeCloseTo(2 / 13 - 2 / 27);
    expect(values[1].dea).toBeCloseTo(values[1].dif * 0.2);
    const stochastic = kdj(bars);
    expect(stochastic[1].k).toBeCloseTo(50 * 2 / 3 + 2 / 3 * 100 / 3);
  });
});
