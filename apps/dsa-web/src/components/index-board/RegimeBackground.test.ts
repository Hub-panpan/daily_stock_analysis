import { describe, expect, it, vi } from 'vitest';
import type { IChartApi, IPrimitivePaneRenderer } from 'lightweight-charts';
import { regimeBackground } from './RegimeBackground';
import type { IndexBar } from '../../api/indexBoard';

describe('regime background rendering', () => {
  it('draws full-width bands at integer logical coordinates and skips unknown states', () => {
    const logicalToCoordinate = vi.fn((index: number) => Number.isInteger(index) ? index * 10 + 5 : 0);
    const chart = { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 2 }), logicalToCoordinate }) } as unknown as IChartApi;
    const bars = [1, 0, null].map((regime, i) => ({ date: String(i), regime })) as IndexBar[];
    const primitive = regimeBackground(chart, bars, true);
    const renderer = primitive.paneViews!()[0].renderer()!;
    const fillRect = vi.fn();
    const context = { fillStyle: '', fillRect };
    const target = { useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: { width: 30, height: 200 } }) };
    renderer.draw(target as unknown as Parameters<IPrimitivePaneRenderer['draw']>[0]);
    expect(fillRect.mock.calls).toEqual([[0, 0, 10.5, 200], [10, 0, 10.5, 200]]);
    expect(logicalToCoordinate.mock.calls.every(([index]) => Number.isInteger(index))).toBe(true);
  });
});
