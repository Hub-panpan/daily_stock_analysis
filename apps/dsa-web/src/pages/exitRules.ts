export type ExitConfig = {
  trigger: keyof typeof triggers;
  stop_loss_group?: number; stop_groups?: GroupJoins; reduction_groups?: GroupJoins;
  stop_loss: number | null; stop_join: Join; stop_lines: { line: keyof typeof lines; below: number; group?: number; ma_period?: number }[];
  take_profit: { gain: number; portion: number }[];
  reduction_join: Join;
  reductions: { kind: keyof typeof reductions; portion: number; after_profit: boolean; drawdown: number; group?: number; ma_period?: number; below?: number }[];
};
export const fields = 'rounded-md border border-border bg-surface px-2 py-1.5';
export const secondary = 'rounded-md border border-border px-3 py-1.5 hover:bg-hover disabled:opacity-50';
export const joins = { any: '任一条件（OR）', all: '全部条件（AND）' };
export const timing = { next_open: '次日开盘', close: '信号日收盘' };
export const triggers = { touch: '日内触及', close: '收盘判定' };
export const markets = { any: '不限市场环境', bull: '活跃市值多头', bear: '活跃市值空头' };
export const lines = { white: '白线', yellow: '黄线', ma10: 'MA10', ma20: 'MA20', ma60: 'MA60', ma: '自定义均线' };
export const reductions = { didi: '滴滴（收盘跌破前低）', brick_green: '红砖转绿', s1: 'S1（试验口径）', ...lines, profit_to_loss: '盈转亏', drawdown: '收盘回撤' };
export const operators = { gt: '大于', lt: '小于', gte: '大于等于', lte: '小于等于', cross_up: '上穿', cross_down: '下穿' };
export type Join = keyof typeof joins;
export type SellGroup = '0' | '1' | '2' | '3';
export type GroupJoins = Partial<Record<SellGroup, Join>>;
export const sellGroupOptions: Record<SellGroup, string> = { 0: '独立条件', 1: '条件组 1', 2: '条件组 2', 3: '条件组 3' };
export type B1Params = { j?: number | null; volume_ratio?: number | null; touch_white?: boolean; touch_yellow?: boolean };
export type Condition = { parameters?: B1Params | null; kind: 'rule' | 'indicator'; key: string; operator: keyof typeof operators; value: string | number };
export type Group = { join: Join; conditions: Condition[] };
export type Options = { rules: Record<string, string>; pending_rules: Record<string, string>; indicators: Record<string, string>; latest_session: string };
export type Config = ExitConfig & {
  codes: string[]; asset: 'stock' | 'etf'; start: string; end: string; market: keyof typeof markets;
  entry_join: Join; entry_groups: Group[]; entry: keyof typeof timing;
  max_hold: number | null; force_close: boolean; fee_bps: number;
};
export const pct = (value: number | null) => value === null ? '—' : `${value.toFixed(2)}%`;
export const replace = <T,>(rows: T[], index: number, value: T) => rows.map((row, i) => i === index ? value : row);
export const remove = <T,>(rows: T[], index: number) => rows.filter((_, i) => i !== index);

export function reasonLabel(reason: string) {
  const [type, detail] = reason.split(':');
  if (type === 'all' || type === 'after_profit') return `${reductions[detail as keyof typeof reductions] ?? detail}${type === 'after_profit' ? '（止盈后）' : ''}`;
  if (type === 'take_profit') return `第 ${detail} 档止盈`;
  return ({ end: '期末强平', max_hold: '持有上限', stop_loss: '止损' })[type] ?? reason;
}

export function exitSummary(config: ExitConfig) {
  const joinWith = (join: Join) => join === 'all' ? ' 且 ' : ' 或 ';
  const groupLabel = (group: number | undefined, groupJoins?: GroupJoins) => group
    ? `（组 ${group} · ${joinWith(groupJoins?.[String(group) as SellGroup] ?? 'all').trim()}）` : '';
  const lineName = (line: keyof typeof lines, period?: number) => line === 'ma' ? `MA${period ?? 20}` : lines[line];
  return [triggers[config.trigger], config.stop_loss && `止损 -${config.stop_loss}%${groupLabel(config.stop_loss_group, config.stop_groups)}`,
      ...config.stop_lines.map(item => `跌破${lineName(item.line, item.ma_period)} ${item.below}%${groupLabel(item.group, config.stop_groups)}`),
      (config.stop_lines.length > 0 && (config.stop_loss != null || config.stop_lines.length > 1)) && `止损整体${joinWith(config.stop_join).trim()}`,
      ...config.take_profit.map(item => `止盈 +${item.gain}% 卖 ${item.portion}%`),
      ...config.reductions.map(item => `${item.kind in lines ? `跌破${lineName(item.kind as keyof typeof lines, item.ma_period)} ${item.below ?? 0}%` : reductions[item.kind]}${item.kind === 'drawdown' ? ` ${item.drawdown}%` : ''}卖 ${item.portion}%（${item.after_profit ? '仅止盈后' : '全程'}）${groupLabel(item.group, config.reduction_groups)}`),
      config.reductions.length > 1 && `减仓整体${joinWith(config.reduction_join).trim()}`,
          ].filter(Boolean).join(' · ');
}

export type Plan = ExitConfig & { name: string };
export type Costs = { conservative: boolean; force_close: boolean; sell_bps: number | null; tax_bps: number; slip_bps: number };
export const baseline: Plan = {
  name: '固定持有', trigger: 'touch', stop_loss: null, stop_join: 'any', stop_lines: [],
  take_profit: [], reductions: [], reduction_join: 'any',
};
export const example: Plan = {
  ...baseline, name: '分批止盈', stop_loss: 5, take_profit: [{ gain: 10, portion: 50 }],
  reductions: [{ kind: 'drawdown', drawdown: 5, after_profit: true, portion: 100 }],
};
