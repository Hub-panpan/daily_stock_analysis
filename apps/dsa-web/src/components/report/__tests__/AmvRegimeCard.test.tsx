import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { indexBoardApi } from '../../../api/indexBoard';
import type { IndexHistory } from '../../../api/indexBoard';
import { AmvRegimeCard } from '../AmvRegimeCard';

vi.mock('../../../api/indexBoard', () => ({
  indexBoardApi: { history: vi.fn() },
}));

const makeHistory = (overrides: Partial<IndexHistory> = {}): IndexHistory => ({
  key: 'amv',
  name: '活跃市值',
  code: null,
  unit: '亿元',
  source: 'test',
  updated_at: null,
  coverage_start: '2026-11-01',
  coverage_end: '2026-12-31',
  latest: { date: '2026-12-31', open: 120000, high: 123000, low: 119000, close: 122625.6, volume: null },
  change_pct: 1.58,
  regime: {
    kind: 1,
    start: '2026-12-03',
    days: 20,
    as_of: '2026-12-31',
    thresholds: { long_daily: 0.04, long_2d: 0.04, short_daily: -0.023 },
  },
  data: Array.from({ length: 40 }, (_, index) => ({
    date: `2026-11-${String((index % 30) + 1).padStart(2, '0')}`,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: null,
    regime: index < 10 ? 0 : 1,
  })),
  ...overrides,
});

describe('AmvRegimeCard', () => {
  it('shows the bullish regime, value and threshold scale', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory());
    render(<AmvRegimeCard language="zh" />);

    expect(await screen.findByText('多头区间')).toBeInTheDocument();
    expect(screen.getByText('多头区间').closest('span')).toHaveClass('w-full');
    expect(screen.getByText('122,625.60')).toBeInTheDocument();
    expect(screen.getAllByText('+1.58%').length).toBeGreaterThan(0);
    expect(screen.getByText('第 20 个数据日')).toBeInTheDocument();
    expect(screen.getByText('起于 12-03')).toBeInTheDocument();
    expect(screen.getByText('起于 12-03').closest('span')).toHaveTextContent('2026-12-31');
    expect(screen.getByText('近 40 个交易日多空区间')).toBeInTheDocument();
    expect(screen.getByText('转空 ≤ -2.3%')).toBeInTheDocument();
    expect(screen.getByText('转多 ≥ +4.0%')).toBeInTheDocument();
    expect(screen.getByText('两日合计 ≥ +4.0% 亦转多')).toBeInTheDocument();
    expect(indexBoardApi.history).toHaveBeenCalledWith('amv', 'daily', '1y', expect.any(AbortSignal), null);
  });

  it('shows the bearish regime and stale hint', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory({
      coverage_end: '2026-12-30',
      is_stale: true,
      change_pct: -3.1,
      regime: {
        kind: 0,
        start: '2026-12-01',
        days: 4,
        as_of: '2026-12-30',
        thresholds: { long_daily: 0.04, long_2d: 0.04, short_daily: -0.023 },
      },
    }));
    render(<AmvRegimeCard language="zh" />);

    expect(await screen.findByText('空头区间')).toBeInTheDocument();
    expect(screen.getAllByText('-3.10%').length).toBeGreaterThan(0);
    expect(screen.getByText('数据截至 12-30，待更新')).toBeInTheDocument();
  });

  it('keeps the value but marks the regime as missing when no intervals were imported', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory({
      regime: null,
      data: Array.from({ length: 40 }, () => ({
        date: '2026-12-31', open: 100, high: 101, low: 99, close: 100, volume: null, regime: null,
      })),
    }));
    render(<AmvRegimeCard language="zh" />);

    expect(await screen.findByText('多空状态待导入')).toBeInTheDocument();
    expect(screen.getByText('122,625.60')).toBeInTheDocument();
    expect(screen.queryByText(/交易日多空区间/)).not.toBeInTheDocument();
    expect(screen.queryByText(/相对阈值/)).not.toBeInTheDocument();
  });

  it('shows an error with retry when the request fails', async () => {
    vi.mocked(indexBoardApi.history)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(makeHistory());
    render(<AmvRegimeCard language="zh" />);

    expect(await screen.findByText('活跃市值数据读取失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('多头区间')).toBeInTheDocument();
  });

  it('replays the regime as of the analysis time instead of the latest data', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory({
      coverage_end: '2026-12-31',
      is_stale: true,
    }));
    render(<AmvRegimeCard language="zh" asOf="2027-01-01T16:37:00+08:00" />);

    expect(await screen.findByText('多头区间')).toBeInTheDocument();
    expect(indexBoardApi.history).toHaveBeenCalledWith('amv', 'daily', '1y', expect.any(AbortSignal), '2027-01-01');
    expect(screen.queryByText(/待更新/)).not.toBeInTheDocument();
  });

  it('falls back to the latest data when the report has no analysis time', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory());
    render(<AmvRegimeCard language="zh" asOf="" />);

    expect(await screen.findByText('多头区间')).toBeInTheDocument();
    expect(indexBoardApi.history).toHaveBeenCalledWith('amv', 'daily', '1y', expect.any(AbortSignal), null);
  });

  it('delays the layout skeleton so fast responses do not flash', () => {
    vi.useFakeTimers();
    vi.mocked(indexBoardApi.history).mockReturnValue(new Promise(() => {}));
    render(<AmvRegimeCard language="zh" />);

    const skeleton = screen.getByTestId('amv-skeleton');
    expect(skeleton).toHaveClass('opacity-0');
    expect(skeleton.querySelectorAll('span.amv-skeleton-pulse')).toHaveLength(40);
    expect(skeleton.querySelector('.amv-skeleton-sweep')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(skeleton).toHaveClass('opacity-100');
    vi.useRealTimers();
  });

  it('fades the loaded card in once and removes the skeleton', async () => {
    vi.mocked(indexBoardApi.history).mockResolvedValue(makeHistory());
    render(<AmvRegimeCard language="zh" />);

    const value = await screen.findByText('122,625.60');
    expect(value.closest('.amv-card-enter')).not.toBeNull();
    expect(screen.queryByTestId('amv-skeleton')).not.toBeInTheDocument();
  });
});
