import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import RuleCandidatePreview from '../../components/screening/RuleCandidatePreview';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../api', () => ({ default: { get } }));
vi.mock('../../components/index-board/IndexChart', () => ({
  default: ({ bars }: { bars: { close: number }[] }) => <div>价格 {bars[0].close}</div>,
}));

const preview = (code: string, nextCode?: string) =>
  <RuleCandidatePreview code={code} nextCode={nextCode} date="2026-12-11" hits={[]} />;
const quote = (close: number) => ({ data: { bars: [{ close }], rules: [], indicators: [] } });

it('reuses pending and cached quotes and isolates periods', async () => {
  let finish!: (result: ReturnType<typeof quote>) => void;
  get.mockReset().mockResolvedValueOnce(quote(10)).mockImplementationOnce(() => new Promise(resolve => {
    finish = resolve;
  })).mockResolvedValueOnce(quote(30));
  const { rerender } = render(preview('600519', '000001'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(get.mock.calls[1][0]).toContain('/diagnosis/000001');
  expect(screen.getByText('价格 10')).toBeInTheDocument();
  rerender(preview('000001'));
  expect(screen.queryByText('价格 10')).toBeNull();
  await act(async () => finish(quote(20)));
  expect(screen.getByText('价格 20')).toBeInTheDocument();
  rerender(preview('600519', '000001'));
  expect(screen.getByText('价格 10')).toBeInTheDocument();
  rerender(preview('000001'));
  expect(screen.getByText('价格 20')).toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('周K'));
  await screen.findByText('价格 30');
  expect(get.mock.calls[2][1].params.period).toBe('weekly');
});

it('cancels obsolete previews and retries failed prefetch on selection', async () => {
  get.mockReset().mockResolvedValueOnce(quote(10)).mockImplementationOnce(() => new Promise(() => {}))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(quote(40));
  const { rerender } = render(preview('600519', '000001'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => rerender(preview('600519', '000002')));
  expect(get.mock.calls[1][1].signal.aborted).toBe(true);
  expect(screen.getByText('价格 10')).toBeInTheDocument();
  rerender(preview('000002'));
  await screen.findByText('价格 40');
  expect(get).toHaveBeenCalledTimes(4);
});
