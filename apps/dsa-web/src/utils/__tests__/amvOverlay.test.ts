import { describe, expect, it } from 'vitest';
import type { IndexBar } from '../../api/indexBoard';
import { alignAmvBars, formatAmv, mergeAmvRegime } from '../amvOverlay';

const bar = (date: string, close = 10): IndexBar => ({ date, open: close, high: close, low: close, close, volume: 100 });

describe('mergeAmvRegime', () => {
  it('maps AMV regime onto stock bars by date', () => {
    const bars = [bar('2026-11-26'), bar('2026-11-27')];
    const amv = [{ ...bar('2026-11-26', 127030), regime: 0 as const }, { ...bar('2026-11-27', 141398), regime: 1 as const }];
    const merged = mergeAmvRegime(bars, amv);
    expect(merged[0].regime).toBe(0);
    expect(merged[1].regime).toBe(1);
  });

  it('keeps regime null for dates missing from AMV data (suspension days)', () => {
    const bars = [bar('2026-11-25'), bar('2026-11-26')];
    const amv = [{ ...bar('2026-11-27', 141398), regime: 1 as const }];
    const merged = mergeAmvRegime(bars, amv);
    expect(merged[0].regime).toBeNull();
    expect(merged[1].regime).toBeNull();
  });

  it('returns original bars when AMV data is empty', () => {
    const bars = [bar('2026-11-26'), bar('2026-11-27')];
    expect(mergeAmvRegime(bars, [])).toEqual(bars);
    expect(mergeAmvRegime(bars, null)).toEqual(bars);
    expect(mergeAmvRegime(bars, undefined)).toEqual(bars);
  });
});

describe('formatAmv', () => {
  it('formats values above one trillion yuan', () => {
    expect(formatAmv(141398.4)).toBe('14.1万亿');
    expect(formatAmv(-102400)).toBe('-10.2万亿');
  });

  it('keeps smaller values in 亿', () => {
    expect(formatAmv(9876)).toBe('9876亿');
  });
});

describe('alignAmvBars', () => {
  const bars = [bar('2024-11-26'), bar('2024-11-27'), bar('2026-11-26'), bar('2026-11-27')];

  it('keeps only AMV points whose dates exist on the stock bars', () => {
    const amv = [
      bar('2021-11-25'), // AMV-only date (outside the requested window)
      bar('2024-11-26'), // stock date -> kept; the window length comes from the request
      bar('2025-06-01'), // AMV-only date (no matching stock bar)
      bar('2026-11-26'),
      bar('2026-11-27'),
      bar('2026-11-28'), // later than the latest stock bar
    ];
    expect(alignAmvBars(bars, amv).map(item => item.date)).toEqual(['2024-11-26', '2026-11-26', '2026-11-27']);
  });

  it('returns an empty array when either input is empty', () => {
    expect(alignAmvBars([], [bar('2026-11-27')])).toEqual([]);
    expect(alignAmvBars(bars, null)).toEqual([]);
    expect(alignAmvBars(bars, undefined)).toEqual([]);
    expect(alignAmvBars(bars, [])).toEqual([]);
  });
});
