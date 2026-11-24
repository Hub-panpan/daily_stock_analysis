import { describe, expect, it } from 'vitest';
import type { IndexBar } from '../../api/indexBoard';
import { priceGap, visibleExtrema } from './priceAnnotations';

const bar = (day: number, low: number, high: number): IndexBar => ({
  date: `2026-11-${day}`, open: low, close: high, low, high, volume: 100,
});

describe('price annotations', () => {
  const bars = [bar(16, 4, 8), bar(17, 9, 11), bar(18, 6, 7), bar(19, 7, 10)];

  it('finds both gap directions and excludes touching ranges', () => {
    expect(priceGap(bars[0], bars[1])).toEqual({ low: 8, high: 9, direction: 'up' });
    expect(priceGap(bars[1], bars[2])).toEqual({ low: 7, high: 9, direction: 'down' });
    expect(priceGap(bars[2], bars[3])).toBeNull();
  });

  it('uses only candles in the visible window', () => {
    expect(visibleExtrema(bars, { from: 0.5, to: 3.5 })).toEqual({ high: bars[1], low: bars[2] });
    expect(visibleExtrema(bars, { from: 5, to: 8 })).toBeNull();
  });
});
