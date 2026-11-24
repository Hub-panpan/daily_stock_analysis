import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MarketSeriesRecords from './MarketSeriesRecords';
import { indexBoardApi } from '../../api/indexBoard';
vi.mock('../../api/indexBoard', () => ({ indexBoardApi: { signals: vi.fn(), scanImports: vi.fn(), applyImport: vi.fn() } }));
describe('AMV import preview and signal ledger', () => {
  it('previews historical revisions before explicitly applying them', async () => {
    vi.mocked(indexBoardApi.signals).mockResolvedValue([]);
    const file = { file: 'revision.json', sha256: 'a'.repeat(64), db_revision: 'b'.repeat(64), already_imported: false, new: 1, revised: 1, unchanged: 10, start: '2026-11-01', end: '2026-11-20', revised_start: '2026-11-19', revised_end: '2026-11-19', revisions: [{ date: '2026-11-19', changes: [{ field: 'close', previous: 100, incoming: 101 }] }] };
    vi.mocked(indexBoardApi.scanImports).mockResolvedValue([file]);
    vi.mocked(indexBoardApi.applyImport).mockResolvedValue({ skipped: false, new: 1, revised: 1, signals: 3 });
    const imported = vi.fn();
    render(<MarketSeriesRecords period="daily" revision={0} onImported={imported} onFocus={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '检查导入文件' }));
    await screen.findByText('revision.json');
    expect(indexBoardApi.applyImport).not.toHaveBeenCalled();
    expect(screen.getByText(/close 100 → 101/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认导入并修订历史' }));
    await waitFor(() => expect(indexBoardApi.applyImport).toHaveBeenCalledWith(file, true));
    expect(imported).toHaveBeenCalledOnce();
  });
  it('locates a selected historical signal in the chart', async () => {
    const signal = { date: '2026-11-06', label: '转空头', signal_type: 'regime_short', period: 'daily' as const, origin: 'historical', values: { close: 100, white: 101, yellow: 102, brick: 10, period_end: '2026-11-06' } };
    vi.mocked(indexBoardApi.signals).mockResolvedValue([signal]);
    const focus = vi.fn();
    render(<MarketSeriesRecords period="daily" revision={0} onImported={vi.fn()} onFocus={focus} />);
    await screen.findByText('历史回算');
    fireEvent.click(screen.getByRole('button', { name: '定位' }));
    expect(focus).toHaveBeenCalledWith(signal);
  });
});
