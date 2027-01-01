import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import WatchlistPage from '../WatchlistPage';
import api from '../../api';
import { analysisApi } from '../../api/analysis';
import { systemConfigApi } from '../../api/systemConfig';
import { indexBoardApi } from '../../api/indexBoard';
import { useStockIndex } from '../../hooks/useStockIndex';

const { chartProps } = vi.hoisted(() => ({ chartProps: vi.fn() }));
vi.mock('../../components/index-board/IndexChart', () => ({ default: (props: unknown) => { chartProps(props); return <div data-testid="chart" />; } }));
vi.mock('../../api', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../../api/indexBoard', () => ({ indexBoardApi: { history: vi.fn(), refresh: vi.fn(), signals: vi.fn().mockResolvedValue([]), scanImports: vi.fn().mockResolvedValue([]), applyImport: vi.fn() } }));
vi.mock('../../api/systemConfig', () => ({ systemConfigApi: { addToWatchlist: vi.fn() } }));
vi.mock('../../api/analysis', () => ({ analysisApi: { analyzeAsync: vi.fn() }, DuplicateTaskError: class extends Error {} }));
vi.mock('../../stores/stockPoolStore', () => ({ useStockPoolStore: { getState: () => ({ notify: true }) } }));
vi.mock('../../hooks/useStockIndex', () => ({ useStockIndex: vi.fn(() => ({ index: [] })) }));

const observation = {
  code: '600519', name: '贵州茅台', group: '默认', note: '',
  reference_price: null, reference_date: null, days: 1, date: '2026-11-27',
  close: 1500, change: 1.2, performance: 2.5, stale: false,
  target: null, stop: null, alerts: [],
};
const detail = {
  ...observation,
  bars: [
    { date: '2026-11-26', open: 21, high: 22, low: 20.5, close: 21.5, volume: 100 },
    { date: '2026-11-27', open: 21.5, high: 22.5, low: 21, close: 22, volume: 120 },
  ],
  indicators: [],
};
const amvHistory = {
  key: 'amv', name: '活跃市值', unit: '亿元', latest: null, change_pct: null,
  data: [
    { date: '2026-11-26', open: 127, high: 128, low: 126, close: 127030, volume: null, regime: 0 as const },
    { date: '2026-11-27', open: 141, high: 142, low: 140, close: 141398, volume: null, regime: 1 as const },
  ],
};

function renderPage() {
  render(<MemoryRouter><WatchlistPage /></MemoryRouter>);
}

describe('watchlist amv overlay', () => {
  beforeEach(() => {
    chartProps.mockClear();
    vi.mocked(api.get).mockReset();
    vi.mocked(api.put).mockReset();
    vi.mocked(indexBoardApi.history).mockReset();
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/stocks/diagnosis/')) return { data: detail };
      if (url.includes('/watchlist/observations')) return { data: [observation] };
      throw new Error(`unexpected url: ${url}`);
    });
    vi.mocked(useStockIndex).mockReturnValue({ index: [] } as never);
  });

  it('analyzes in place and keeps the selected stock available to re-add', async () => {
    let saved = true;
    vi.mocked(api.get).mockImplementation(async (url: string) => ({
      data: url.includes('/stocks/diagnosis/') ? detail : saved ? [observation] : [],
    }));
    vi.mocked(api.post).mockImplementation(async (url: string) => {
      if (url.endsWith('/remove')) saved = false;
      return { data: {} };
    });
    vi.mocked(systemConfigApi.addToWatchlist).mockImplementation(async () => {
      saved = true;
      return [observation.code];
    });
    vi.mocked(analysisApi.analyzeAsync).mockResolvedValue({ taskId: 'task', status: 'pending', message: 'queued' });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '自动分析' }));
    await screen.findByText(/已提交分析/);
    expect(analysisApi.analyzeAsync).toHaveBeenCalledWith(expect.objectContaining({ stockCode: observation.code }));
    fireEvent.click(screen.getByRole('button', { name: '移出自选' }));
    fireEvent.click(await screen.findByRole('button', { name: '加入自选' }));
    expect(await screen.findByRole('button', { name: '移出自选' })).toBeEnabled();
    expect(systemConfigApi.addToWatchlist).toHaveBeenCalledWith(observation.code);
  });

  it('averages valid daily moves and since-added returns separately', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: [
      observation,
      { ...observation, code: '600801', change: -2, performance: null, alerts: ['stop'] },
      { ...observation, code: '600802', stale: true, change: 10, performance: 20 },
    ] });
    renderPage();
    const values = await screen.findByTitle('今日平均涨跌幅（2只） / 加入后平均收益率（1只）');
    expect(values).toHaveTextContent('-0.40%');
    expect(values).toHaveTextContent('+2.50%');
    expect(screen.getByTitle('提醒 1 只')).toBeInTheDocument();
  });

  it('joins the in-flight prefetch when switching to the next stock', async () => {
    const next = { ...observation, code: '600000', name: '浦发银行' };
    let resolveNext!: (value: { data: typeof detail }) => void;
    const nextResponse = new Promise<{ data: typeof detail }>(resolve => { resolveNext = resolve; });
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.endsWith('/diagnosis/600000')) return nextResponse;
      if (url.endsWith('/diagnosis/600519')) return { data: detail };
      if (url.includes('/watchlist/observations')) return { data: [observation, next] };
      throw new Error(`unexpected url: ${url}`);
    });
    const nextCalls = () => vi.mocked(api.get).mock.calls.filter(([url]) => url.endsWith('/diagnosis/600000'));

    renderPage();
    await screen.findByTestId('chart');
    await waitFor(() => expect(nextCalls()).toHaveLength(1));
    const list = screen.getByRole('list');
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ width: 220, top: 250 } as DOMRect);
    Object.defineProperty(list, 'clientHeight', { value: 140 });
    vi.spyOn(list.children[1], 'getBoundingClientRect').mockReturnValue({ top: 330, bottom: 410 } as DOMRect);
    fireEvent.click(screen.getAllByRole('button', { name: '下一只' })[0]);
    expect(list.scrollTop).toBe(20);
    expect(screen.getByText('正在读取本地 K 线…')).toBeInTheDocument();
    resolveNext({ data: { ...detail, ...next } });
    await screen.findByTestId('chart');
    expect(nextCalls()).toHaveLength(1);
  });

  it('does not fetch amv until an overlay toggle is on and merges regime into bars', async () => {
    renderPage();
    await screen.findByTestId('chart');
    expect(indexBoardApi.history).not.toHaveBeenCalled();
    expect(chartProps.mock.lastCall?.[0].regimes).toBe(false);
    expect(chartProps.mock.lastCall?.[0].bars[0].regime).toBeUndefined();

    fireEvent.click(screen.getByText('指标'));
    vi.mocked(indexBoardApi.history).mockResolvedValue(amvHistory as never);
    fireEvent.click(screen.getByRole('button', { name: /^多空背景/, hidden: true }));
    await waitFor(() => expect(chartProps.mock.lastCall?.[0].regimes).toBe(true));
    expect(indexBoardApi.history).toHaveBeenCalledWith('amv', 'daily', '2y', expect.any(AbortSignal));
    expect(chartProps.mock.lastCall?.[0].bars).toEqual([
      expect.objectContaining({ date: '2026-11-26', regime: 0 }),
      expect.objectContaining({ date: '2026-11-27', regime: 1 }),
    ]);
  });

  it('enabling amv line also enables the regime background', async () => {
    renderPage();
    await screen.findByTestId('chart');
    fireEvent.click(screen.getByText('指标'));
    vi.mocked(indexBoardApi.history).mockResolvedValue(amvHistory as never);
    fireEvent.click(screen.getByRole('button', { name: /^活跃市值/, hidden: true }));
    await waitFor(() => expect(chartProps.mock.lastCall?.[0].amvBars).toBeTruthy());
    expect(chartProps.mock.lastCall?.[0].regimes).toBe(true);
    expect(screen.getByRole('button', { name: /^多空背景/, hidden: true })).toHaveAttribute('aria-pressed', 'true');
    expect(chartProps.mock.lastCall?.[0].amvBars).toEqual(amvHistory.data);
  });

  it('clips the amv line to stock dates within the last two years', async () => {
    renderPage();
    await screen.findByTestId('chart');
    fireEvent.click(screen.getByText('指标'));
    vi.mocked(indexBoardApi.history).mockResolvedValue({
      ...amvHistory,
      data: [
        { ...amvHistory.data[0], date: '2021-11-25' },
        { ...amvHistory.data[0], date: '2025-06-01' },
        ...amvHistory.data,
      ],
    } as never);
    fireEvent.click(screen.getByRole('button', { name: /^活跃市值/, hidden: true }));
    await waitFor(() => expect(chartProps.mock.lastCall?.[0].amvBars).toBeTruthy());
    expect(chartProps.mock.lastCall?.[0].amvBars.map((item: { date: string }) => item.date))
      .toEqual(['2026-11-26', '2026-11-27']);
  });

  it('falls back silently when amv data cannot be loaded', async () => {
    renderPage();
    await screen.findByTestId('chart');
    fireEvent.click(screen.getByText('指标'));
    vi.mocked(indexBoardApi.history).mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: /^多空背景/, hidden: true }));
    await screen.findByTestId('chart');
    await waitFor(() => expect(screen.getAllByRole('status').some(node => node.textContent?.includes('活跃市值数据读取失败'))).toBe(true));
    expect(chartProps.mock.lastCall?.[0].regimes).toBe(false);
  });

  it('tags newly searched stocks with the 自由搜索 group', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} });
    vi.mocked(api.put).mockResolvedValue({ data: {} });
    vi.mocked(systemConfigApi.addToWatchlist).mockResolvedValue(['000001']);
    renderPage();
    const input = await screen.findByPlaceholderText('搜索代码或名称并加入');
    fireEvent.change(input, { target: { value: '000001' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(
      '/api/v1/stocks/watchlist/observations/000001',
      { group: '自由搜索', note: '', target: null, stop: null },
    ));
    await screen.findByText('标的已加入观察池。');
  });

  it('keeps the existing group when a watchlist stock is searched again', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} });
    vi.mocked(api.put).mockResolvedValue({ data: {} });
    vi.mocked(systemConfigApi.addToWatchlist).mockResolvedValue([observation.code]);
    renderPage();
    const input = await screen.findByPlaceholderText('搜索代码或名称并加入');
    fireEvent.change(input, { target: { value: observation.code } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(systemConfigApi.addToWatchlist).toHaveBeenCalledWith(observation.code));
    await screen.findByText('标的已加入观察池。');
    expect(api.put).not.toHaveBeenCalled();
  });
});
