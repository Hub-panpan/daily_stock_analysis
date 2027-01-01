import { useEffect, useState } from 'react';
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
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const [revision, refresh] = useState(0);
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
  const matches = report.matches.filter((m) => !rule || m.signal === rule);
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
function Members({ url, sector }: { url: string; sector: Sector }) {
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
  return (
    <section className={panel + ' text-sm'}>
      <h2 className="font-bold text-lg">
        {sector.name} · {en ? 'Member signals' : '板块内选股'}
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
      {(only ? hits : data.items).map((s) => (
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
        initialWindowMonths={4}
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
  const [selected, setSelected] = useState(params.get('code') ?? '');
  const url = '/api/v1/index-board/sectors/' + kind;
  const { data, failed, retry } = useSnapshot<Sector>(tab === 1 || tab === 2 ? '' : url);
  const items = data?.items ?? [];
  const sector =
    items.find((s) => s.code === selected) ??
    items.find((s) => s.name === (kind === 'industry' ? '半导体' : '机器人概念')) ??
    items[0];
  const matches = items.filter((s) => (s.name + s.code).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="h-full overflow-auto p-3 md:p-6 text-foreground">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{en ? 'Sector strategies' : '板块战法'}</h1>
          <p className="text-xs text-secondary-text mt-1">
            {en
              ? 'Tongdaxin · End of day · Six months · Local B1/B2'
              : '通达信盘后指数 · 近六个月 · 本地 B1 / B2 战法'}
          </p>
        </div>
        <div className="rounded-xl border border-border p-1">
          {['industry', 'concept', 'style', 'region'].map((k, i) => (
            <button
              key={k}
              aria-pressed={k === kind}
              className={chip + ' !px-2 ' + (k === kind ? ' ' + active : '')}
              onClick={() => {
                setInitial(undefined);
                setKind(k);
                setQuery('');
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
          ? ['Chart', 'Signals', 'Backtest', 'Members']
          : ['板块行情', '每日信号', '历史回测', '板块内选股']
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
      {tab === 1 || tab === 2 ? (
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
            {data?.stale && items.length > 0 && <p>{en ? 'Cached list' : '正在显示缓存目录'}</p>}
            <div className="mt-3 flex overflow-auto gap-1 lg:flex-col lg:max-h-[70vh]">
              {matches.map((s) => (
                <button
                  key={s.code}
                  className={
                    chip +
                    ' flex shrink-0 justify-between items-center gap-2 ' +
                    (sector.code === s.code ? active : '')
                  }
                  onClick={() => {
                    setSelected(s.code);
                    setInitial(undefined);
                  }}
                >
                  {s.name}
                  <small className="text-secondary-text">{s.code}</small>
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
