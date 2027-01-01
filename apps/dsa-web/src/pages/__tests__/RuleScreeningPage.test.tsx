import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analysisApi } from '../../api/analysis';
import RuleScreeningPage from '../RuleScreeningPage';

const { apiGet, apiPost, apiDelete } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));

vi.mock('../../api/analysis', () => ({ analysisApi: { analyzeAsync: vi.fn() }, DuplicateTaskError: class extends Error {} }));
vi.mock('../../stores/stockPoolStore', () => ({ useStockPoolStore: { getState: () => ({ notify: true }) } }));

vi.mock('../../api', () => ({
  default: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
}));

vi.mock('../../hooks/useStockIndex', () => ({
  useStockIndex: () => ({ index: [] }),
}));

vi.mock('../../components/common', () => ({
  ConfirmDialog: ({ isOpen, title, message, onConfirm, onCancel }: {
    isOpen: boolean; title: string; message: string;
    onConfirm: () => void; onCancel: () => void;
  }) => isOpen ? (
    <div role="dialog" aria-label={title}>
      <span>{message}</span>
      <button onClick={onConfirm}>确认删除</button>
      <button onClick={onCancel}>取消</button>
    </div>
  ) : null,
}));

const runs = [
  { run_id: 'run-1', created_at: '2026-11-29T16:49:00Z', candidate_count: 0 },
  { run_id: 'run-2', created_at: '2026-11-28T13:24:00', as_of: '2026-11-25', candidate_count: 237 },
];

function resultFor(runId: string) {
  return {
    run_id: runId, as_of: '2026-11-28', scope: 'watchlist', match: 'any', rules: ['b1'],
    total: 1, evaluated: 1, no_quote: 0, insufficient: 0, failed: 0, candidate_count: 1,
    results: [{ code: '600519', close: 1688, change: 1.2, rules: ['b1'] }],
  };
}

function NavigationState() {
  const location = useLocation();
  return <output data-testid="navigation">{JSON.stringify([location.pathname, location.state])}</output>;
}

