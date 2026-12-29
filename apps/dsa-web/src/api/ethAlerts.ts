import api from './index';

export interface Plan {
  enabled: boolean; rule: string; confirm: string; hours: number; size: number;
  stop: number; target: number; activate: number; trail: number; days: number; fee: number;
}
export interface Settings {
  enabled: boolean; brief: boolean; time: string; signals: boolean; trades: boolean;
  watch: string[]; plans: Record<string, Plan>;
}
export interface PaperTrade {
  name: string; entered: number; entry: number; stop: number; due: number; plan: Plan;
  closed?: number; exit?: number; profit?: number; reason?: string;
}
export interface Monitor {
  active: boolean; feishu: boolean; settings: Settings; rules: string[]; trades: PaperTrade[];
  stats: Record<string, { count: number; win: number | null; profit: number; drawdown: number }>;
  state: {
    checked?: number; price?: number; error?: string; delivery?: { at: number; success: boolean; retry: boolean };
    open?: Record<string, PaperTrade>; pending?: Record<string, number>;
  };
}
const url = '/api/v1/alerts/eth';
export const ethAlerts = {
  read: (signal?: AbortSignal) => api.get<Monitor>(url, { signal }).then(r => r.data),
  save: (settings: Settings) => api.put<Monitor>(url, settings).then(r => r.data),
  preview: (settings: Settings) => api.post<{text: string}>(url + '/preview', settings).then(r => r.data.text),
};
export const stamp = (seconds?: number) => seconds ? new Date(seconds * 1000).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}) : '—';
export const confirmation = {direct: '日线直接入场', kdj: '4H KDJ 低位转头', brick: '4H 砖形图转红'} as const;
