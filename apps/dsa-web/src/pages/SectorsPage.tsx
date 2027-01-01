import { useEffect, useMemo, useState } from 'react';
import { WatchlistLink } from '../components/common/WatchlistLink';
import { Search } from 'lucide-react';
import api from '../api';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import IndexChart from '../components/index-board/IndexChart';
import { useUiLanguage } from '../contexts/UiLanguageContext';

type Sector = { name: string; code: string };
type Bar = IndexBar & SeriesIndicator & { change: number | null; signals: string[] };
type Snapshot<T> = { day?: string; page?: string; complete?: boolean; fetched?: string; items: T[]; stale: boolean };
const subs: SubIndicator[] = ['volume', 'brick', 'kdj'];
const panel = 'min-w-0 rounded-2xl border border-border bg-card p-4';
const active = 'bg-primary/15 text-primary';
const chip = 'rounded-lg px-3 py-2 text-sm font-medium hover:bg-primary/10';

function useSnapshot<T>(url: string) {
  const [response, setResponse] = useState<{ url: string; data?: Snapshot<T> }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api
      .get<Snapshot<T>>(url, { signal: controller.signal, timeout: 50000 })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResponse({ url, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResponse({ url });
      });
    return () => controller.abort();
  }, [url, retry]);
  const current = response?.url === url ? response : undefined;
  return {
    data: current?.data,
    failed: !!current && !current.data,
    retry: () => {
      setResponse(undefined);
      setRetry((r) => r + 1);
    },
  };
}

type FlowRow = {
  code: string;
  name: string;
  level?: number;
  change: number | null;
  net: number | null;
  pct: number | null;
  streak: number | null;
  leader: string | null;
  leader_change: number | null;
  source?: string;
  stock_count?: number;
  tdx_code?: string | null;
  tdx_name?: string | null;
  tdx_kind?: 'industry' | 'concept' | 'style' | 'region';
  signals: string[];
};
type TreeNode = { code: string; name: string; kind: string; children: TreeNode[] };
function findNode(nodes: TreeNode[], code: string): TreeNode | null {
  for (const node of nodes) {
    if (node.code === code) return node;
    const hit = findNode(node.children, code);
    if (hit) return hit;
  }
  return null;
}
function nodePath(nodes: TreeNode[], code: string, trail: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    if (node.code === code) return [...trail, node];
    const hit = nodePath(node.children, code, [...trail, node]);
    if (hit.length) return hit;
  }
  return [];
}
const yi = (n?: number | null) => (n == null ? '—' : (n / 1e8).toFixed(2));
const periods = ['today', 'd5', 'd10'] as const;
type PeriodKey = (typeof periods)[number];

