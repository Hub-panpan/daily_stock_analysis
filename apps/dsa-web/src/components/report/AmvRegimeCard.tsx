import type React from 'react';
import { useEffect, useState } from 'react';
import { indexBoardApi } from '../../api/indexBoard';
import type { IndexHistory } from '../../api/indexBoard';
import type { ReportLanguage } from '../../types/analysis';
import { getReportText, normalizeReportLanguage } from '../../utils/reportLanguage';
import { Card } from '../common';

const STRIP_DAYS = 40;
const BULL_COLOR = '#ef4444';
const BEAR_COLOR = '#16a085';

const formatSignedPct = (value: number, digits = 2) =>
  `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`;

/**
 * Resolve the report's analysis date (YYYY-MM-DD, China market calendar) so the card replays the
 * AMV regime frozen at that moment instead of showing the latest imported data.
 */
const toAnalysisDate = (value?: string | null): string | null => {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const direct = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (direct && !/[zZ]$/.test(raw)) return direct[1];
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return direct ? direct[1] : null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(parsed);
};

/** A-share market-only card: copies the market sentiment rail card and shows the AMV bull/bear regime. */
export const AmvRegimeCard: React.FC<{
  language?: ReportLanguage | string | null;
  /** Report analysis timestamp; when present the card replays the AMV state as of that date. */
  asOf?: string | null;
}> = ({ language, asOf }) => {
  const reportLanguage = normalizeReportLanguage(language);
  const text = getReportText(reportLanguage).activeMarketValue;
  const analysisDate = toAnalysisDate(asOf);
  const [data, setData] = useState<IndexHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Delay the skeleton so fast responses render data directly without a flash.
  const [skeletonKey, setSkeletonKey] = useState<number | null>(null);
  const showSkeleton = loading && skeletonKey === reloadKey;

  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setSkeletonKey(reloadKey), 150);
    return () => window.clearTimeout(timer);
  }, [loading, reloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    indexBoardApi.history('amv', 'daily', '1y', controller.signal, analysisDate)
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reloadKey, analysisDate]);

  const latest = data?.latest ?? null;
  const change = data?.change_pct ?? null;
  const regime = data?.regime ?? null;
  const thresholds = regime?.thresholds ?? null;
  const strip = (data?.data ?? []).slice(-STRIP_DAYS).map(bar => bar.regime ?? null);
  const hasStrip = strip.some(kind => kind === 0 || kind === 1);

  const longPct = thresholds ? thresholds.long_daily * 100 : null;
  const shortPct = thresholds ? thresholds.short_daily * 100 : null;
  const twoDayPct = thresholds ? thresholds.long_2d * 100 : null;

  let scale: {
    markerPct: number; bearPct: number; bullPct: number;
  } | null = null;
  if (shortPct != null && longPct != null && change != null) {
    const low = Math.min(shortPct - 1, -5);
    const high = Math.max(longPct + 1, 5);
    const span = high - low;
    const clamp = (value: number) => Math.min(high, Math.max(low, value));
    scale = {
      markerPct: Math.min(97, Math.max(3, ((clamp(change) - low) / span) * 100)),
      bearPct: (Math.max(0, shortPct - low) / span) * 100,
      bullPct: (Math.max(0, high - longPct) / span) * 100,
    };
  }

  return (
    <Card variant="bordered" padding="md" className="home-panel-card home-rail-card !overflow-visible">
      <div className="space-y-3 text-left">
        <h3 className="text-sm font-medium tracking-wide text-foreground">{text.title}</h3>

        {loading && (
          <div
            data-testid="amv-skeleton"
            aria-hidden="true"
            className={`space-y-3 transition-opacity duration-150 ${showSkeleton ? 'opacity-100' : 'opacity-0'}`}
          >
            <div className="amv-skeleton-sweep space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <div className="amv-skeleton-pulse h-7 w-3/5 rounded-md bg-muted" />
                <div className="amv-skeleton-pulse h-4 w-12 rounded bg-muted" style={{ animationDelay: '120ms' }} />
              </div>
              <div className="amv-skeleton-pulse h-7 w-full rounded-lg bg-muted" style={{ animationDelay: '60ms' }} />
              <div className="amv-skeleton-pulse h-4 w-2/5 rounded bg-muted" style={{ animationDelay: '180ms' }} />
            </div>
            <div>
              <div className="amv-skeleton-pulse mb-1.5 h-3 w-1/3 rounded bg-muted" />
              <div className="flex h-5 items-stretch gap-px overflow-hidden rounded">
                {Array.from({ length: STRIP_DAYS }, (_, index) => (
                  <span
                    key={index}
                    className="amv-skeleton-pulse min-w-0 flex-1 rounded-[1px] bg-muted"
                    style={{ animationDelay: `${index * 22}ms` }}
                  />
                ))}
              </div>
            </div>
            <div>
              <div className="amv-skeleton-pulse mb-1 h-3 w-1/3 rounded bg-muted" />
              <div className="pt-4">
                <div className="amv-skeleton-pulse h-2.5 w-full rounded bg-muted" />
              </div>
              <div className="mt-1 flex justify-between gap-2">
                <div className="amv-skeleton-pulse h-3 w-1/4 rounded bg-muted" />
                <div className="amv-skeleton-pulse h-3 w-1/4 rounded bg-muted" style={{ animationDelay: '120ms' }} />
              </div>
              <div className="amv-skeleton-pulse mt-1.5 h-3 w-2/5 rounded bg-muted" style={{ animationDelay: '180ms' }} />
            </div>
          </div>
        )}

        {!loading && failed && (
          <div className="space-y-2">
            <p className="text-xs text-secondary-text">{text.loadFailed}</p>
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline"
              onClick={() => {
                setLoading(true);
                setFailed(false);
                setReloadKey(key => key + 1);
              }}
            >
              {text.retry}
            </button>
          </div>
        )}

        {!loading && !failed && !latest && (
          <p className="text-xs text-secondary-text">{text.noData}</p>
        )}

        {!loading && !failed && latest && (
          <div className="amv-card-enter space-y-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-2xl font-medium leading-none tabular-nums text-foreground">
                {latest.close.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className="text-xs text-secondary-text">{text.unit}</span>
              <span
                className="ml-auto text-sm font-medium tabular-nums"
                style={{ color: change == null ? undefined : change >= 0 ? BULL_COLOR : BEAR_COLOR }}
              >
                {change == null ? '—' : formatSignedPct(change)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {regime ? (
                <>
                  <span
                    className={`flex w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-xs leading-tight ${regime.kind === 1
                      ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'}`}
                  >
                    <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                    <strong className="text-sm font-bold">{regime.kind === 1 ? text.bull : text.bear}</strong>
                    <span className="border-l border-current/25 pl-2 tabular-nums">
                      {text.dayCount.replace('{days}', String(regime.days))}
                    </span>
                  </span>
                  <span className="text-[11px] tabular-nums text-secondary-text">
                    {text.startAt.replace('{date}', regime.start.slice(5))}
                    {data?.coverage_end && (
                      <span className="ml-1.5 border-l border-border pl-1.5">{data.coverage_end}</span>
                    )}
                  </span>
                </>
              ) : (
                <span className="text-xs text-secondary-text">
                  {text.unknown}
                  {data?.coverage_end && (
                    <span className="ml-1.5 tabular-nums">· {data.coverage_end}</span>
                  )}
                </span>
              )}
            </div>

            {/* Replay mode: the coverage date is already the analysis-time snapshot; only flag staleness live. */}
            {data?.is_stale && !analysisDate && (
              <p className="text-[11px] text-secondary-text">
                {text.staleHint.replace('{date}', (data.coverage_end ?? '').slice(5))}
              </p>
            )}

            {hasStrip && (
              <div>
                <p className="mb-1.5 text-[11px] text-secondary-text">
                  {text.stripLabel.replace('{days}', String(strip.length))}
                </p>
                <div className="flex h-5 items-stretch gap-px overflow-hidden rounded">
                  {strip.map((kind, index) => (
                    <span
                      key={index}
                      className="min-w-0 flex-1 rounded-[1px]"
                      style={{
                        background: kind === 1
                          ? 'rgba(239,68,68,0.72)'
                          : kind === 0
                            ? 'rgba(22,160,133,0.72)'
                            : 'var(--muted)',
                      }}
                    />
                  ))}
                </div>
              </div>
            )}

            {scale && shortPct != null && longPct != null && change != null && (
              <div>
                <p className="mb-1 text-[11px] text-secondary-text">{text.scaleLabel}</p>
                <div className="relative pt-5">
                  <span
                    className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[11px] font-medium tabular-nums text-foreground"
                    style={{ left: `${scale.markerPct}%` }}
                  >
                    {formatSignedPct(change)}
                  </span>
                  <span
                    aria-hidden="true"
                    className="absolute top-[14px] size-0 -translate-x-1/2"
                    style={{
                      left: `${scale.markerPct}%`,
                      borderLeft: '5px solid transparent',
                      borderRight: '5px solid transparent',
                      borderTop: '7px solid var(--foreground)',
                    }}
                  />
                  <div className="flex h-2.5 gap-px overflow-hidden rounded">
                    <span style={{ width: `${scale.bearPct}%`, background: BEAR_COLOR }} />
                    <span className="flex-1 bg-muted" />
                    <span style={{ width: `${scale.bullPct}%`, background: BULL_COLOR }} />
                  </div>
                  <div className="mt-1 flex justify-between gap-2 text-[11px] tabular-nums text-secondary-text">
                    <span>{text.turnBear.replace('{value}', shortPct.toFixed(1))}</span>
                    <span>{text.turnBull.replace('{value}', `${longPct >= 0 ? '+' : ''}${longPct.toFixed(1)}`)}</span>
                  </div>
                  {twoDayPct != null && (
                    <p className="mt-1 text-[11px] tabular-nums text-secondary-text">
                      {text.twoDayNote.replace('{value}', `${twoDayPct >= 0 ? '+' : ''}${twoDayPct.toFixed(1)}`)}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
};
