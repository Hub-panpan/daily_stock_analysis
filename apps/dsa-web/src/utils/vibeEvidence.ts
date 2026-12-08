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
export interface Evidence {
  id: string;
  symbol: string;
  market: string;
  field: string;
  value: number | string | null;
  unit: string;
  currency: string;
  period: string;
  as_of: string;
  source: string;
  endpoint: string;
  fetched_at: string;
  adjustment: string;
  raw_ref: string | null;
  note?: string;
  record_key?: string;
}

export interface Envelope {
  script: string;
  symbol: string;
  market: string;
  /** ok / partial / failed —— **partial 不是失败**,是"拿到一部分",要照实用而不是当空 */
  status: string;
  fetched_at: string;
  primary_source: string | null;
  used_sources: string[];
  evidence: Evidence[];
  extra?: Record<string, unknown>;
  errors: unknown[];
  missing: unknown[];
}

export interface FetchResult {
  envelope: Envelope;
  duration_ms: number;
  cached: boolean;
  fetched_at: string;
}


export interface PageBlock {
  id: string;
  title: string;
  /** 取数层写的读法护栏（"此源只给当日""是市场叙事不是核验过的因果"…），照抄不改写 */
  note: string | null;
  /**
   * 🔴 **精确联合,不许再混进 `| string`** —— 混了以后整个联合塌成 `string`,
   *    编译器一点检查都做不了:曾因此写出 `b.status === "failed"` 这种
   *    **永远不匹配**的缺口保护(那时后端只产出 "ok" | "missing"),
   *    看着在保护用户,其实一条都没拦住,而 tsc 全绿。
   */
  status: "ok" | "partial" | "failed" | "missing";
  fetched_at: string | null;
  cached?: boolean;
  envelope: { status?: string; evidence?: unknown[]; extra?: Record<string, unknown>; degraded?: string } & Record<string, unknown>;
  /** 主源取数直接抛错(missing)时的原因 */
  error?: string;
  /**
   * 主源没取到、换了**备用来源**:note 是备源的口径说明(和主源不是一个口径,要跟数字一起显示);
   * 主源的状态与原因一并给出。块数据是备源的。
   */
  via_fallback?: { note: string; primary_status: "failed" | "missing"; primary_error?: string };
  /** 备源也没取到时的原因(此时块仍是主源的失败状态) */
  fallback_error?: string;
}

/**
 * 这一屏该看哪一天，以及为什么。
 * 🔴 由 Core 统一算：盘中看进行时、收盘后看今天、非交易日回退到上一个交易日。
 *    页面各自判断的话，同一屏里不同块会落在不同日期上（实测发生过）。
 */
export interface PageContext {
  last_trading_day: string;
  previous_trading_day: string;
  is_today_trading_day: boolean;
  session_phase: string;
  review_date?: string;
  review_reason?: string;
  intraday?: boolean;
  /** 这一屏是不是在看今天的进行时(盘中且要了 mode=live) */
  live?: boolean;
  /** 现在能不能切到「今天·盘中」(只有盘中为真) */
  live_available?: boolean;
  /**
   * 只给当天的源(涨跌分布 / 板块资金 / 成交额榜)和本页业务日是不是同一天。
   * 为假时(盘中看上一个交易日)那几块是**今天此刻**的快照,要在界面上标出来。
   */
  realtime_matches_review_day?: boolean;
}

export interface PageResult {
  query: string;
  title: string;
  intent: string;
  context: PageContext;
  blocks: PageBlock[];
  oldest_fetched_at: string | null;
  /** 这一屏里的数据来自不同业务日 —— 要在界面上说出来，不能让用户以为是同一天的 */
  mixed_ages: boolean;
}


export function periodKey(period: string | undefined): string {
  return (period ?? "").replace(/\d+/g, (d) => d.padStart(8, "0"));
}

export interface Row {
  key: string;
  note: string;
  fields: Record<string, Evidence | undefined>;
}

/**
 * 取数层是**长表**:同一个信封里 N 个 record_key × M 个 field 平铺成一串证据。
 * 页面要的是"一行一个对象",所以统一透视一次 —— 每处各写一遍分组逻辑,迟早写出不一样的口径。
 */
export function rows(env: Envelope | undefined): Row[] {
  const byKey = new Map<string, Row>();
  for (const e of env?.evidence ?? []) {
    if (!e.record_key) continue; // 没有 record_key 的是整体指标,单独取
    let r = byKey.get(e.record_key);
    if (!r) {
      r = { key: e.record_key, note: e.note ?? "", fields: {} };
      byKey.set(e.record_key, r);
    }
    /**
     * 同一个 key+field 出现多条(多个报告期 / 修订版)时:**取资料期最新的那条**。
     * 🔴 原来是"保留第一条",等于把口径押在后端的返回顺序上 ——
     *    上游哪天改了排序,页面就会从最新一期悄悄切到旧一期,数字全变但不报错。
     *    "最新" 是个确定性规则,不依赖顺序。
     */
    const prev = r.fields[e.field];
    if (!prev || periodKey(e.period) > periodKey(prev.period)) r.fields[e.field] = e;
    if (!r.note && e.note) r.note = e.note;
  }
  return [...byKey.values()];
}

/**
 * 整体指标。优先取"没有 record_key 的那一条";
 *
 * 🔴 **单标的端点会把代码写进 record_key**(`tx_quote` 的每条都是 `record_key: "300308"`),
 *    只认"没有 record_key"会一条都找不到 —— 而 `num()` 把找不到读成 null、页面再兜底成 0,
 *    表现是**现价 / PE / 市值全是 0**,不报错、不空白,看着像"这只股票就是 0"。
 *    ⇒ 整份信封只有一个 record_key 时(即它本来就只讲一个标的),取那一条。
 *    多个 record_key 时**不猜**,返回 undefined —— 那种信封本来就该用 rows() 读。
 */
export function scalar(env: Envelope | undefined, field: string): Evidence | undefined {
  const hit = env?.evidence.find((e) => e.field === field && !e.record_key);
  if (hit) return hit;
  const keys = new Set((env?.evidence ?? []).map((e) => e.record_key).filter(Boolean));
  if (keys.size !== 1) return undefined;
  return env?.evidence.find((e) => e.field === field);
}

/**
 * 取数值。**取不到给 null 不给 0** —— 0 会被读成"确实是零",而真相是"没有"。
 *
 * 🔴 空字符串必须先挡掉:`Number("")` 与 `Number("   ")` 都等于 **0**,
 *    且 `Number.isFinite(0)` 为真 ⇒ 上游用 "" 表达"这个字段没有"时,
 *    这里会一路放行成 0,现价 / 市值 / PE 全变成 0,**而这个函数的注释还写着给 null**。
 *    (这正是本层反复出现的那一类:不报错、不空白、值是错的。)
 */
export function num(e: Evidence | undefined): number | null {
  if (!e || e.value === null) return null;
  if (typeof e.value === "string" && e.value.trim() === "") return null;
  const n = typeof e.value === "number" ? e.value : Number(e.value);
  return Number.isFinite(n) ? n : null;
}

export function str(e: Evidence | undefined): string {
  return e && e.value !== null ? String(e.value) : "";
}
