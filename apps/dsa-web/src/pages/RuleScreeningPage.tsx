import StockActions from '../components/stock-diagnosis/StockActions';
import StockQuoteSummary from '../components/stock-diagnosis/StockQuoteSummary';
import { money, percent, priceChange, priceColor } from '../utils/quoteFormat';
import { formatClosePrice } from '../utils/formatClosePrice';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import api from '../api';
import { getParsedApiError } from '../api/error';
import { systemConfigApi } from '../api/systemConfig';
import RuleCandidatePreview from '../components/screening/RuleCandidatePreview';
import { ConfirmDialog } from '../components/common';
import { useStockIndex } from '../hooks/useStockIndex';
import { normalizeStockCode } from '../utils/stockCode';

const runClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function runTime(value: string | null) {
  if (!value) return null;
  // Screening timestamps without a timezone are stored in UTC.
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z');
  return Number.isNaN(date.getTime()) ? null : runClock.format(date);
}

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
  min_cap_yi?: number | null; below_cap?: number; missing_cap?: number;
  candidate_count: number; saved?: boolean;
  results: ResultRow[];
};
type Task = { status: string; progress: number; message?: string; error?: string; result?: Result };
type HistoryRow = { scope?: Scope; run_id: string; created_at: string | null; as_of?: string | null; candidate_count: number };
type PromoteResult = {
  added: string[]; already_present: string[]; grouped: string[];
  preserved_groups: { code: string; group: string }[];
};
const endpoint = '/api/v1/screening/rules';
const sessionKey = 'dsa-rule-screening-task';
const historyPageSize = 12;
const input = 'rounded-md border border-border bg-card px-2 py-1.5';
const compactButton = 'rounded-md border border-border px-2 py-1 text-xs hover:bg-hover disabled:opacity-50';

