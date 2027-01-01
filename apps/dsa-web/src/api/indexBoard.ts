import apiClient from './index';

export type IndexKey = 'sh' | 'sz' | 'star50' | 'growth' | 'amv';
export type Period = 'daily' | 'weekly' | 'monthly';
export type WindowRange = '1y' | '2y' | '5y' | 'all';
export interface IndexBar { date: string; open: number; high: number; low: number; close: number; volume: number | null; regime?: 0 | 1 | null; period_end?: string }
export interface SeriesIndicator {
  date: string; white: number; yellow: number | null; brick: number;
  brick_previous: number | null; brick_direction: number; brick_blue: boolean;
}
export interface RegimeSummary {
  kind: 0 | 1; start: string; days: number; as_of: string;
  thresholds: { long_daily: number; long_2d: number; short_daily: number };
}
export type SubIndicator = 'volume' | 'macd' | 'kdj' | 'brick';
export type TradeSignalReason = 'daily_drop' | 'below_ma10' | 'daily_rise' | 'two_day_rise';
export interface IndexHistory {
  auto_update_enabled?: boolean; is_stale?: boolean; is_partial?: boolean; completed_target?: string;
  key: IndexKey; name: string; code: string | null; unit: string; source: string | null;
  updated_at: string | null; coverage_start: string | null; coverage_end: string | null;
  indicators?: SeriesIndicator[]; regime?: RegimeSummary | null; regime_turns?: { date: string; kind: 0 | 1 }[];
  trade_signals?: { date: string; kind: 0 | 1; reasons: TradeSignalReason[] }[];
  latest: IndexBar | null; change_pct: number | null; data: IndexBar[];
}
export interface SeriesSignal {
  date: string; period: Period; signal_type: string; label: string; origin: string;
  values: { close: number; white: number; yellow: number | null; brick: number; period_end: string };
}
export interface ImportPreview {
  file: string; created_at?: number; regime_changed?: boolean; sha256: string; db_revision: string; already_imported: boolean; error?: string;
  new: number; revised: number; unchanged: number; start: string; end: string;
  revised_start?: string; revised_end?: string;
  revisions: { date: string; changes: { field: string; previous: number | null; incoming: number | null }[] }[];
}
export const indexBoardApi = {
  async signals(period: Period, signal_type = '', from_date = '', to_date = '') {
    return (await apiClient.get<{ items: SeriesSignal[] }>('/api/v1/index-board/signals', { params: { period, signal_type: signal_type || undefined, from_date: from_date || undefined, to_date: to_date || undefined, limit: 300 } })).data.items;
  },
  async scanImports() {
    return (await apiClient.get<{ items: ImportPreview[] }>('/api/v1/index-board/imports')).data.items;
  },
  async applyImport(file: ImportPreview, allow_revisions = false) {
    return (await apiClient.post('/api/v1/index-board/imports/apply', { file: file.file, sha256: file.sha256, db_revision: file.db_revision, allow_revisions }, { timeout: 120000 })).data as { skipped: boolean; new: number; revised: number; signals: number };
  },
  async history(key: IndexKey, period: Period, window: WindowRange, signal?: AbortSignal, asOf?: string | null) {
    return (await apiClient.get<IndexHistory>(`/api/v1/index-board/${key}`, { params: { period, window, as_of: asOf || undefined }, signal })).data;
  },
  async refresh(key: IndexKey, window: WindowRange, signal?: AbortSignal) {
    return apiClient.post(`/api/v1/index-board/${key}/refresh`, null, { params: { window }, timeout: 240000, signal });
  },
};
