import { formatClosePrice } from '../utils/formatClosePrice';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import { useStockIndex } from '../hooks/useStockIndex';
import { normalizeStockCode } from '../utils/stockCode';

type Options = { latest_session: string; rules: Record<string, string> };
type Scope = 'watchlist' | 'local' | 'local_etf';
type Match = 'any' | 'all';
type ResultRow = {
  code: string; close: number; change: number | null; rules: string[];
  industry?: string | null; concepts?: string[]; total_mv?: number | null; circ_mv?: number | null;
  amount?: number | null; turnover_rate?: number | null;
};
const sortOptions = {
  change: '涨跌幅', total_mv: '总市值', circ_mv: '流通市值', amount: '成交额', turnover_rate: '换手率',
};
type SortKey = keyof typeof sortOptions;
type Result = {
  run_id: string; as_of: string; scope: Scope; rules: string[]; match: Match;
  total: number; evaluated: number; no_quote: number; insufficient: number; failed: number;
  candidate_count: number; saved?: boolean;
  results: ResultRow[];
};
type Task = { status: string; progress: number; message?: string; error?: string; result?: Result };
type HistoryRow = { run_id: string; created_at: string | null; candidate_count: number };
type PromoteResult = {
  added: string[]; already_present: string[]; grouped: string[];
  preserved_groups: { code: string; group: string }[];
};
const endpoint = '/api/v1/screening/rules';
const sessionKey = 'dsa-rule-screening-task';
const resultKey = 'dsa-rule-screening-result';
const input = 'rounded-md border border-border bg-card px-2 py-1.5';
const money = (value?: number | null) => value == null ? '—' : `${(value / 1e8).toFixed(2)} 亿`;
const percent = (value?: number | null) => value == null ? '—' : `${value.toFixed(2)}%`;