export default function RuleScreeningPage() {
  const [candidateTools, setCandidateTools] = useState<'filter' | 'save'>();
  const [historyOpen, setHistoryOpen] = useState(true);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const savedListScroll = useRef({ list: 0, page: 0 });
  const [editRun, setEditRun] = useState<string>();
  const [selection, setSelection] = useState<{ run: string; code: string }>();
  const [previewMobileRun, setPreviewMobileRun] = useState<string>();
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');
  const [options, setOptions] = useState<Options>();
  const [date, setDate] = useState('');
  const [scope, setScope] = useState<Scope>('local');
  const [capFloor, setCapFloor] = useState('50');
  const [match, setMatch] = useState<Match>('any');
  const [rules, setRules] = useState<string[]>(['b1']);
  const [result, setResult] = useState<Result>();
  const [running, setRunning] = useState(() => sessionStorage.getItem(sessionKey) ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState('');
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyError, setHistoryError] = useState('');
  const [ruleFilter, setRuleFilter] = useState<{ run: string; keys: string[] }>({ run: '', keys: [] });
  const [industry, setIndustry] = useState('');
  const [minCap, setMinCap] = useState('');
  const [maxCap, setMaxCap] = useState('');
  const [minTurnover, setMinTurnover] = useState('');
  const [maxTurnover, setMaxTurnover] = useState('');
  const [sort, setSort] = useState<SortKey | 'default'>('default');
  const [ascending, setAscending] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [saveCount, setSaveCount] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [selectedRuns, setSelectedRuns] = useState<string[]>([]);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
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

  const lastRun = result?.run_id;
  useEffect(() => {
    const controller = new AbortController();
    if (running) return;
    api.get<{ runs: HistoryRow[]; total?: number }>(`${endpoint}/history`, {
      params: { limit: historyPageSize, offset: historyPage * historyPageSize },
      signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setHistory(data.runs);
        setHistoryTotal(data.total ?? data.runs.length);
        setHistoryError('');
      }
    }).catch(() => { if (!controller.signal.aborted) setHistoryError('历史记录读取失败。'); });
    return () => controller.abort();
  }, [running, lastRun, historyOpen, historyPage]);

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
          setResult(data.result);
          setDate(data.result.as_of);
          setScope(data.result.scope);
          setRules(data.result.rules);
          setMatch(data.result.match);
          if (data.result.scope === "local") setCapFloor(String(data.result.min_cap_yi ?? 50));
        }
        else setError(data.error || '筛选任务未完成。');
      } catch {
        if (controller.signal.aborted) return;
        // A completed task can still be recovered from persisted history after a restart.
        try {
          const { data } = await api.get<Result>(`${endpoint}/history/${running}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          setResult(data);
          setDate(data.as_of);
          setScope(data.scope);
          setRules(data.rules);
          setMatch(data.match);
          if (data.scope === "local") setCapFloor(String(data.min_cap_yi ?? 50));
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
    const enabledRules = rules.filter(rule => options?.rules[rule]);
    if (!enabledRules.length) {
      setError('请至少选择一个可用战法。');
      return;
    }
    setRules(enabledRules);
    setError('');
    setResult(undefined);
    setTask(undefined);
    setSubmitting(true);
    setHistoryOpen(false);
    try {
      const { data } = await api.post<{ task_id: string }>(`${endpoint}/tasks`, { as_of: date, scope, match, rules: enabledRules, ...(scope === 'local' ? { min_cap_yi: Number(capFloor) } : {}) });
      sessionStorage.setItem(sessionKey, data.task_id);
      setRunning(data.task_id);
    } catch (error) {
      const detail = getParsedApiError(error).message;
      setError(detail ? `提交失败：${detail}` : '提交失败，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  }

  async function openHistory(runId: string) {
    try {
      const { data } = await api.get<Result>(`${endpoint}/history/${runId}`);
      setResult(data);
      setDate(data.as_of);
      setScope(data.scope);
      setRules(data.rules);
      setMatch(data.match);
      if (data.scope === "local") setCapFloor(String(data.min_cap_yi ?? 50));
      setHistoryOpen(false);
      setPreviewMobileRun(undefined);
      setCandidateTools(undefined);
      setError('');
    } catch {
      setError('未能打开本次历史记录。');
    }
  }

  async function deleteSelectedHistory() {
    if (!selectedRuns.length) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.delete<{ deleted: number }>(`${endpoint}/history`, { data: { run_ids: selectedRuns } });
      if (result && selectedRuns.includes(result.run_id)) {
        setResult(undefined);
      }
      const targetPage = selectedRuns.length >= history.length && historyPage > 0 ? historyPage - 1 : historyPage;
      const { data } = await api.get<{ runs: HistoryRow[]; total?: number }>(`${endpoint}/history`, {
        params: { limit: historyPageSize, offset: targetPage * historyPageSize },
      });
      setHistory(data.runs);
      setHistoryTotal(data.total ?? data.runs.length);
      setHistoryPage(targetPage);
      setSelectedRuns([]);
      setDeleteConfirmOpen(false);
    } catch {
      setDeleteError('删除失败，请稍后重试。');
    } finally {
      setDeleting(false);
    }
  }

  async function saveToWatchlistGroup() {
    if (!result || !effectiveSaveCount || invalidRange || invalidTurnoverRange) return;
    const selectedCodes = filtered.slice(0, effectiveSaveCount).map(row => row.code);
    const fallback = `${rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule).join('+')} · ${result.as_of}`;
    const name = groupName.trim() || fallback.slice(0, 50);
    setSavingGroup(true);
    setSaveMessage('');
    try {
      const { data } = await api.post<PromoteResult>(
        `/api/v1/screening/runs/${encodeURIComponent(result.run_id)}/promote-watchlist`,
        { selected_codes: selectedCodes, group_name: name },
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
  const hasTurnover = rows.some(row => row.turnover_rate != null);
  const turnoverMin = hasTurnover && minTurnover.trim() ? Number(minTurnover) : null;
  const turnoverMax = hasTurnover && maxTurnover.trim() ? Number(maxTurnover) : null;
  const invalidTurnoverRange = turnoverMin != null && turnoverMax != null && turnoverMin > turnoverMax;
  const activeIndustry = industries.includes(industry) ? industry : '';
  const hitRules = [...new Set(rows.flatMap(row => row.rules))];
  const activeRules = ruleFilter.run === result?.run_id ? ruleFilter.keys : [];
  const hasFilters = activeRules.length > 0 || Boolean(activeIndustry) || [minimum, maximum, turnoverMin, turnoverMax].some(value => value != null);
  const filtered = rows.filter(row => {
    if (activeRules.length && !row.rules.some(rule => activeRules.includes(rule))) return false;
    if (activeIndustry && row.industry !== activeIndustry && !row.concepts?.includes(activeIndustry)) return false;
    if (minimum != null && (row.total_mv == null || row.total_mv < minimum)) return false;
    if (maximum != null && (row.total_mv == null || row.total_mv > maximum)) return false;
    if (turnoverMin != null && (row.turnover_rate == null || row.turnover_rate < turnoverMin)) return false;
    return turnoverMax == null || (row.turnover_rate != null && row.turnover_rate <= turnoverMax);
  });
  if (sort !== 'default') filtered.sort((a, b) => {
    const left = a[sort];
    const right = b[sort];
    if (left == null) return right == null ? 0 : 1;
    if (right == null) return -1;
    return ascending ? left - right : right - left;
  });

  const maxSaveCount = Math.min(filtered.length, 200);
  const defaultSaveCount = hasFilters ? maxSaveCount : Math.min(maxSaveCount, 10);
  const effectiveSaveCount = saveCount && maxSaveCount
    ? Math.min(maxSaveCount, Math.max(1, Math.trunc(Number(saveCount))))
    : defaultSaveCount;

  const selectedIndex = Math.max(0, filtered.findIndex(row => selection?.run === result?.run_id && row.code === selection?.code));
  const candidate = filtered[selectedIndex];
  const selectedCode = candidate?.code;
  const mobilePreview = previewMobileRun === result?.run_id;
  const candidateSaved = candidate && watchlist.some(code => normalizeStockCode(code) === normalizeStockCode(candidate.code));

  useEffect(() => {
    if (lastRun) void systemConfigApi.getWatchlist().then(setWatchlist).catch(() => {});
  }, [lastRun, saveMessage]);

  useLayoutEffect(() => {
    if (mobilePreview || !listRef.current) return;
    listRef.current.scrollTop = savedListScroll.current.list;
  }, [mobilePreview]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (mobilePreview || !list || !selectedCode) return;
    const item = list.children[selectedIndex] as HTMLElement | undefined;
    if (!item) return;
    const listBounds = list.getBoundingClientRect();
    const itemBounds = item.getBoundingClientRect();
    if (itemBounds.top < listBounds.top) list.scrollTop += itemBounds.top - listBounds.top;
    else if (itemBounds.bottom > listBounds.bottom) list.scrollTop += itemBounds.bottom - listBounds.bottom;
  }, [mobilePreview, result?.run_id, selectedCode, selectedIndex]);

  function selectCandidate(row: ResultRow, showPreview = false) {
    if (!result) return;
    setSelection({ run: result.run_id, code: row.code });
    setAddError('');
    if (showPreview && window.matchMedia?.('(width < 64rem)').matches) {
      savedListScroll.current = { list: listRef.current?.scrollTop ?? 0, page: window.scrollY };
      setPreviewMobileRun(result.run_id);
      window.scrollTo(0, 0);
    }
  }

  function returnToCandidates() {
    setPreviewMobileRun(undefined);
    window.requestAnimationFrame(() => window.scrollTo(0, savedListScroll.current.page));
  }

  async function toggleCandidateWatchlist(code: string, saved: boolean) {
    setAdding(true);
    setAddError('');
    try {
      setWatchlist(await (saved ? systemConfigApi.removeFromWatchlist(code) : systemConfigApi.addToWatchlist(code)));
    } catch {
      setAddError(saved ? '移出自选失败，请重试。' : '加入自选失败，请重试。');
    } finally {
      setAdding(false);
    }
  }

  const busy = submitting || Boolean(running);
  const historyButton = <button type="button" className={compactButton} aria-expanded={historyOpen}
    onClick={() => setHistoryOpen(value => !value)}>战法筛选历史</button>;
  const historyPanel = historyOpen && <section aria-label="筛选历史记录" className="border-t border-border p-3">
      {historyError && <p className="mt-2 text-danger">{historyError}</p>}
      {!historyError && !history.length && <p className="mt-2 text-secondary-text">暂无记录。</p>}
      {history.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-3 border-b border-border pb-2">
        <button type="button" className="btn-secondary" disabled={!selectedRuns.length || deleting}
          onClick={() => { setDeleteError(''); setDeleteConfirmOpen(true); }}>
          {deleting ? '删除中…' : `删除选中（${selectedRuns.length}）`}
        </button>
        <span className="text-xs text-secondary-text">勾选表格首列后删除，不可恢复</span>
      </div>}
      {deleteError && <p role="alert" className="mt-2 text-danger">{deleteError}</p>}
      {history.length > 0 && <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left">
          <thead className="text-secondary-text"><tr>
            <th key="pick" className="w-8 px-2 py-2"><input type="checkbox" aria-label="全选历史" title="全选本页"
              checked={history.length > 0 && selectedRuns.length === history.length}
              onChange={event => setSelectedRuns(event.target.checked ? history.map(row => row.run_id) : [])} /></th>
            {['范围', '运行时间', '筛选日', '命中'].map(label => <th key={label}
              className="whitespace-nowrap px-3 py-2 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{history.map(row => {
            const time = runTime(row.created_at) ?? '—';
            return <tr key={row.run_id} aria-label={`打开 ${time}`}
              className={`border-t border-border ${busy ? '' : 'cursor-pointer hover:bg-hover'}`}
              onClick={() => { if (!busy) void openHistory(row.run_id); }}>
              <td className="px-2 py-2" onClick={event => event.stopPropagation()}><input type="checkbox" aria-label={`选择 ${time}`}
                checked={selectedRuns.includes(row.run_id)}
                onChange={event => setSelectedRuns(items => event.target.checked ? [...items, row.run_id] : items.filter(item => item !== row.run_id))} /></td>
              <td className="whitespace-nowrap px-3 py-2">{row.run_id.startsWith('close-') && <span
                className="mr-1 rounded border border-border px-1 py-0.5 text-xs text-secondary-text">自动</span>}
                {row.scope ? ({ watchlist: '我的自选', local_etf: '本地 ETF', local: '本地股票' }[row.scope]) : '—'}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{time}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.as_of ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{row.candidate_count} 只</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {historyTotal > historyPageSize && <div className="flex flex-wrap items-center justify-end gap-2 pt-2 text-xs text-secondary-text">
        <span className="tabular-nums">共 {historyTotal} 条 · 第 {historyPage + 1} / {Math.ceil(historyTotal / historyPageSize)} 页</span>
        <button type="button" className={compactButton} disabled={historyPage === 0}
          onClick={() => { setSelectedRuns([]); setHistoryPage(value => value - 1); }}>上一页</button>
        <button type="button" className={compactButton} disabled={(historyPage + 1) * historyPageSize >= historyTotal}
          onClick={() => { setSelectedRuns([]); setHistoryPage(value => value + 1); }}>下一页</button>
      </div>}
  </section>;

  return <main className="space-y-3 px-2 pb-6 text-sm">
    {(!result || busy || editRun === result.run_id) && <form onSubmit={submit} className="space-y-3 rounded-xl border border-border bg-card p-3">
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
        {scope === 'local' && <label className="grid gap-1">最低总市值（亿）
          <input type="number" className={`${input} w-32`} min="0" step="any" placeholder="不限"
            disabled={busy} value={capFloor} onChange={event => setCapFloor(event.target.value)} />
        </label>}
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
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 ${rules.includes(key) ? 'selection-surface' : 'border-border'}`}>
          <input type="checkbox" checked={rules.includes(key)}
            onChange={event => setRules(items => event.target.checked ? [...items, key] : items.filter(item => item !== key))} />
          {label}
        </label>)}
      </fieldset>
    </form>}
    {busy && <p role="status" className="px-2 text-secondary-text">{task?.message || '正在提交或读取任务…'} {task?.progress ?? 0}%</p>}
    {error && <p role="alert" className="px-2 text-danger">{error}</p>}
    {!result && <section className="rounded-xl border border-border bg-card">
      <div className="p-2">{historyButton}</div>
      {historyPanel}
    </section>}
    {result && <section className="rounded-xl border border-border bg-card">
      <header className={`${mobilePreview && candidate ? 'hidden lg:flex' : 'flex'} flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1.5`}>
        <h2 className="font-semibold">筛选结果</h2>
        <span className="text-secondary-text">{result.as_of} · {result.rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule).join('、')}</span>
        {Boolean(result.min_cap_yi) && <span className="text-secondary-text">总市值 ≥ {result.min_cap_yi} 亿 · 低于门槛 {result.below_cap} · 市值缺失或价格不符 {result.missing_cap}</span>}
        {Boolean(result.min_cap_yi) && result.total === 0 && !!result.missing_cap && <span className="text-amber-400">无可评估股票，可清空市值条件后重试</span>}
        <strong className="text-cyan">命中 {result.candidate_count} 只</strong>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button type="button" className={compactButton} aria-expanded={coverageOpen}
            onClick={() => setCoverageOpen(value => !value)}>统计</button>
          <button type="button" className={compactButton} aria-expanded={editRun === result.run_id}
            onClick={() => setEditRun(value => value === result.run_id ? undefined : result.run_id)}>修改条件</button>
          {historyButton}
        </div>
        {coverageOpen && <p className="w-full tabular-nums text-secondary-text">应评估 {result.total} · 已评估 {result.evaluated} · 缺当天行情 {result.no_quote} · 历史不足 {result.insufficient} · 失败 {result.failed}</p>}
        {result.saved === false && <p className="w-full text-danger">本次历史记录写入失败。</p>}
      </header>
      {historyPanel}
      {rows.length > 0 && <div className="grid min-w-0 gap-2 p-2 lg:grid-cols-[210px_minmax(0,1fr)]">
        <aside aria-label="候选名单" className={`min-w-0 rounded-xl border border-border lg:flex lg:min-h-0 lg:flex-col ${mobilePreview && candidate ? 'hidden lg:flex' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border p-2">
            <h3 className="text-xs font-semibold">候选 · {filtered.length}{hasFilters ? `/${rows.length}` : ''}</h3>
            <button type="button" className={compactButton} aria-expanded={candidateTools === 'filter'}
              onClick={() => setCandidateTools(value => value === 'filter' ? undefined : 'filter')}>{hasFilters ? '已过滤' : '过滤'}</button>
            <button type="button" className={compactButton} aria-expanded={candidateTools === 'save'}
              onClick={() => setCandidateTools(value => value === 'save' ? undefined : 'save')}>批量保存</button>
          </div>
          {candidateTools === 'save' && (
            <div className="grid gap-2 border-b border-border p-2">
              <label className="grid gap-1">新建自选分组
                <input className={`${input} min-w-0 w-full`} maxLength={50} value={groupName}
                  placeholder={`${rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule).join('+')} · ${result.as_of}`.slice(0, 50)}
                  onChange={event => setGroupName(event.target.value)} />
              </label>
              <label className="grid gap-1">保存前 N 只
                <input type="number" className={`${input} w-full`} min="1" max={maxSaveCount || 1}
                  disabled={!maxSaveCount} value={saveCount} placeholder={String(defaultSaveCount)}
                  onChange={event => setSaveCount(event.target.value)} />
              </label>
              <button type="button" className="btn-primary justify-center" disabled={savingGroup || !effectiveSaveCount || invalidRange || invalidTurnoverRange}
                onClick={() => void saveToWatchlistGroup()}>{savingGroup ? '保存中…' : `保存 ${effectiveSaveCount} 只到自选池`}</button>
              <span className="text-xs text-secondary-text">已有非空分组的股票不会被移动</span>
            </div>
          )}
          {saveMessage && <p role="status" className="px-2 py-1 text-xs text-secondary-text">{saveMessage}</p>}
          <ul ref={listRef} className="max-h-[70dvh] space-y-1 overflow-auto p-1 lg:h-0 lg:min-h-0 lg:flex-1 lg:max-h-[calc(100dvh-8rem)]">
            {filtered.map(row => <li key={row.code}><button type="button" aria-pressed={candidate?.code === row.code}
              onClick={() => selectCandidate(row, true)}
              className={`w-full rounded-lg border px-2 py-2 text-left ${candidate?.code === row.code ? 'selection-surface' : 'border-transparent hover:bg-hover'}`}>
              <strong>{names.get(normalizeStockCode(row.code)) ?? row.code}</strong> <span className="text-xs text-secondary-text">{row.code}</span>
              <div className="mt-1 flex items-start justify-between gap-1 text-xs">
                <span className="text-secondary-text">{row.rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule).join('、')}</span>
                <span className="shrink-0 tabular-nums" style={{ color: priceColor(row.change) }}>{priceChange(row.change)}</span>
              </div>
            </button></li>)}
          </ul>
        </aside>
        {candidateTools === 'filter' && createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm transition-all"
            onClick={() => setCandidateTools(undefined)}>
            <div role="dialog" aria-modal="true" aria-label="结果过滤" tabIndex={-1}
              className="mx-4 w-full max-w-md rounded-xl border border-border/70 bg-elevated p-4 shadow-2xl"
              onClick={event => event.stopPropagation()}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-base font-semibold">结果过滤</h3>
                <button type="button" className={compactButton} onClick={() => setCandidateTools(undefined)}>关闭</button>
              </div>
              <div className="grid grid-cols-2 items-end gap-2 text-xs">
                <div className="col-span-2 grid gap-1">战法筛选（可多选，命中任一即保留）
                  <span role="group" aria-label="战法筛选" className="flex flex-wrap gap-1.5">
                    {hitRules.length ? hitRules.map(key => <button type="button" key={key}
                      aria-pressed={activeRules.includes(key)}
                      className={`rounded-md border px-2 py-1 ${activeRules.includes(key) ? 'selection-surface' : 'border-border hover:bg-hover'}`}
                      onClick={() => setRuleFilter(({ run, keys }) => {
                        if (run !== result.run_id) return { run: result.run_id, keys: [key] };
                        return { run, keys: keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key] };
                      })}>
                      {options?.rules[key] ?? key}
                    </button>) : <span className="text-secondary-text">暂无战法命中</span>}
                  </span>
                </div>
                <label className="col-span-2 grid gap-1">板块筛选
                  <select className={`${input} min-w-0`} value={industries.includes(industry) ? industry : ''} disabled={!industries.length}
                    onChange={event => setIndustry(event.target.value)}>
                    <option value="">{industries.length ? '全部板块' : '板块暂无数据'}</option>
                    {industries.map(value => <option key={value}>{value}</option>)}
                  </select>
                </label>
                <label className="grid gap-1">结果下限（亿）
                  <input type="number" min="0" step="any" className={`${input} min-w-0 w-full`} disabled={!hasCap} value={minCap}
                    onChange={event => setMinCap(event.target.value)} />
                </label>
                <label className="grid gap-1">最高总市值（亿）
                  <input type="number" min="0" step="any" className={`${input} min-w-0 w-full`} disabled={!hasCap} value={maxCap}
                    onChange={event => setMaxCap(event.target.value)} />
                </label>
                <label className="grid gap-1">最低换手率（%）
                  <input type="number" min="0" step="any" className={`${input} min-w-0 w-full`} disabled={!hasTurnover} value={minTurnover}
                    onChange={event => setMinTurnover(event.target.value)} />
                </label>
                <label className="grid gap-1">最高换手率（%）
                  <input type="number" min="0" step="any" className={`${input} min-w-0 w-full`} disabled={!hasTurnover} value={maxTurnover}
                    onChange={event => setMaxTurnover(event.target.value)} />
                </label>
                <label className="grid gap-1">排序指标
                  <select className={`${input} min-w-0`} value={sort} onChange={event => setSort(event.target.value as SortKey | 'default')}>
                    <option value="default">默认顺序</option>
                    {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
                <button type="button" className={compactButton} disabled={sort === 'default'}
                  onClick={() => setAscending(value => !value)}>{ascending ? '升序' : '降序'}</button>
                {!hasTurnover && <span className="col-span-2 text-secondary-text">该交易日暂无可用换手率</span>}
                {!hasCap && <span className="col-span-2 text-secondary-text">该交易日暂无可用市值</span>}
                {invalidRange && <p role="alert" className="col-span-2 text-danger">最低总市值不能高于最高总市值。</p>}
                {invalidTurnoverRange && <p role="alert" className="col-span-2 text-danger">最低换手率不能高于最高换手率。</p>}
              </div>
              <div className="mt-4 flex items-center justify-between gap-2">
                <button type="button" className={compactButton} disabled={!hasFilters}
                  onClick={() => { setRuleFilter({ run: '', keys: [] }); setIndustry(''); setMinCap(''); setMaxCap(''); setMinTurnover(''); setMaxTurnover(''); }}>
                  清除全部过滤
                </button>
                <button type="button" className="btn-primary" onClick={() => setCandidateTools(undefined)}>完成</button>
              </div>
            </div>
          </div>, document.body)}
        {candidate && <div className={`min-w-0 space-y-2 ${mobilePreview ? '' : 'hidden lg:block'}`}>
          <RuleCandidatePreview header={<div className="border-b border-border p-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StockQuoteSummary name={names.get(normalizeStockCode(candidate.code)) ?? candidate.code}
                candidate={candidate} date={`筛选日 ${result.as_of}`} />
              <button type="button" className={`${compactButton} text-cyan lg:hidden`} onClick={returnToCandidates}>返回名单</button>
              <div className="flex w-full min-w-0 flex-wrap items-center gap-1 whitespace-nowrap">
                <button type="button" className={`${compactButton} inline-flex size-7 shrink-0 items-center justify-center p-0`} aria-label="上一只" title="上一只" disabled={selectedIndex === 0} onClick={() => selectCandidate(filtered[selectedIndex - 1])}><ChevronLeft size={16} /></button>
                <span className="tabular-nums text-secondary-text">{selectedIndex + 1} / {filtered.length}</span>
                <button type="button" className={`${compactButton} inline-flex size-7 shrink-0 items-center justify-center p-0`} aria-label="下一只" title="下一只" disabled={selectedIndex === filtered.length - 1} onClick={() => selectCandidate(filtered[selectedIndex + 1])}><ChevronRight size={16} /></button>
                <StockActions code={candidate.code} stockName={names.get(normalizeStockCode(candidate.code))}
                  saved={Boolean(candidateSaved)} busy={adding}
                  onToggle={() => void toggleCandidateWatchlist(candidate.code, Boolean(candidateSaved))} />
              </div>
            </div>
            {addError && <p role="alert" className="text-danger">{addError}</p>}
          </div>} key={result.run_id} code={candidate.code} nextCode={filtered[selectedIndex + 1]?.code} date={result.as_of} hits={candidate.rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule)} />
        </div>}
        {!candidate && <p className="p-4 text-secondary-text">没有符合当前过滤条件的证券。</p>}
      </div>}
      {filtered.length ? <details className="border-t border-border"><summary className="cursor-pointer p-3">查看完整结果表</summary><div className="overflow-x-auto">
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
            <td className="px-3 py-2">{row.rules.map(rule => options?.rules[rule] ?? ({ single_needle: '单针', double_volume: '倍量柱' } as Record<string, string>)[rule] ?? rule).join('、')}</td>
            <td className="whitespace-nowrap px-3 py-2"><Link className="text-cyan underline"
              to={`/diagnose?${new URLSearchParams({ code: row.code, as_of: result.as_of })}`}>去诊断</Link></td>
          </tr>)}</tbody>
        </table>
      </div></details> : rows.length === 0 && <p className="p-4 text-secondary-text">没有符合所选规则的证券。</p>}
    </section>}
    <ConfirmDialog
      isOpen={deleteConfirmOpen}
      title="删除筛选历史"
      message={`确定删除选中的 ${selectedRuns.length} 条历史记录吗？此操作不可恢复。`}
      confirmText="删除"
      isDanger
      confirmDisabled={deleting}
      cancelDisabled={deleting}
      onConfirm={() => void deleteSelectedHistory()}
      onCancel={() => setDeleteConfirmOpen(false)}
    />
  </main>;
}
