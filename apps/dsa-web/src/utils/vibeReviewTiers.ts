/*
MIT License

Copyright (c) 2026 simonlin1212

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
/**
 * 涨停分档的界面数据(后端见 orchestrator/src/finance/review_tiers.ts)。
 * 复盘那天的涨停股按东财行业归类、和前两个交易日比,按只数分四档。档位是固定规则,不判断能不能持续。
 */
export type TierId = "mainline" | "today" | "scattered" | "single";

export interface TierStock {
  symbol: string; name: string; industry: string; boards: number | null; tags: string[];
  /** 首次封板时间 HH:MM:SS;后端按 连板数 → 首封早 → 代码 排好,每组第一只就是这组的最高板 */
  first_seal?: string | null;
}
export interface TierGroup {
  industry: string;
  tier: TierId;
  today: number;
  prev: [number | null, number | null];
  stocks: TierStock[];
  tags: { tag: string; count: number }[];
  note: string;
}
export interface ReviewTiersResult {
  date: string;
  prev_dates: [string | null, string | null];
  total: number | null;
  groups: TierGroup[];
  tiers: { id: TierId; label: string; rule: string; industries: number; stocks: number }[];
  fetched_at: string | null;
  cached: boolean;
  generated_at: string;
  gaps: string[];
  source: string;
}