export default function RuleScreeningPage() {
  const [options, setOptions] = useState<Options>();
  const [date, setDate] = useState('');
  const [scope, setScope] = useState<Scope>('watchlist');
  const [match, setMatch] = useState<Match>('any');
  const [rules, setRules] = useState<string[]>(['b1']);
  const [result, setResult] = useState<Result>();
  const [running, setRunning] = useState(() => sessionStorage.getItem(sessionKey) ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState('');
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [industry, setIndustry] = useState('');
  const [minCap, setMinCap] = useState('');
  const [maxCap, setMaxCap] = useState('');
  const [sort, setSort] = useState<SortKey | 'default'>('default');
  const [ascending, setAscending] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [saveCount, setSaveCount] = useState(10);
  const [savingGroup, setSavingGroup] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const { index } = useStockIndex();
  const names = useMemo(() => new Map(index.map(item => [normalizeStockCode(item.canonicalCode), item.nameZh])), [index]);

  useEffect(() => {
    const controller = new AbortController();
    api.get<Options>(endpoint, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setOptions(data);
        setDate(value => value || data.latest_session);
      }
    }).catch(() => { if (!controller.signal.aborted) setError('读取战法筛选配置失败。'); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const previous = sessionStorage.getItem(resultKey);
    if (!previous || sessionStorage.getItem(sessionKey)) return;
    const controller = new AbortController();
    api.get<Result>(`${endpoint}/history/${previous}`, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setResult(data);
      setDate(data.as_of);
      setScope(data.scope);
      setRules(data.rules);
      setMatch(data.match);
    }).catch(() => { if (!controller.signal.aborted) sessionStorage.removeItem(resultKey); });
    return () => controller.abort();
  }, []);

  const lastRun = result?.run_id;
  useEffect(() => {
    const controller = new AbortController();
    if (running) return;
    api.get<{ runs: HistoryRow[] }>(`${endpoint}/history`, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setHistory(data.runs);
        setHistoryError('');
      }
    }).catch(() => { if (!controller.signal.aborted) setHistoryError('历史记录读取失败。'); });
    return () => controller.abort();
  }, [running, lastRun]);

  useEffect(() => {
    if (!running) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { data } = await api.get<Task>(`${endpoint}/tasks/${running}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setTask(data);
        if (data.status === 'pending' || data.status === 'processing' || data.status === 'cancel_requested') {
          timer = setTimeout(poll, 700);
          return;
        }
        if (data.result) {
          sessionStorage.setItem(resultKey, data.result.run_id);
          setResult(data.result);
          setDate(data.result.as_of);
          setScope(data.result.scope);
          setRules(data.result.rules);
          setMatch(data.result.match);
        }
        else setError(data.error || '筛选任务未完成。');
      } catch {
        if (controller.signal.aborted) return;
        // A completed task can still be recovered from persisted history after a restart.
        try {
          const { data } = await api.get<Result>(`${endpoint}/history/${running}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          sessionStorage.setItem(resultKey, data.run_id);
          setResult(data);
          setDate(data.as_of);
          setScope(data.scope);
          setRules(data.rules);
          setMatch(data.match);
        } catch {
          if (controller.signal.aborted) return;
          setError('未能读取筛选任务，可从历史记录恢复已完成的结果，或重新检索。');
        }
      }
      sessionStorage.removeItem(sessionKey);
      setRunning('');
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [running]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setResult(undefined);
    setTask(undefined);
    setSubmitting(true);
    sessionStorage.removeItem(resultKey);
    try {
      const { data } = await api.post<{ task_id: string }>(`${endpoint}/tasks`, { as_of: date, scope, match, rules });
      sessionStorage.setItem(sessionKey, data.task_id);
      setRunning(data.task_id);
    } catch {
      setError('提交失败，请确认日期为已完成的交易日。');
    } finally {
      setSubmitting(false);
    }
  }

  async function openHistory(runId: string) {
    try {
      const { data } = await api.get<Result>(`${endpoint}/history/${runId}`);
      sessionStorage.setItem(resultKey, data.run_id);
      setResult(data);
      setDate(data.as_of);
      setScope(data.scope);
      setRules(data.rules);
      setMatch(data.match);
      setError('');
    } catch {
      setError('未能打开本次历史记录。');
    }
  }

  async function saveToWatchlistGroup() {
    if (!result) return;
    const fallback = `${rules.map(rule => options?.rules[rule] ?? rule).join('+')} · ${result.as_of}`;
    const name = groupName.trim() || fallback.slice(0, 50);
    setSavingGroup(true);
    setSaveMessage('');
    try {
      const { data } = await api.post<PromoteResult>(
        `/api/v1/screening/runs/${encodeURIComponent(result.run_id)}/promote-watchlist`,
        { top_n: Math.min(saveCount, result.results.length, 200), group_name: name },
      );
      setGroupName(name);
      const preserved = data.preserved_groups.length;
      setSaveMessage(
        `已保存到“${name}”：新增 ${data.added.length} 只，归组 ${data.grouped.length} 只`+
        `${preserved ? `，${preserved} 只保留原分组` : ''}。`,
      );
    } catch {
      setSaveMessage('保存失败，请稍后重试。');
    } finally {
      setSavingGroup(false);
    }
  }

  const rows = result?.results ?? [];
  const industries = [...new Set(rows.flatMap(row => [...(row.industry ? [row.industry] : []), ...(row.concepts ?? [])]))].sort();
  const hasCap = rows.some(row => row.total_mv != null);
  const minimum = hasCap && minCap.trim() ? Number(minCap) * 1e8 : null;
  const maximum = hasCap && maxCap.trim() ? Number(maxCap) * 1e8 : null;
  const invalidRange = minimum != null && maximum != null && minimum > maximum;
  const filtered = rows.filter(row => {
    if (industry && industries.includes(industry) && row.industry !== industry && !row.concepts?.includes(industry)) return false;
    if (minimum != null && (row.total_mv == null || row.total_mv < minimum)) return false;
    return maximum == null || (row.total_mv != null && row.total_mv <= maximum);
  });
  if (sort !== 'default') filtered.sort((a, b) => {
    const left = a[sort];
    const right = b[sort];
    if (left == null) return right == null ? 0 : 1;
    if (right == null) return -1;
    return ascending ? left - right : right - left;
  });

  const busy = submitting || Boolean(running);
  return <main className="space-y-3 px-2 pb-6 text-sm">
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">交易日
          <input type="date" className={input} required value={date} max={options?.latest_session}
            disabled={busy} onChange={event => setDate(event.target.value)} />
        </label>
        <label className="grid gap-1">证券范围：
          <select className={input} value={scope} disabled={busy} onChange={event => setScope(event.target.value as Scope)}>
            <option value="watchlist">我的自选</option><option value="local">本地有行情的股票</option>
            <option value="local_etf">本地有行情的 ETF</option>
          </select>
        </label>
        <label className="grid gap-1">匹配方式
          <select className={input} value={match} disabled={busy} onChange={event => setMatch(event.target.value as Match)}>
            <option value="any">命中任一</option><option value="all">全部命中</option>
          </select>
        </label>
        <button className="btn-primary" disabled={busy || !date || !rules.length || !options}>开始检索</button>
      </div>
      <fieldset disabled={busy} className="flex flex-wrap gap-2">
        <legend className="mb-1 font-medium">战法规则</legend>
        {Object.entries(options?.rules ?? {}).map(([key, label]) => <label key={key}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 ${rules.includes(key) ? 'border-cyan bg-hover' : 'border-border'}`}>
          <input type="checkbox" checked={rules.includes(key)}
            onChange={event => setRules(items => event.target.checked ? [...items, key] : items.filter(item => item !== key))} />
          {label}
        </label>)}
      </fieldset>
    </form>
    {busy && <p role="status" className="px-2 text-secondary-text">{task?.message || '正在提交或读取任务…'} {task?.progress ?? 0}%</p>}
    {error && <p role="alert" className="px-2 text-danger">{error}</p>}
    {result && <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="space-y-1 border-b border-border p-3">
        <h2 className="font-semibold">筛选结果 <span className="text-secondary-text">{result.as_of}</span></h2>
        <p className="tabular-nums text-secondary-text">应评估 {result.total} · 已评估 {result.evaluated} · 缺当天行情 {result.no_quote} · 历史不足 {result.insufficient} · 失败 {result.failed} · 命中 {result.candidate_count}</p>
        {result.saved === false && <p className="text-danger">本次历史记录写入失败。</p>}
        {rows.length > 0 && <div className="flex flex-wrap items-end gap-2 pt-2">
          <label className="grid gap-1">新建自选分组
            <input className={`${input} w-60`} maxLength={50} value={groupName}
              placeholder={`${rules.map(rule => options?.rules[rule] ?? rule).join('+')} · ${result.as_of}`.slice(0, 50)}
              onChange={event => setGroupName(event.target.value)} />
          </label>
          <label className="grid gap-1">保存前 N 只
            <input type="number" className={`${input} w-24`} min="1" max={Math.min(rows.length, 200)}
              value={Math.min(saveCount, rows.length, 200)}
              onChange={event => setSaveCount(Math.max(1, Math.min(200, Number(event.target.value) || 1)))} />
          </label>
          <button type="button" className="btn-primary" disabled={savingGroup}
            onClick={() => void saveToWatchlistGroup()}>{savingGroup ? '保存中…' : '保存到自选池'}</button>
          <span className="pb-2 text-xs text-secondary-text">已有非空分组的股票不会被移动</span>
        </div>}
        {saveMessage && <p role="status" className="text-secondary-text">{saveMessage}</p>}
      </header>
      {rows.length > 0 && <div className="flex flex-wrap items-end gap-2 border-b border-border p-3">
        <label className="grid gap-1">板块筛选
          <select className={input} value={industries.includes(industry) ? industry : ''} disabled={!industries.length}
            onChange={event => setIndustry(event.target.value)}>
            <option value="">{industries.length ? '全部板块' : '板块暂无数据'}</option>
            {industries.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid gap-1">最低总市值（亿）
          <input type="number" min="0" step="any" className={`${input} w-28`} disabled={!hasCap} value={minCap}
            onChange={event => setMinCap(event.target.value)} />
        </label>
        <label className="grid gap-1">最高总市值（亿）
          <input type="number" min="0" step="any" className={`${input} w-28`} disabled={!hasCap} value={maxCap}
            onChange={event => setMaxCap(event.target.value)} />
        </label>
        <label className="grid gap-1">排序指标
          <select className={input} value={sort} onChange={event => setSort(event.target.value as SortKey | 'default')}>
            <option value="default">默认顺序</option>
            {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <button type="button" className="btn-secondary" disabled={sort === 'default'}
          onClick={() => setAscending(value => !value)}>{ascending ? '升序' : '降序'}</button>
        <span className="self-end py-2 text-secondary-text">显示 {filtered.length} / {rows.length} 只</span>
        {!hasCap && <span className="self-end py-2 text-secondary-text">该交易日暂无可用市值</span>}
      </div>}
      {invalidRange && <p role="alert" className="p-3 text-danger">最低总市值不能高于最高总市值。</p>}
      {filtered.length ? <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="text-secondary-text"><tr>
            {['股票', '行业', '概念板块', '收盘价', '涨跌幅', '成交额', '换手率', '总市值', '流通市值', '命中规则', '操作'].map(label => <th key={label} className="whitespace-nowrap px-3 py-2 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{filtered.map(row => <tr key={row.code} className="border-t border-border">
            <td className="px-3 py-2"><strong>{names.get(normalizeStockCode(row.code)) ?? row.code}</strong> <span className="text-secondary-text">{row.code}</span></td>
            <td className="whitespace-nowrap px-3 py-2">{row.industry || '—'}</td>
            <td className="min-w-24 px-3 py-2">{row.concepts?.join('、') || '—'}</td>
            <td className="px-3 py-2 tabular-nums">{formatClosePrice(row.close)}</td>
            <td className="px-3 py-2 tabular-nums">{row.change == null ? '—' : `${row.change > 0 ? '+' : ''}${row.change.toFixed(2)}%`}</td>
            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.amount)}</td>
            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{percent(row.turnover_rate)}</td>
            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.total_mv)}</td>
            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.circ_mv)}</td>
            <td className="px-3 py-2">{row.rules.map(rule => options?.rules[rule] ?? rule).join('、')}</td>
            <td className="whitespace-nowrap px-3 py-2"><Link className="text-cyan underline"
              to={`/diagnose?${new URLSearchParams({ code: row.code, as_of: result.as_of })}`}>去诊断</Link></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="p-4 text-secondary-text">{rows.length ? '没有符合当前结果过滤条件的股票。' : '没有符合所选规则的股票。'}</p>}
    </section>}
    <details className="rounded-xl border border-border bg-card p-3">
      <summary className="cursor-pointer font-medium">战法筛选历史</summary>
      {historyError && <p className="mt-2 text-danger">{historyError}</p>}
      {!historyError && !history.length && <p className="mt-2 text-secondary-text">暂无记录。</p>}
      <ul className="mt-2 space-y-1">{history.map(row => <li key={row.run_id}>
        <button className="text-cyan underline disabled:opacity-50" disabled={busy} onClick={() => void openHistory(row.run_id)}>
          {row.created_at?.replace('T', ' ').slice(0, 16)} · 命中 {row.candidate_count} 只
        </button>
      </li>)}</ul>
    </details>
  </main>;
}
