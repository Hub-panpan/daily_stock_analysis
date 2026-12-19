import { useEffect, useState } from 'react';
import { BarChart3, RefreshCw, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import apiClient from '../api';
import { analysisApi } from '../api/analysis';
import { indexBoardApi, type IndexHistory, type IndexKey } from '../api/indexBoard';
import VibeReviewSections from '../components/daily-review/VibeReviewSections';
import { MarketReviewReportView } from '../components/report/MarketReviewReportView';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import type { TaskStatus } from '../types/analysis';

interface ReviewData {
  trade_date: string | null;
  completed_session: string;
  vibe_enabled?: boolean;
  vibe_page_url?: string | null;
  breadth: { up: number; down: number; flat: number; count: number; amount_count: number; turnover: number | null; distribution: number[] };
  sentiment: { trade_date: string; metrics: Record<string, unknown> } | null;
}

const indexKeys: IndexKey[] = ['sh', 'sz', 'star50', 'growth'];
const buckets = ['< −5%', '−5% ～ −2%', '−2% ～ 0', '0', '0 ～ 2%', '2% ～ 5%', '> 5%'];
const sentimentKeys = ['limit_up_count', 'limit_down_count', 'broken_count', 'max_consecutive'];

export default function DailyReviewPage({ localOnly = false }: { localOnly?: boolean }) {
  const { language: uiLanguage } = useUiLanguage();
  const english = uiLanguage === 'en';
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState<ReviewData | null>(null);
  const [indices, setIndices] = useState<IndexHistory[]>([]);
  const [failedIndices, setFailedIndices] = useState(0);
  const [summaryRevision, setSummaryRevision] = useState(-1);
  const [indicesRevision, setIndicesRevision] = useState(-1);
  const [taskId, setTaskId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [report, setReport] = useState<TaskStatus>();
  const [error, setError] = useState('');
  const summaryBusy = summaryRevision !== revision;
  const indicesBusy = localOnly && indicesRevision !== revision;
  const busy = summaryBusy || indicesBusy;

  useEffect(() => {
    const request = new AbortController();
    void apiClient.get<ReviewData>('/api/v1/market-sentiment/daily-review', { signal: request.signal })
      .then(response => {
        if (!request.signal.aborted) setReview(response.data);
      }, () => {
        if (!request.signal.aborted) setReview(null);
      })
      .finally(() => {
        if (!request.signal.aborted) setSummaryRevision(revision);
      });

    if (!localOnly) return () => request.abort();

    let failures = 0;
    void Promise.all(indexKeys.map(async key => {
      try {
        const item = await indexBoardApi.history(key, 'daily', '1y', request.signal);
        if (request.signal.aborted) return;
        setIndices(previous => [...previous.filter(index => index.key !== key), item]
          .sort((left, right) => indexKeys.indexOf(left.key) - indexKeys.indexOf(right.key)));
      } catch {
        if (request.signal.aborted) return;
        failures += 1;
        setIndices(previous => previous.filter(index => index.key !== key));
      }
    })).then(() => {
      if (request.signal.aborted) return;
      setFailedIndices(failures);
      setIndicesRevision(revision);
    });
    return () => request.abort();
  }, [localOnly, revision]);

  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    let timer: number | undefined;
    const started = Date.now();
    async function poll(id: string) {
      try {
        const task = await analysisApi.getStatus(id);
        if (cancelled) return;
        if (task.status === 'completed') {
          setReport(task);
          setTaskId(undefined);
        } else if (task.status === 'failed' || task.status === 'cancelled') {
          setError(task.error || (english ? 'Review failed' : '复盘任务未完成'));
          setTaskId(undefined);
        } else if (Date.now() - started > 600_000) {
          setError(english ? 'The review is still running. Check report history later.' : '复盘仍在执行，请稍后查看首页的报告历史。');
          setTaskId(undefined);
        } else {
          timer = window.setTimeout(() => void poll(id), 2500);
        }
      } catch {
        if (!cancelled) {
          setError(english ? 'Unable to check review status' : '暂时无法查询复盘进度');
          setTaskId(undefined);
        }
      }
    }
    void poll(taskId);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [taskId, english]);

  async function generate() {
    setSubmitting(true);
    setError('');
    try {
      const accepted = await analysisApi.triggerMarketReview({ sendNotification: false });
      setTaskId(accepted.taskId);
    } catch (err) {
      setError(err instanceof Error ? err.message : english ? 'Unable to start review' : '无法发起复盘');
    } finally {
      setSubmitting(false);
    }
  }

  const host = window.location.hostname;
  const localBrowser = ['127.0.0.1', 'localhost', '[::1]'].includes(host)
    || /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.[0-9.]+$/.test(host);
  // The bridge supplies a validated loopback URL. Embed the app root, not its review subroute.
  const vibePageUrl = localBrowser && review?.vibe_page_url
    ? new URL('/', review.vibe_page_url).href : null;

  if (!localOnly && !vibePageUrl && review?.vibe_enabled) {
    return <main className="mx-auto w-full max-w-7xl space-y-4 px-3 pb-8 md:px-6">
      <header className="flex flex-wrap items-center gap-3 border-b border-subtle py-3">
        <h1 className="mr-auto text-lg font-semibold">Vibe Research</h1>
        <Link to="/daily-review/local" className="text-sm text-primary hover:underline">
          {english ? 'Daily review' : '每日复盘'}
        </Link>
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}
          className="rounded-lg border border-subtle px-3 py-2 text-sm hover:bg-hover">
          {english ? 'Refresh' : '刷新数据'}
        </button>
      </header>
      <VibeReviewSections revision={revision} />
    </main>;
  }

  if (!localOnly && !vibePageUrl) {
    return (
      <div role="status" className="flex min-h-32 items-center justify-center text-sm text-secondary-text">
        {summaryBusy
          ? (english ? 'Loading Vibe Research…' : '正在加载 Vibe Research…')
          : (english ? 'Vibe Research is unavailable.' : 'Vibe Research 暂时无法打开。')}
      </div>
    );
  }

  if (vibePageUrl && !localOnly) {
    return (
      <main className="flex h-[calc(100dvh-5rem)] min-h-0 w-full flex-col lg:h-[calc(100dvh-2rem)]">
        <nav className="flex items-center justify-end gap-4 pb-2 text-xs text-primary">
          <Link to="/daily-review/local">{english ? 'Local review' : '本地复盘'}</Link>
          <a href={vibePageUrl} target="_blank" rel="noreferrer">{english ? 'Open Vibe Research ↗' : '新窗口打开 Vibe Research ↗'}</a>
        </nav>
        <iframe src={vibePageUrl} title="Vibe Research Daily Review"
          className="min-h-0 w-full flex-1 rounded-lg border border-subtle bg-surface" />
      </main>
    );
  }

  const breadth = review?.breadth;
  const peak = Math.max(1, ...(breadth?.distribution ?? []));
  const number = (value: unknown) => typeof value === 'number' ? value.toLocaleString(english ? 'en-US' : 'zh-CN') : '—';
  const panel = 'rounded-xl border border-subtle bg-surface/60 p-4 md:p-5';

  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 px-3 pb-8 md:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle py-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{english ? 'Daily review' : '每日复盘'}</h1>
          <p className="mt-1 text-xs text-secondary-text">{english ? 'A-share close' : 'A 股收盘'}{review ? ` · ${review.trade_date ?? review.completed_session}` : ''}</p>
        </div>
        {vibePageUrl && localOnly && <Link to="/daily-review" className="text-sm text-primary hover:underline">
          {english ? 'Vibe Research review' : '切换到 Vibe Research 原版'}
        </Link>}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)} className="inline-flex items-center gap-2 rounded-lg border border-subtle px-3 py-2 text-sm hover:bg-hover disabled:opacity-60">
          <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
          {busy ? (english ? 'Loading' : '加载中') : (english ? 'Refresh' : '刷新数据')}
        </button>
      </header>

      <section className={panel}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">{english ? 'Major indices' : '主要指数'}</h2>
          <Link to="/indices" className="text-xs text-primary hover:underline">{english ? 'Index charts' : '查看指数 K 线'}</Link>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {indices.map(index => {
            const bar = index.latest;
            const pct = index.change_pct;
            const tone = pct == null || pct === 0 ? 'text-secondary-text' : pct > 0 ? 'text-price-up' : 'text-price-down';
            return <div key={index.key} className="border-t border-subtle py-3">
              <p className="text-xs text-secondary-text">{index.name}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{number(bar?.close)}</p>
              <p className={`mt-1 text-xs tabular-nums ${tone}`}>{pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`}</p>
              <p className="mt-1 text-[11px] text-muted-text">{bar?.date ?? '—'}</p>
            </div>;
          })}
        </div>
        {(indicesBusy || !indices.length || failedIndices > 0) && <p className="text-xs text-secondary-text" role="status">{indicesBusy ? (english ? 'Loading indices…' : '正在读取指数…') : (english ? 'Some index data is unavailable' : '部分指数行情暂未取到')}</p>}
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className={panel}>
          <h2 className="flex items-center gap-2 text-sm font-semibold"><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />{english ? 'Market breadth' : '市场涨跌分布'}</h2>
          {breadth?.count ? <>
            <div className="mt-4 grid grid-cols-3 gap-2 text-sm tabular-nums">
              <span className="text-price-up">{english ? 'Up' : '上涨'} {number(breadth.up)}</span>
              <span className="text-price-down">{english ? 'Down' : '下跌'} {number(breadth.down)}</span>
              <span className="text-secondary-text">{english ? 'Flat' : '平盘'} {number(breadth.flat)}</span>
            </div>
            <div className="mt-4 grid grid-cols-7 gap-1.5">
              {breadth.distribution.map((count, i) => <div key={buckets[i]} className="min-w-0 text-center">
                <div className="flex h-24 flex-col justify-end">
                  <span className="mb-1 text-[10px] tabular-nums text-secondary-text">{number(count)}</span>
                  <div className={`mx-auto w-full max-w-12 rounded-t-sm ${i < 3 ? 'bg-[var(--home-price-down)]' : i > 3 ? 'bg-[var(--home-price-up)]' : 'bg-slate-400/65'}`} style={{ height: `${count / peak * 76}%` }} />
                </div>
                <p className="mt-2 text-[9px] text-secondary-text">{buckets[i]}</p>
              </div>)}
            </div>
            <p className="mt-4 border-t border-subtle pt-3 text-xs text-secondary-text">
              {english ? 'Local closes' : '本地收盘行情'} · {review?.trade_date} · {number(breadth.count)} {english ? 'stocks' : '只股票'}
              {breadth.turnover != null && ` · ${english ? 'Recorded turnover' : '已记录成交额'} ${(breadth.turnover / 1e8).toFixed(1)} ${english ? '× ¥100m' : '亿元'}`}
            </p>
          </> : <p role="status" className="mt-4 text-sm text-secondary-text">{summaryBusy ? (english ? 'Loading…' : '正在读取日线…') : (english ? 'No local closing data available' : '暂无可用的本地收盘行情')}</p>}
        </section>

        <section className={panel}>
          <h2 className="text-sm font-semibold">{english ? 'Short-term sentiment' : '短线情绪'}</h2>
          {review?.sentiment ? <>
            <p className="mt-2 text-xs text-secondary-text">{review.sentiment.trade_date}</p>
            <div className="mt-4 grid grid-cols-2 gap-4">
              {sentimentKeys.map((key, i) => <div key={key} className="border-t border-subtle pt-3">
                <p className="text-xs text-secondary-text">{(english ? ['Limit up', 'Limit down', 'Broken limits', 'Longest streak'] : ['涨停', '跌停', '炸板', '最高连板'])[i]}</p>
                <p className="mt-1 text-lg font-semibold tabular-nums">{number(review.sentiment?.metrics[key])}</p>
              </div>)}
            </div>
            {Object.entries((review.sentiment.metrics.limit_up_ladder || {}) as Record<string, number>).map(([level, count]) =>
              <p key={level} className="mt-2 flex justify-between text-xs text-secondary-text"><span>{level} {english ? 'consecutive' : '板'}</span><span>{number(count)}</span></p>)}
          </> : <p className="mt-4 text-sm text-secondary-text" role="status">{summaryBusy ? (english ? 'Loading…' : '正在读取快照…') : (english ? 'No saved closing sentiment snapshot' : '本地暂无收盘情绪快照')}</p>}
        </section>
      </div>

      {review?.vibe_enabled && <VibeReviewSections revision={revision} />}

      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">{english ? 'AI market review' : 'AI 大盘复盘'}</h2>
          <button type="button" disabled={submitting || !!taskId} onClick={() => void generate()} className="inline-flex items-center gap-2 rounded-lg border border-primary/40 px-3 py-2 text-sm text-primary hover:bg-hover disabled:opacity-60">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {submitting || taskId ? (english ? 'Generating…' : '正在生成…') : (english ? 'Generate review' : '生成复盘')}
          </button>
        </div>
        {error && <p className="mt-3 text-sm text-red-500" role="alert">{error}</p>}
        {report && <div className="mt-4">
          {report.marketReviewReport ? <MarketReviewReportView content={report.marketReviewReport} payload={report.marketReviewPayload} /> :
            <p role="status" className="text-sm text-secondary-text">{english ? 'The task completed without a report.' : '任务已结束，暂无复盘正文。'}</p>}
        </div>}
      </section>
    </main>
  );
}