describe('RuleScreeningPage', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
    sessionStorage.clear();
    apiGet.mockImplementation((url: string) => {
      if (url === '/api/v1/screening/rules') {
        return Promise.resolve({ data: { latest_session: '2026-11-28', rules: { b1: '规则B1' } } });
      }
      if (url === '/api/v1/screening/rules/history') {
        return Promise.resolve({ data: { runs } });
      }
      if (url.startsWith('/api/v1/screening/rules/history/')) {
        return Promise.resolve({ data: resultFor(url.split('/').pop() ?? 'run-1') });
      }
      if (url.includes('/stocks/diagnosis/')) return Promise.resolve({ data: { bars: [], rules: [] } });
      return Promise.resolve({ data: {} });
    });
  });

  async function openHistorySection() {
    render(<MemoryRouter initialEntries={["/screening"]}><NavigationState /><RuleScreeningPage /></MemoryRouter>);
    // 战法筛选历史默认展开，无需点击。
    await screen.findByRole('checkbox', { name: '全选历史' });
  }

  it('shows the run time and the saved screening date separately', async () => {
    await openHistorySection();
    const row = screen.getByLabelText('打开 2026-11-28 21:24');
    expect(row).toHaveTextContent('2026-11-28 21:24');
    expect(row).toHaveTextContent('2026-11-25');
    expect(row).toHaveTextContent('237 只');
  });

  it('saves the currently filtered rows in the displayed order', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url.includes('/stocks/diagnosis/')) return Promise.resolve({ data: { bars: [], rules: [] } });
      if (url.endsWith('/history/run-2')) {
        return Promise.resolve({ data: { ...resultFor('run-2'), results: [
          { code: '600519', close: 10, rules: ['b1'], total_mv: 100e8, turnover_rate: 1 },
          { code: '000001', close: 10, rules: ['b1', 'b2'], total_mv: 300e8, turnover_rate: 4 },
          { code: '000002', close: 10, rules: ['b1'], total_mv: 200e8, turnover_rate: 5 },
          { code: '000003', close: 10, rules: ['b1'], total_mv: 50e8, turnover_rate: 7 },
        ] } });
      }
      return Promise.resolve({ data: { runs, latest_session: '2026-11-28', rules: { b1: '规则B1' } } });
    });
    apiPost.mockResolvedValueOnce({ data: { added: [], grouped: [], preserved_groups: [] } });
    await openHistorySection();
    fireEvent.click(screen.getByLabelText('打开 2026-11-28 21:24'));
    const filters = await screen.findByRole('button', { name: '过滤' });
    expect(filters).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('结果下限（亿）')).toBeNull();
    fireEvent.click(filters);
    fireEvent.change(screen.getByLabelText('结果下限（亿）'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('最低换手率（%）'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'b2' }));
    expect(screen.getByText('候选 · 1/4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '规则B1' }));
    expect(screen.getByText('候选 · 2/4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '规则B1' }));
    expect(screen.getByText('候选 · 1/4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'b2' }));
    expect(screen.getByText('候选 · 2/4')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('排序指标'), { target: { value: 'turnover_rate' } });
    const candidates = within(screen.getByRole('complementary', { name: '候选名单' }));
    fireEvent.click(candidates.getByRole('button', { name: /000001/ }));
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stocks/diagnosis/000001',
      expect.objectContaining({ params: { period: 'daily', as_of: '2026-11-28' } }));
    fireEvent.click(screen.getByRole('button', { name: '上一只' }));
    expect(candidates.getByRole('button', { name: /000002/ })).toHaveAttribute('aria-pressed', 'true');
    expect(apiPost).not.toHaveBeenCalled();
    fireEvent.click(candidates.getByRole('button', { name: '批量保存' }));
    fireEvent.click(screen.getByRole('button', { name: '保存 2 只到自选池' }));
    expect(apiPost).toHaveBeenCalledWith('/api/v1/screening/runs/run-2/promote-watchlist',
      expect.objectContaining({ selected_codes: ['000002', '000001'] }));
    await screen.findByText(/^已保存到/);
  });

  it('adds and removes a candidate from the watchlist on explicit clicks', async () => {
    apiPost.mockResolvedValueOnce({ data: { stock_codes: ['600519'] } });
    apiPost.mockResolvedValueOnce({ data: { stock_codes: [] } });
    await openHistorySection();
    fireEvent.click(screen.getByLabelText('打开 2026-11-28 21:24'));
    const star = await screen.findByRole('button', { name: '加入自选' });
    expect(star.querySelector('svg')).toHaveAttribute('fill', 'none');
    fireEvent.click(star);

    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/api/v1/stocks/watchlist/add', { stock_code: '600519' });
    const saved = await screen.findByRole('button', { name: '移出自选' });
    expect(saved.querySelector('svg')).toHaveAttribute('fill', 'currentColor');
    fireEvent.click(saved);
    expect(apiPost).toHaveBeenLastCalledWith('/api/v1/stocks/watchlist/remove', { stock_code: '600519' });
    expect(await screen.findByRole('button', { name: '加入自选' })).toBeEnabled();
  });

  it('queues analysis without leaving the screening result', async () => {
    vi.mocked(analysisApi.analyzeAsync).mockResolvedValue({ taskId: 'task', status: 'pending', message: 'queued' });
    await openHistorySection();
    fireEvent.click(screen.getByLabelText('打开 2026-11-28 21:24'));
    fireEvent.click(await screen.findByRole('button', { name: '自动分析' }));
    await screen.findByText(/已提交分析/);
    expect(analysisApi.analyzeAsync).toHaveBeenCalledWith(expect.objectContaining({ stockCode: '600519', homeSingle: true }));
    expect(JSON.parse(screen.getByTestId('navigation').textContent!)).toEqual(['/screening', null]);
  });

  it('selects runs and deletes them with confirmation, then refreshes the list', async () => {
    await openHistorySection();

    fireEvent.click(screen.getByRole('checkbox', { name: '选择 2026-11-28 21:24' }));
    const deleteButton = screen.getByRole('button', { name: '删除选中（1）' });
    expect(deleteButton).toBeEnabled();
    fireEvent.click(deleteButton);

    expect(screen.getByRole('dialog', { name: '删除筛选历史' })).toBeInTheDocument();
    expect(screen.getByText(/确定删除选中的 1 条历史记录/)).toBeInTheDocument();

    apiDelete.mockResolvedValueOnce({ data: { deleted: 1 } });
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(apiDelete).toHaveBeenCalledWith('/api/v1/screening/rules/history', {
        data: { run_ids: ['run-2'] },
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('selects all runs and clears selection', async () => {
    await openHistorySection();

    const selectAll = screen.getByRole('checkbox', { name: '全选历史' });
    fireEvent.click(selectAll);
    expect(screen.getByRole('button', { name: '删除选中（2）' })).toBeEnabled();

    fireEvent.click(selectAll);
    expect(screen.getByRole('button', { name: '删除选中（0）' })).toBeDisabled();
    expect(apiDelete).not.toHaveBeenCalled();
  });

  it('opens with the history tab expanded and never restores a previous result', async () => {
    sessionStorage.setItem('dsa-rule-screening-result', 'run-2');
    render(<MemoryRouter initialEntries={["/screening"]}><RuleScreeningPage /></MemoryRouter>);
    await screen.findByRole('checkbox', { name: '全选历史' });
    expect(screen.queryByText('筛选结果')).not.toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalledWith('/api/v1/screening/rules/history/run-2', expect.anything());
  });

  it('clears the currently viewed result when its run is deleted', async () => {
    await openHistorySection();

    fireEvent.click(screen.getByLabelText('打开 2026-11-28 21:24'));
    await screen.findByText('筛选结果');

    fireEvent.click(screen.getByRole('button', { name: '战法筛选历史' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 2026-11-28 21:24' }));
    fireEvent.click(screen.getByRole('button', { name: '删除选中（1）' }));
    apiDelete.mockResolvedValueOnce({ data: { deleted: 1 } });
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(screen.queryByText('筛选结果')).not.toBeInTheDocument());
  });

  it('shows an error and keeps the dialog open when deletion fails', async () => {
    await openHistorySection();

    fireEvent.click(screen.getByRole('checkbox', { name: '选择 2026-11-30 00:49' }));
    fireEvent.click(screen.getByRole('button', { name: '删除选中（1）' }));
    apiDelete.mockRejectedValueOnce(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(await screen.findByText('删除失败，请稍后重试。')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('pages history 12 rows at a time using server-side offsets', async () => {
    const allRuns = Array.from({ length: 15 }, (_, index) => ({
      run_id: `run-${index}`, created_at: `2026-11-${String(30 - index).padStart(2, '0')}T00:00:00Z`,
      as_of: '2026-11-28', candidate_count: index,
    }));
    apiGet.mockImplementation((url: string, config?: { params?: { offset?: number; limit?: number } }) => {
      if (url === '/api/v1/screening/rules') {
        return Promise.resolve({ data: { latest_session: '2026-11-28', rules: { b1: '规则B1' } } });
      }
      if (url === '/api/v1/screening/rules/history') {
        const offset = config?.params?.offset ?? 0;
        return Promise.resolve({ data: {
          runs: allRuns.slice(offset, offset + (config?.params?.limit ?? 12)),
          total: allRuns.length, limit: 12, offset,
        } });
      }
      if (url.startsWith('/api/v1/screening/rules/history/')) {
        return Promise.resolve({ data: resultFor(url.split('/').pop() ?? 'run-1') });
      }
      return Promise.resolve({ data: {} });
    });

    render(<MemoryRouter initialEntries={["/screening"]}><RuleScreeningPage /></MemoryRouter>);
    const history = await screen.findByLabelText('筛选历史记录');
    expect(within(history).getAllByRole('row')).toHaveLength(13);
    expect(screen.getByText('共 15 条 · 第 1 / 2 页')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/api/v1/screening/rules/history', expect.objectContaining({
      params: { limit: 12, offset: 0 },
    }));

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('共 15 条 · 第 2 / 2 页')).toBeInTheDocument();
    expect(within(history).getAllByRole('row')).toHaveLength(4);
    expect(apiGet).toHaveBeenCalledWith('/api/v1/screening/rules/history', expect.objectContaining({
      params: { limit: 12, offset: 12 },
    }));
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(await screen.findByText('共 15 条 · 第 1 / 2 页')).toBeInTheDocument();
  });
});
