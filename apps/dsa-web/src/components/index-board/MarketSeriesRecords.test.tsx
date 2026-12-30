import ImportLatest from './ImportLatest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MarketSeriesRecords from './MarketSeriesRecords';
import { indexBoardApi } from '../../api/indexBoard';
vi.mock('../../api/indexBoard', () => ({ indexBoardApi: { signals: vi.fn(), scanImports: vi.fn(), applyImport: vi.fn() } }));
describe('AMV latest import and signal ledger', () => {
  it('imports only the newest valid date in one click', async () => {
    vi.mocked(indexBoardApi.signals).mockResolvedValue([]);
    const file = { file: 'revision.json', sha256: 'a'.repeat(64), db_revision: 'b'.repeat(64), already_imported: false, new: 1, revised: 1, unchanged: 10, start: '2026-11-01', end: '2026-11-20', revised_start: '2026-11-19', revised_end: '2026-11-19', revisions: [{ date: '2026-11-19', changes: [{ field: 'close', previous: 100, incoming: 101 }] }] };
    vi.mocked(indexBoardApi.scanImports).mockResolvedValue([
      { ...file, end: '2026-11-19' }, file, { ...file, error: 'invalid', end: '2026-11-21' },
    ]);
    vi.mocked(indexBoardApi.applyImport).mockResolvedValue({ skipped: false, new: 1, revised: 1, signals: 3 });
    const imported = vi.fn();
    render(<ImportLatest current="2026-11-18" onImported={imported} />);
    fireEvent.click(screen.getByRole('button', { name: '检查导入' }));
    await waitFor(() => expect(indexBoardApi.applyImport).toHaveBeenCalledWith(file, true));
    expect(imported).toHaveBeenCalledOnce();
    expect(screen.queryByText(file.file)).toBeNull();
    vi.mocked(indexBoardApi.scanImports).mockResolvedValue([{ ...file, already_imported: true }]);
    render(<ImportLatest current={file.end} onImported={imported} />);
    fireEvent.click(screen.getAllByRole('button', { name: '检查导入' })[1]);
    await screen.findByText(/已是最新/);
    expect(indexBoardApi.applyImport).toHaveBeenCalledOnce();
  });
  it('uses creation time for same-day corrections even when filenames sort differently', async () => {
    const latest = {
      file: 'a.json', created_at: 200, end: '2026-11-20', start: '2026-11-01',
      new: 0, revised: 1, unchanged: 10, revisions: [], already_imported: false,
      sha256: 'a'.repeat(64), db_revision: 'b'.repeat(64),
    };
    vi.mocked(indexBoardApi.scanImports).mockResolvedValue([
      { ...latest, file: 'z.json', created_at: 100 }, latest,
      { ...latest, end: '2026-11-19', created_at: 300 },
    ]);
    vi.mocked(indexBoardApi.applyImport).mockResolvedValue({ skipped: false, new: 0, revised: 1, signals: 2 });
    render(<ImportLatest current={latest.end} onImported={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '检查导入' }));
    await waitFor(() => expect(indexBoardApi.applyImport).toHaveBeenLastCalledWith(latest, true));
  });
  it('locates a selected historical signal in the chart', async () => {
    const signal = { date: '2026-11-06', label: '转空头', signal_type: 'regime_short', period: 'daily' as const, origin: 'historical', values: { close: 100, white: 101, yellow: 102, brick: 10, period_end: '2026-11-06' } };
    vi.mocked(indexBoardApi.signals).mockResolvedValue([signal]);
    const focus = vi.fn();
    render(<MarketSeriesRecords period="daily" revision={0} onFocus={focus} />);
    await screen.findByText('历史回算');
    fireEvent.click(screen.getByRole('button', { name: '定位' }));
    expect(focus).toHaveBeenCalledWith(signal);
  });
});