function Moneyflow({ kind, onOpen }: { kind: 'industry' | 'concept'; onOpen: (name: string) => void }) {
  const en = useUiLanguage().language === 'en';
  const [period, setPeriod] = useState<PeriodKey>('today');
  const [src, setSrc] = useState<'self' | 'official'>('self');
  const [level, setLevel] = useState<number | null>(null);
  const [pick, setPick] = useState<FlowRow | null>(null);
  const [board, setBoard] = useState<{ code: string; name: string; kind: string } | null>(null);
  const selfPath = `/api/v1/index-board/sectors/${kind}/moneyflow-self?period=${period}`;
  const officialPath = `/api/v1/index-board/sectors/${kind}/moneyflow?period=${period}`;
  const { data, failed, retry } = useSnapshot<FlowRow>(src === 'self' ? selfPath : officialPath);
  const tree = useSnapshot<TreeNode>('/api/v1/index-board/sectors/tree?kind=' + (board?.kind || kind));
  useEffect(() => { setPick(null); setBoard(null); setLevel(null); }, [kind]);
  useEffect(() => { setLevel(null); }, [src]);
  const flow = data as (Snapshot<FlowRow> & { scan_day?: string | null; span_used?: number }) | undefined;
  const allRows = flow?.items ?? [];
  const self = src === 'self';
  const rows = self ? allRows.filter((row) => level == null || row.level === level) : allRows;
  const sina = !self && rows.length > 0 && rows.every((row) => row.source === 'sina');
  const nodes = (tree.data as Snapshot<TreeNode> | undefined)?.items;
  const node = board && nodes ? findNode(nodes, board.code) : null;
  const trail = board && nodes ? nodePath(nodes, board.code) : [];
  const boardCodeOf = (row: FlowRow) => (row.source === 'tdx-self' ? row.code : row.tdx_code);
  const openBoard = (row: FlowRow) => {
    setPick(row);
    const code = boardCodeOf(row);
    if (code) setBoard({ code, name: row.source === 'tdx-self' ? row.name : row.tdx_name || row.name, kind });
    else onOpen(row.name);
  };
  const boardUrl = board ? '/api/v1/index-board/sectors/' + board.kind : '';
  return (
    <section className={panel + ' space-y-3 text-sm tabular-nums'}>
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-border p-1">
            <button
              aria-pressed={self}
              className={chip + ' !px-2 ' + (self ? active : '')}
              onClick={() => setSrc('self')}
              title={en ? 'Sina per-stock flow aggregated onto TDX boards' : '新浪个股资金流按通达信板块聚合'}
            >
              {en ? 'TDX self' : '自算口径'}
            </button>
            <button
              aria-pressed={!self}
              className={chip + ' !px-2 ' + (!self ? active : '')}
              onClick={() => setSrc('official')}
              title={en ? 'Eastmoney / Sina board-level flow' : '东财/新浪官方板块口径'}
            >
              {en ? 'Official' : '官方口径'}
            </button>
          </div>
          {self && (
            <div className="flex rounded-xl border border-border p-1">
              {[null, 0, 1, 2].map((lv) => (
                <button
                  key={lv == null ? 'all' : lv}
                  aria-pressed={level === lv}
                  className={chip + ' !px-2 ' + (level === lv ? active : '')}
                  onClick={() => setLevel(lv)}
                >
                  {lv == null
                    ? (en ? 'All' : '全部')
                    : (en ? `L${lv + 1}` : ['一级', '二级', '三级'][lv])}
                </button>
              ))}
            </div>
          )}
          <div className="flex rounded-xl border border-border p-1">
            {(en ? ['Today', '5 days', '10 days'] : ['今日', '近5日', '近10日']).map((label, i) => (
              <button
                key={periods[i]}
                aria-pressed={period === periods[i]}
                className={chip + ' !px-2 ' + (period === periods[i] ? active : '')}
                onClick={() => setPeriod(periods[i])}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs text-secondary-text">
          {self
            ? (en ? 'TDX self: per-stock flow aggregated onto TDX boards' : '通达信自算口径：个股资金流按通达信板块聚合')
            : sina
              ? (en ? 'Sina net inflow (not main-force) · 5/10-day N/A · ' : '新浪净流入（非主力口径）· 5/10日暂缺 · ')
              : (en ? 'Eastmoney main net inflow · ' : '东方财富主力净流入 · ')}
          {self && period !== 'today' && flow?.span_used != null
            ? (en ? ` · last ${flow.span_used} snapshot days` : ` · 聚合 ${flow.span_used} 个快照日`)
            : ''}
          {' ' + (flow?.day || '—')}
          {flow?.scan_day ? (en ? ` · Signals as of ${flow.scan_day}` : ` · 命中战法截至 ${flow.scan_day}`) : ''}
          {en ? ' · Click a row for chart & stocks' : ' · 点击板块行看走势与强势股'}
        </p>
      </div>
      {failed ? (
        <button className={chip} onClick={retry}>
          {en ? 'Unavailable · Retry' : '获取失败 · 点击重试'}
        </button>
      ) : !rows.length ? (
        <p>{flow?.stale ? (en ? 'Money-flow data unavailable' : '资金流数据暂不可用') : en ? 'Loading…' : '正在读取资金流…'}</p>
      ) : (
        <div className={'gap-4 ' + (board ? 'lg:flex lg:items-start' : '')}>
          <div className="min-w-0 flex-1 overflow-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left text-xs text-secondary-text">
                  <th className="py-1.5 pr-3">{en ? 'Sector' : '板块'}</th>
                  <th className="py-1.5 pr-3 text-right">{en ? 'Change' : '涨跌幅'}</th>
                  <th className="py-1.5 pr-3 text-right">
                    {self ? (en ? 'Net inflow (100M)' : '净流入(亿)') : (en ? 'Main net (100M)' : '主力净流入(亿)')}
                  </th>
                  <th className="py-1.5 pr-3 text-right">{en ? 'Ratio' : '净占比'}</th>
                  <th className="py-1.5 pr-3 text-right">{en ? 'Streak' : '连续流入'}</th>
                  <th className="py-1.5 pr-3 text-right">{en ? 'Leader' : '领涨股'}</th>
                  <th className="py-1.5">{en ? 'Signals' : '命中战法'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.code}
                    className={
                      'border-t border-border cursor-pointer '
                      + (board && board.code === boardCodeOf(row) ? 'bg-primary/10 ' : 'hover:bg-primary/5 ')
                      + (self || row.tdx_code ? '' : 'opacity-70')
                    }
                    title={self
                      ? (en ? `TDX board · ${row.stock_count ?? '?'} stocks` : `通达信板块 · ${row.stock_count ?? '?'} 只成分股`)
                      : row.tdx_code
                        ? (en ? `Matched TDX board: ${row.tdx_name}` : `已匹配通达信板块：${row.tdx_name}`)
                        : (en ? 'No matched TDX board · click opens same-name scan detail' : '未匹配通达信板块 · 点击按同名跳转战法详情')}
                    onClick={() => openBoard(row)}
                  >
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      {row.name}
                      <small className="ml-1 text-secondary-text">{row.code}</small>
                      {self && row.level != null && (
                        <small className="ml-1 text-secondary-text">{['一级', '二级', '三级'][row.level] || `L${row.level + 1}`}</small>
                      )}
                      {!self && row.tdx_name && (
                        <small className="ml-1 text-primary/70">{en ? '→ ' + row.tdx_name : '→' + row.tdx_name}</small>
                      )}
                    </td>
                    <td className={'py-1.5 pr-3 text-right ' + color(row.change)}>{percent(row.change)}</td>
                    <td className={'py-1.5 pr-3 text-right ' + color(row.net)}>{yi(row.net)}</td>
                    <td className={'py-1.5 pr-3 text-right ' + color(row.pct)}>{percent(row.pct)}</td>
                    <td className="py-1.5 pr-3 text-right">
                      {row.streak ? (en ? `${row.streak}d` : `${row.streak} 天`) : '—'}
                    </td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                      {row.leader || '—'}
                      {row.leader != null && (
                        <small className={'ml-1 ' + color(row.leader_change)}>{percent(row.leader_change)}</small>
                      )}
                    </td>
                    <td className="py-1.5">
                      {row.signals.length ? (
                        <span className="flex gap-1">
                          {row.signals.map((s) => (
                            <span key={s} className="rounded border border-border px-1 py-0.5 text-xs text-primary">
                              {s}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="text-secondary-text">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {board && (
            <aside className="w-full space-y-3 lg:w-[24rem] lg:shrink-0">
              <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <h3 className="font-bold">
                  {pick && pick.tdx_code !== board.code ? pick.name + ' → ' : ''}
                  {board.name}
                  <small className="ml-1 text-secondary-text font-normal tabular-nums">{board.code}</small>
                </h3>
                <button
                  className={chip}
                  onClick={() => { setPick(null); setBoard(null); }}
                >
                  {en ? 'Back' : '返回'}
                </button>
              </div>
              {trail.length > 1 && (
                <p className="text-xs text-secondary-text flex flex-wrap items-center gap-1">
                  {trail.slice(0, -1).map((t) => (
                    <button
                      key={t.code}
                      className={chip + ' !px-1.5'}
                      onClick={() => setBoard({ code: t.code, name: t.name, kind: t.kind })}
                    >
                      {t.name}
                    </button>
                  ))}
                  <span>›</span>
                  <b>{board.name}</b>
                </p>
              )}
              {node && node.children.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {node.children.map((child) => (
                    <button
                      key={child.code}
                      className={chip + ' !px-2'}
                      title={en ? `${child.children.length} sub-boards` : `${child.children.length} 个子板块`}
                      onClick={() => setBoard({ code: child.code, name: child.name, kind: child.kind })}
                    >
                      {child.name}
                      {child.children.length > 0 && <small className="ml-1 text-secondary-text">{child.children.length}</small>}
                    </button>
                  ))}
                </div>
              )}
              <Detail sector={board} url={boardUrl} />
              <Members url={boardUrl} sector={board} limit={12} />
            </aside>
          )}
        </div>
      )}
    </section>
  );
}

type Match = Sector & { signal: string; day: string; returns: Record<string, number> };
type Stat = { signal: string; period: number; count: number; win: number | null; mean: number | null };
type Report = {
  days: string[];
  counts: Record<string, number>;
  day: string;
  matches: Match[];
  stats: Stat[];
  running: boolean;
  error: boolean;
  total: number;
  done: number;
  eligible: number;
  failed: Sector[];
};
const percent = (n?: number | null) => (n == null ? '—' : n.toFixed(2) + '%');
const color = (n?: number | null) => (!n ? '' : n > 0 ? 'text-red-500' : 'text-emerald-500');

function Research({ url, backtest, pick }: { url: string; backtest: boolean; pick: (s: Match) => void }) {
  const en = useUiLanguage().language === 'en';
  const [day, setDay] = useState('');
  const [rule, setRule] = useState('');
  const [level, setLevel] = useState<number | null>(null);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const [revision, refresh] = useState(0);
  const kind = url.split('/').filter(Boolean).at(-1) || 'industry';
  const tree = useSnapshot<TreeNode>('/api/v1/index-board/sectors/tree?kind=' + kind);
  const depths = useMemo(() => {
    const map = new Map<string, number>();
    const walk = (nodes: TreeNode[], d: number) => {
      for (const n of nodes) {
        map.set(n.code, d);
        walk(n.children, d + 1);
      }
    };
    walk((tree.data as Snapshot<TreeNode> | undefined)?.items ?? [], 0);
    return map;
  }, [tree.data]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const { data } = await api.get<Report>(url + '/report', {
          params: { day: day || undefined },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setReport(data);
        setError(false);
        if (data.running) timer = window.setTimeout(load, 5000);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, day, revision]);
  async function start() {
    setPending(true);
    try {
      await api.post('/api/v1/index-board/sectors/scan/start');
      refresh((v) => v + 1);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  if (error)
    return (
      <button className={chip} onClick={() => refresh((v) => v + 1)}>
        {en ? 'Request failed · Reload' : '请求失败 · 重新加载'}
      </button>
    );
  if (!report) return <p>{en ? 'Loading…' : '正在读取扫描结果…'}</p>;
  const { days, done, total, failed, running, eligible } = report;
  const matches = report.matches.filter(
    (m) => (!rule || m.signal === rule) && (level == null || depths.get(m.code) === level)
  );
  return (
    <section className={panel + ' space-y-4 text-sm tabular-nums'}>
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <b>
            {en ? 'All sectors' : '全市场扫描'} · {days.at(-1) || '—'}
          </b>
          <p className="mt-1 text-xs text-secondary-text">
            {en ? 'Loaded' : '已载入'} {done}/{total} · {en ? 'Failed' : '失败'} {failed.length} ·{' '}
            {en ? 'Pending' : '待扫'} {total - done - failed.length}
          </p>
        </div>
        <button
          disabled={running || pending}
          className={
            chip +
            ' bg-primary text-primary-foreground disabled:opacity-60 hover:opacity-80 hover:!bg-primary'
          }
          onClick={start}
        >
          {running || pending ? (en ? 'Scanning…' : '扫描中…') : en ? 'Scan all' : '扫描全部板块'}
        </button>
      </div>
      <div className="h-1.5 rounded-full bg-primary/10 overflow-hidden">
        <div className="bg-primary h-full" style={{ width: (100 * done) / (total || 1) + '%' }} />
      </div>
      {report.error && (
        <p className="text-amber-500">
          {en
            ? 'Scan failed. Check the source and retry.'
            : '扫描中断，请检查行情源或活跃市值数据。请稍后重试。'}
        </p>
      )}
      {failed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-amber-500">
            {en ? 'Unavailable sectors' : '查看日线缺失或不连续的板块'}
          </summary>
          {failed.map((x) => x.name + ' ' + x.code).join(' · ')}
        </details>
      )}
      {total === 0 ? (
        <p>{en ? 'Start the first scan.' : '请先扫描全部板块。'}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 items-center">
            {!backtest && (
              <select
                aria-label={en ? 'Session' : '交易日'}
                className="bg-card rounded-lg border border-border p-2"
                value={day}
                onChange={(e) => setDay(e.target.value)}
              >
                <option value="">
                  {en ? 'Latest' : '最新'} · {days.at(-1)}
                </option>
                {[...days].reverse().map((d) => (
                  <option key={d} value={d}>
                    {d} · {report.counts[d] || 0}
                  </option>
                ))}
              </select>
            )}
            {['', 'B1', 'B2'].map((r) => (
              <button key={r} className={chip + (rule === r ? ' ' + active : '')} onClick={() => setRule(r)}>
                {r || (en ? 'All' : '全部')}
              </button>
            ))}
            <div className="flex rounded-xl border border-border p-1" role="group" aria-label={en ? 'Sector level' : '板块层级'}>
              {[null, 0, 1, 2].map((lv) => (
                <button
                  key={lv == null ? 'all' : lv}
                  aria-pressed={level === lv}
                  title={
                    lv == null
                      ? (en ? 'Include style/region boards without hierarchy' : '包含无层级归属的风格/地域板块')
                      : (en ? `Level ${lv + 1} boards` : `仅${['一', '二', '三'][lv]}级细分板块`)
                  }
                  className={chip + ' !px-2 ' + (level === lv ? active : '')}
                  onClick={() => setLevel(lv)}
                >
                  {lv == null ? (en ? 'All' : '全部') : en ? `L${lv + 1}` : `${['一', '二', '三'][lv]}级`}
                </button>
              ))}
            </div>
          </div>
          <p className="text-secondary-text text-xs">
            {en ? 'Eligible in this category' : '当前分类可计算'} {eligible} ·{' '}
            {en
              ? 'Loaded sectors only. Missing data excluded.'
              : '仅统计已加载且满 114 根日线的板块，缺失不计入。'}
          </p>
          {backtest ? (
            <>
              <p>
                {days[0]} — {days.at(-1)} ·{' '}
                {en
                  ? 'Next open to Nth close, gross index returns. Each signal counts separately.'
                  : '次日开盘至第 N 日收盘，指数收益未扣费。逐次统计，重叠信号独立计数，未满期剔除。'}
              </p>
              <table className="w-full text-right text-sm">
                <thead className="text-secondary-text">
                  <tr>
                    {(en
                      ? ['Rule', 'Days', 'N', 'Win', 'Mean']
                      : ['信号', '天数', '样本', '胜率', '平均收益']
                    ).map((t) => (
                      <th key={t} className="py-2 first:text-left">
                        {t}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.stats
                    .filter((s) => !rule || s.signal === rule)
                    .map((s) => (
                      <tr key={s.signal + s.period} className="border-t border-border">
                        <td className="py-3 text-primary text-left">{s.signal}</td>
                        <td>{s.period}</td>
                        <td>{s.count}</td>
                        <td>{percent(s.win)}</td>
                        <td className={color(s.mean)}>{percent(s.mean)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </>
          ) : (
            <>
              <p>
                {report.day} · {eligible ? matches.length : '—'} {en ? 'signals' : '个信号'} ·{' '}
                {en ? '5 / 10 / 20 / 30 session returns' : '后 5 / 10 / 20 / 30 日收益'}
              </p>
              {!eligible && <p>{en ? 'No eligible data' : '当前分类暂无可计算样本'}</p>}
              {matches.map((m) => (
                <button
                  key={m.code + m.signal}
                  onClick={() => pick(m)}
                  className="w-full flex flex-wrap items-center justify-between gap-2 border-t border-border py-3 hover:text-primary"
                >
                  <span>
                    <b className="text-primary">{m.signal}</b> {m.name} {m.code}
                  </span>
                  <span className="grid grid-cols-4 gap-2 text-xs">
                    {[5, 10, 20, 30].map((n) => (
                      <span className={color(m.returns[n])} key={n}>
                        {percent(m.returns[n])}
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}

type Member = Sector & { verified: boolean; signals: string[]; change: number | null };
function Members({ url, sector, limit }: { url: string; sector: Sector; limit?: number }) {
  const en = useUiLanguage().language === 'en';
  const [only, setOnly] = useState(false);
  const { data, failed, retry } = useSnapshot<Member>(url + '/members?code=' + sector.code);
  if (!data)
    return (
      <div className={panel}>
        {failed ? (
          <button onClick={retry}>{en ? 'Unavailable · Retry' : '名单暂不可用 · 点击重试'}</button>
        ) : en ? (
          'Loading…'
        ) : (
          '读取成分股…'
        )}
      </div>
    );
  if (!data.items.length)
    return <div className={panel}>{sector.name} · {en ? 'No constituent mapping available' : '暂无通达信成分映射'}</div>;
  const hits = data.items.filter((s) => s.signals.length);
  const byChange = (a: Member, b: Member) => (b.change ?? -999) - (a.change ?? -999);
  const pool = (limit != null
    ? (only ? [...hits].sort(byChange) : [...data.items].sort(byChange))
    : only ? hits : data.items
  ).slice(0, limit);
  return (
    <section className={panel + ' text-sm'}>
      <h2 className="font-bold text-lg">
        {sector.name} · {en ? 'Member signals' : '板块内选股'}
        {limit != null && (
          <small className="ml-1 text-secondary-text font-normal">
            {en ? `top ${limit}` : `前 ${limit}`}
          </small>
        )}
      </h2>
      <p className={data.complete ? "my-3 text-secondary-text" : "my-3 text-amber-500"}>
        {en ? 'TDX constituents' : '通达信成分股'} · {data.fetched}
        {!data.complete && (en ? ' · File limit, possibly incomplete' : ' · 已达文件上限，名单可能不完整')} ·{' '}
        {data.items.length} {en ? 'stocks' : '只'}
      </p>
      <p className="text-secondary-text">
        {data.day} · {en ? 'Local B1/B2 matches' : '本地 B1/B2 命中'} {hits.length}
      </p>
      <label className="my-3 flex gap-2">
        <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
        {en ? 'Matches only' : '仅看命中'}
      </label>
      {pool.map((s) => (
        <div key={s.code} className="flex items-center justify-between gap-2 border-t border-border py-3">
          <WatchlistLink code={s.code} name={s.name}>
            <small>{s.code}</small>
          </WatchlistLink>
          <span className={color(s.change)}>{percent(s.change)}</span>
          <b className="text-primary">
            {s.signals.join('/') || (s.verified ? '—' : en ? 'Unknown' : '未验证')}
          </b>
        </div>
      ))}
    </section>
  );
}

function Detail({ sector, url, initial }: { sector: Sector; url: string; initial?: Match }) {
  const { language } = useUiLanguage();
  const en = language === 'en';
  const { data, failed, retry } = useSnapshot<Bar>(
    url + '?code=' + sector.code + (initial ? '&scanned=true' : ''),
  );
  const [focus, setFocus] = useState<{ date: string; label: string } | null>(
    initial ? { date: initial.day, label: initial.signal } : null,
  );
  const last = data?.items.at(-1);
  if (!data || !last)
    return (
      <div className={panel}>
        {failed ? (
          <button className={chip} onClick={retry}>
            {en ? 'Missing or incomplete history · Retry' : '日线缺失或不连续 · 点击重试'}
          </button>
        ) : (
          sector.name + (en ? ' · Loading…' : ' · 正在获取日线…')
        )}
      </div>
    );
  const signals = data.items.flatMap((b) =>
    b.signals.map((label) => ({
      date: b.date,
      label,
      detail: label,
      color: label === 'B1' ? '#459aff' : '#e99d29',
    })),
  );
  const change = last.change;
  return (
    <section className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-bold">
            {sector.name} <small className="text-secondary-text font-normal">{sector.code}</small>
          </h2>
          <p className="text-xs text-secondary-text">
            {last.date} · {data.items.length} {en ? 'daily bars' : '根日线'}
          </p>
        </div>
        <div className="text-xl font-semibold tabular-nums">
          {last.close.toFixed(2)}{' '}
          {change != null && (
            <span className={change > 0 ? 'text-red-500' : change < 0 ? 'text-emerald-500' : ''}>
              {change > 0 ? '+' : ''}
              {change.toFixed(2)}%
            </span>
          )}
        </div>
      </header>
      {initial && (
        <p className="text-primary text-sm">
          {en ? 'Scan history' : '扫描快照'} · {initial.day} {initial.signal}
        </p>
      )}
      {data.stale && (
        <p className="text-amber-500">{en ? 'Update failed · cached data' : '正在显示上次扫描行情，请检查更新'}</p>
      )}
      <div className="my-4 flex items-center gap-2 overflow-x-auto whitespace-nowrap border-y border-border py-2 text-xs text-secondary-text">
        <button className={chip + (focus ? '' : ' ' + active)} onClick={() => setFocus(null)}>
          {en ? 'Latest' : '最新'} ·{' '}
          {last.signals.join('/') ||
            (data.items.length < 114 ? (en ? 'Insufficient data' : '样本不足') : en ? 'No signal' : '无信号')}
        </button>
        {[...signals].reverse().map((s) => (
          <button
            key={s.date + s.label}
            className={chip + (focus?.date === s.date && focus.label === s.label ? ' ' + active : '')}
            onClick={() => setFocus(s)}
          >
            <b style={{ color: s.color }}>{s.label}</b> {s.date}
          </button>
        ))}
      </div>
      <IndexChart
        bars={data.items}
        indicators={data.items}
        ma={false}
        trend
        regimes={false}
        subs={subs}
        brickVersion="original"
        unit={en ? 'pts' : '点'}
        signals={signals.filter((s) => s.date !== focus?.date || s.label !== focus.label)}
        focusSignal={focus}
        initialWindowMonths={12}
        fitDesktopViewport="all"
      />
    </section>
  );
}

export default function SectorsPage() {
  const { language } = useUiLanguage();
  const en = language === 'en';
  const [tab, setTab] = useState(0);
  const [initial, setInitial] = useState<Match>();
  const params = new URLSearchParams(window.location.search);
  const [kind, setKind] = useState(params.get('kind') === 'concept' ? 'concept' : 'industry');
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<number | null>(null);
  const [selected, setSelected] = useState(params.get('code') ?? '');
  const url = '/api/v1/index-board/sectors/' + kind;
  const flowView = tab === 4;
  const flowKind: 'industry' | 'concept' = kind === 'concept' ? 'concept' : 'industry';
  const { data, failed, retry } = useSnapshot<Sector>(
    '/api/v1/index-board/sectors/' + (flowView ? flowKind : kind)
  );
  const { data: treeData } = useSnapshot<TreeNode>('/api/v1/index-board/sectors/tree?kind=' + kind);
  const depths = useMemo(() => {
    const map = new Map<string, number>();
    const walk = (nodes: TreeNode[], d: number) => {
      for (const n of nodes) {
        map.set(n.code, d);
        walk(n.children, d + 1);
      }
    };
    walk((treeData as Snapshot<TreeNode> | undefined)?.items ?? [], 0);
    return map;
  }, [treeData]);
  const hierarchical = kind === 'industry' || kind === 'concept';
  const { data: flowData } = useSnapshot<FlowRow>(
    hierarchical ? '/api/v1/index-board/sectors/' + kind + '/moneyflow-self?period=today' : ''
  );
  const changeByCode = useMemo(() => {
    const map = new Map<string, number>();
    (flowData?.items ?? []).forEach((r) => map.set(r.code, r.change ?? -999));
    return map;
  }, [flowData]);
  const items = data?.items ?? [];
  const sector =
    items.find((s) => s.code === selected) ??
    items.find((s) => s.name === (kind === 'industry' ? '半导体' : '机器人概念')) ??
    items[0];
  const matches = items
    .filter(
      (s) =>
        (s.name + s.code).toLowerCase().includes(query.trim().toLowerCase()) &&
        (!hierarchical || level == null || depths.get(s.code) === level)
    )
    .sort((a, b) => (changeByCode.get(b.code) ?? -999) - (changeByCode.get(a.code) ?? -999));
  return (
    <div className="h-full overflow-auto p-3 md:p-6 text-foreground">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{en ? 'Sector strategies' : '板块战法'}</h1>
          <p className="text-xs text-secondary-text mt-1">
            {en
              ? 'Tongdaxin · End of day · Twelve months · Local B1/B2'
              : '通达信盘后指数 · 近十二个月 · 本地 B1 / B2 战法'}
          </p>
        </div>
        <div className="rounded-xl border border-border p-1">
          {(flowView ? ['industry', 'concept'] : ['industry', 'concept', 'style', 'region']).map((k, i) => (
            <button
              key={k}
              aria-pressed={k === kind}
              className={chip + ' !px-2 ' + (k === kind ? ' ' + active : '')}
              onClick={() => {
                setInitial(undefined);
                setKind(k);
                setQuery('');
                setLevel(null);
                setSelected('');
              }}
            >
              {(en ? ['Industry', 'Theme', 'Style', 'Region'] : ['行业', '概念', '风格', '地域'])[i]}{' '}
              {k === kind && data && items.length}
            </button>
          ))}
        </div>
      </header>
      <nav className="flex mb-3 overflow-auto whitespace-nowrap">
        {(en
          ? ['Chart', 'Signals', 'Backtest', 'Members', 'Money flow']
          : ['板块行情', '每日信号', '历史回测', '板块内选股', '资金排行']
        ).map((t, i) => (
          <button
            key={i}
            className={chip + ' !px-2 ' + (tab === i ? active : '')}
            onClick={() => {
              setInitial(undefined);
              setTab(i);
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {flowView ? (
        <Moneyflow
          key={flowKind}
          kind={flowKind}
          onOpen={(name) => {
            const target = items.find((s) => s.name === name);
            if (target) {
              setInitial(undefined);
              setQuery('');
              setSelected(target.code);
              setTab(0);
            }
          }}
        />
      ) : tab === 1 || tab === 2 ? (
        <Research
          key={kind + tab}
          url={url}
          backtest={tab === 2}
          pick={(s) => {
            setQuery('');
            setSelected(s.code);
            setInitial(s);
            setTab(0);
          }}
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside className={panel}>
            <label className="flex items-center gap-2 rounded-lg border border-border px-2 py-2">
              <Search size={16} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full min-w-0 bg-transparent text-sm outline-none"
                placeholder={en ? 'Name or code' : '搜索板块名称或代码'}
              />
            </label>
            {hierarchical && (
              <div className="mt-2 grid grid-cols-4 gap-0.5" role="group" aria-label={en ? 'Sector level' : '板块层级'}>
                {[null, 0, 1, 2].map((lv) => (
                  <button
                    key={lv == null ? 'all' : lv}
                    aria-pressed={level === lv}
                    title={
                      lv == null
                        ? undefined
                        : (en ? `Level ${lv + 1} boards only` : `仅${['一', '二', '三'][lv]}级细分板块`)
                    }
                    className={chip + ' !px-0 !py-1 whitespace-nowrap text-center text-xs ' + (level === lv ? active : '')}
                    onClick={() => setLevel(lv)}
                  >
                    {lv == null ? (en ? 'All' : '全部') : en ? `L${lv + 1}` : `${['一', '二', '三'][lv]}级`}
                    {lv != null && (
                      <small className="ml-0.5 text-[10px] text-secondary-text">
                        {items.filter((s) => depths.get(s.code) === lv).length}
                      </small>
                    )}
                  </button>
                ))}
              </div>
            )}
            {data?.stale && items.length > 0 && <p>{en ? 'Cached list' : '正在显示缓存目录'}</p>}
            <div className="mt-3 flex overflow-auto gap-1 lg:flex-col lg:max-h-[70vh]">
              {matches.map((s) => (
                <button
                  key={s.code}
                  className={
                    chip +
                    ' block w-full text-left leading-tight ' +
                    (sector.code === s.code ? active : '')
                  }
                  onClick={() => {
                    setSelected(s.code);
                    setInitial(undefined);
                  }}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate">{s.name}</span>
                    {changeByCode.get(s.code) != null && (
                      <small
                        className={
                          'shrink-0 tabular-nums ' +
                          ((changeByCode.get(s.code) as number) > 0
                            ? 'text-red-500'
                            : (changeByCode.get(s.code) as number) < 0
                              ? 'text-emerald-500'
                              : 'text-secondary-text')
                        }
                      >
                        {(changeByCode.get(s.code) as number) > 0 ? '+' : ''}
                        {(changeByCode.get(s.code) as number).toFixed(2)}%
                      </small>
                    )}
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2 text-secondary-text">
                    <small className="text-primary/60">
                      {hierarchical && depths.get(s.code) != null
                        ? `${['一', '二', '三'][depths.get(s.code) as number]}级`
                        : (en
                          ? { industry: 'Industry', concept: 'Theme', style: 'Style', region: 'Region' }[kind]
                          : { industry: '行业', concept: '概念', style: '风格', region: '地域' }[kind])}
                    </small>
                    <small className="tabular-nums">{s.code}</small>
                  </span>
                </button>
              ))}
              {!matches.length &&
                (failed ? (
                  <button onClick={retry}>{en ? 'Unavailable · Retry' : '目录获取失败 · 点击重试'}</button>
                ) : (
                  <p className="text-sm text-secondary-text">
                    {data ? (!items.length ? (en ? 'Run a scan in Signals' : '请在每日信号中扫描全部板块') : en ? 'No results' : '未找到板块') : en ? 'Loading…' : '正在加载板块…'}
                  </p>
                ))}
            </div>
          </aside>
          {sector &&
            (tab === 3 ? (
              <Members key={kind + sector.code} sector={sector} url={url} />
            ) : (
              <Detail
                key={kind + sector.code + (initial?.day || '')}
                initial={initial}
                sector={sector}
                url={url}
              />
            ))}
        </div>
      )}
    </div>
  );
}
