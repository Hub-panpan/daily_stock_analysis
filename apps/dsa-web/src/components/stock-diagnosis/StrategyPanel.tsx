import { Fragment, useState } from 'react';
import { ChevronRight } from 'lucide-react';

const ruleLabels = {
  matched: '匹配', unmatched: '未匹配', insufficient: '数据不足', unverified: '口径待核实',
};
const factorLabels = {
  passed: '通过', failed: '未通过', insufficient: '数据不足', disabled: '已停用', unverified: '口径待核实',
};

const statusColors = {
  positive: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200',
  negative: 'bg-red-100 text-red-900 dark:bg-red-500/20 dark:text-red-200',
  neutral: 'bg-hover text-secondary-text',
};
const pill = 'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold';
const ruleTone = {
  matched: 'border-emerald-500/30 bg-emerald-500/5',
  unmatched: 'border-red-500/30 bg-red-500/5',
  insufficient: 'border-border',
  unverified: 'border-border',
};

export type DiagnosisRule = {
  name: string;
  period: string;
  side?: 'long' | 'short';
  status: keyof typeof ruleLabels;
  factors: {
    name: string;
    actual: number | null;
    operator: string | null;
    threshold: number | null;
    status: keyof typeof factorLabels;
    reason: string | null;
    evidence?: string | null;
    top3_avg?: number;
    low3_avg?: number;
    window?: number;
  }[];
};

const format = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 4 });

export default function StrategyPanel({ rules, date, error, embedded = false }: { rules?: DiagnosisRule[]; date?: string | null; error: string; embedded?: boolean }) {
  const [filter, setFilter] = useState<'all' | DiagnosisRule['status']>('all');
  const visible = rules?.filter(rule => filter === 'all' || rule.status === filter).sort((left, right) => {
    if (left.side && right.side) return 0;
    const rank = { matched: 0, unmatched: 1, insufficient: 2, unverified: 3 };
    return rank[left.status] - rank[right.status];
  });
  return <section aria-label="战法诊断" className={`min-w-0 bg-card p-3 text-sm ${embedded ? '' : 'rounded-xl border border-border'}`}>
    <h2 className="font-semibold">战法诊断</h2>
    <p className="mt-1 text-xs text-secondary-text">{date ? `数据截至 ${date} · 本地规则校验` : '使用本地已完成行情'}</p>
    {rules ? <>
      <label className="mt-2 flex items-center justify-between gap-2">
        <span>结果筛选</span>
        <select className="rounded border border-border bg-card p-1" value={filter}
          onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">全部（{rules.length}）</option>
          {Object.entries(ruleLabels).map(([key, label]) => <option key={key} value={key}>
            {label}（{rules.filter(rule => rule.status === key).length}）
          </option>)}
        </select>
      </label>
      <div className="mt-2 space-y-1">
        {visible?.map((rule, index) => {
          const enabled = rule.factors.filter(factor => factor.status !== 'disabled');
          const passed = enabled.filter(factor => factor.status === 'passed').length;
          const failed = enabled.filter(factor => factor.status === 'failed').length;
          const pending = enabled.length - passed - failed;
          const countDescription = `通过 ${passed} 项 · 未通过 ${failed} 项 · 待确认 ${pending} 项`;
          return <Fragment key={rule.name}>
            {rule.side && rule.side !== visible[index - 1]?.side && (
              <h3 className={`pt-2 pb-1 text-xs font-semibold ${rule.side === 'long' ? 'text-amber-500' : 'text-emerald-500'}`}>
                {rule.side === 'long' ? '↑ 多头信号' : '↓ 空头信号'}
              </h3>
            )}
            <details className={`group/strategy rounded-md border ${ruleTone[rule.status]}`}>
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-2 focus-visible:outline focus-visible:outline-cyan [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-secondary-text group-open/strategy:rotate-90" />
              <span className="min-w-0 flex-1 font-medium"> {rule.side ? rule.name.replace(/^4H /, '').replace('KDJ转头', 'KDJ 低位向上拐头').replace('KDJ高位转头', 'KDJ 高位向下拐头') : rule.name}</span>
              <span className={`${pill} ${statusColors[rule.status === 'matched' ? 'positive' : rule.status === 'unmatched' ? 'negative' : 'neutral']}`}>
                {ruleLabels[rule.status]}
              </span>
              <span aria-label={countDescription}
                className="min-w-9 shrink-0 text-right text-xs font-semibold tabular-nums text-secondary-text">
                {passed}/{rule.side ? enabled.length : failed}
              </span>
            </summary>
            <ul className="space-y-2 border-t border-border p-2 text-xs">
              {rule.factors.map(factor => <li key={factor.name}>
                <div className="flex justify-between gap-2">
                  <span>{factor.name}</span>
                  <span className={`${pill} ${statusColors[factor.status === 'passed' ? 'positive' : factor.status === 'failed' ? 'negative' : 'neutral']}`}>
                    {factorLabels[factor.status]}
                  </span>
                </div>
                {(factor.actual != null || factor.threshold != null) && <p className="mt-0.5 tabular-nums text-secondary-text">
                  实测 {factor.actual == null ? '—' : format(factor.actual)}
                  {factor.operator && <> · 条件 {factor.operator} {factor.threshold == null ? '—' : format(factor.threshold)}</>}
                </p>}
                {factor.top3_avg != null && factor.low3_avg != null && <p className="mt-0.5 tabular-nums text-secondary-text">
                  最近 {factor.window} 根 · 最高三笔均量 {format(factor.top3_avg)} · 最低三笔均量 {format(factor.low3_avg)}
                </p>}
                {factor.evidence && <p className="mt-0.5 tabular-nums text-secondary-text">{factor.evidence}</p>}
                {factor.reason && <p className="mt-0.5 text-secondary-text">{factor.reason}</p>}
              </li>)}
            </ul>
          </details></Fragment>;
        })}
        {!visible?.length && <p className="text-xs text-secondary-text">无符合筛选的战法。</p>}
      </div>
    </> : <p role="status" className="mt-3 text-secondary-text">{error || '正在读取诊断…'}</p>}
  </section>;
}
