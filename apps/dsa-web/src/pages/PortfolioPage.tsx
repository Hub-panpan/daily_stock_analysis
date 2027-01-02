import { CashLedgerDetails } from './CashLedgerDetails';
import './portfolio-entry.css';
import type React from 'react';
import { WatchlistLink } from '../components/common/WatchlistLink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Minus, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { Pie, PieChart, ResponsiveContainer, Tooltip, Legend, Cell } from 'recharts';
import { decisionSignalsApi } from '../api/decisionSignals';
import { portfolioApi } from '../api/portfolio';
import type { ParsedApiError } from '../api/error';
import { getParsedApiError } from '../api/error';
import { ApiErrorAlert, Card, Badge, ConfirmDialog, EmptyState, InlineAlert, StatusDot } from '../components/common';
import { PortfolioSignalSummary } from '../components/decision-signals/DecisionSignalDisplay';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { useStockIndex } from '../hooks/useStockIndex';
import { formatUiText } from '../i18n/uiText';
import { PORTFOLIO_TEXT } from '../locales/featureText';
import type { FxRefreshFeedback } from '../utils/portfolioFormat';
import {
  buildFxRefreshFeedback,
  formatBrokerLabel,
  formatCashDirectionLabel,
  formatCorporateActionLabel,
  formatMoney,
  formatPct,
  formatPositionMoney,
  formatPositionPrice,
  formatSideLabel,
  formatSignedPct,
  getCsvCommitVariant,
  getCsvParseVariant,
  getFxRefreshFeedbackVariant,
  getPositionPriceLabel,
  getTodayIso,
  hasPositionPrice,
} from '../utils/portfolioFormat';
import type {
  DecisionSignalItem,
  DecisionSignalMarket,
} from '../types/decisionSignals';
import type {
  PortfolioAccountItem,
  PortfolioCashDirection,
  PortfolioCorporateActionListItem,
  PortfolioCorporateActionType,
  PortfolioCostMethod,
  PortfolioImportBrokerItem,
  PortfolioImportCommitResponse,
  PortfolioImportParseResponse,
  PortfolioPositionItem,
  PortfolioRiskResponse,
  PortfolioSide,
  PortfolioSnapshotResponse,
  PortfolioTradeListItem,
} from '../types/portfolio';
import { areStockCodesEquivalent, normalizeStockCode } from '../utils/stockCode';
import { parseDecisionSignalDate } from '../utils/decisionSignalTime';
import { buildDecisionActionLabelMap, getDecisionActionLabel } from '../utils/decisionAction';
import {
  buildPortfolioAccountFingerprint,
  hasDesktopPortfolioPreferencesBridge,
  matchesPortfolioAccountFingerprint,
  normalizePortfolioAccountOption,
  normalizeStoredPortfolioCostMethod,
  readDesktopPortfolioPreferences,
  readStoredPortfolioAccountSnapshot,
  readStoredPortfolioCostMethodSnapshot,
  serializeStoredPortfolioAccount,
  subscribeDesktopPortfolioPreferenceWriteOutcome,
  writeDesktopPortfolioPreferences,
  writeStoredPortfolioAccount,
  writeStoredPortfolioCostMethod,
} from '../utils/portfolioPreferences';
import type {
  PortfolioAccountSelection,
  PortfolioPreferenceWriteResult,
  StoredPortfolioAccountFingerprint,
  StoredPortfolioAccountPreference,
  StoredPortfolioAccountSnapshot,
  StoredPortfolioCostMethodSnapshot,
} from '../utils/portfolioPreferences';

const PIE_COLORS = ['#00d4ff', '#00ff88', '#ffaa00', '#ff7a45', '#7f8cff', '#ff4466'];
const UNCLASSIFIED_SECTOR = 'UNCLASSIFIED';
const DEFAULT_PAGE_SIZE = 20;
const PORTFOLIO_SIGNAL_LOOKUP_CONCURRENCY = 6;
const FALLBACK_BROKERS: PortfolioImportBrokerItem[] = [
  { broker: 'huatai', aliases: [], displayName: '华泰' },
  { broker: 'citic', aliases: ['zhongxin'], displayName: '中信' },
  { broker: 'cmb', aliases: ['cmbchina', 'zhaoshang'], displayName: '招商' },
];

/** 收益/收益率沿用 A 股习惯：红涨绿跌，0 保持中性。 */
function getPnlToneClass(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return '';
  }
  return value > 0 ? 'text-price-up' : 'text-price-down';
}

type AccountOption = PortfolioAccountSelection;
type EventType = 'trade' | 'corporate';

type FlatPosition = PortfolioPositionItem & {
  accountId: number;
  accountName: string;
};

type PortfolioSignalLookup = {
  stockCode: string;
  market?: DecisionSignalMarket;
};

type PortfolioSignalLookupResult = {
  items: DecisionSignalItem[];
  error: string | null;
};

type PortfolioPageLanguage = 'zh' | 'en';

const PORTFOLIO_LIMITATION_LABELS: Record<string, Record<PortfolioPageLanguage, string>> = {
  realtime_quote_best_effort: {
    zh: '实时行情为尽力获取',
    en: 'Realtime quotes are best-effort',
  },
  fx_and_cost_basis_partial: {
    zh: '汇率与成本基础为部分口径',
    en: 'FX and cost basis are partial',
  },
  sector_and_risk_metrics_limited: {
    zh: '行业与风险指标覆盖有限',
    en: 'Sector and risk metrics are limited',
  },
};

type PendingDelete =
  | { eventType: 'trade'; id: number; message: string }
  | { eventType: 'cash'; id: number; message: string }
  | { eventType: 'corporate'; id: number; message: string };

type PendingAccountDelete = {
  accountId: number;
  accountName: string;
};

type FxRefreshContext = {
  viewKey: string;
  requestId: number;
};

type CsvCommitResultEntry = {
  result: PortfolioImportCommitResponse;
  dryRun: boolean;
  seq: number;
};

const PORTFOLIO_INPUT_CLASS =
  'input-surface input-focus-glow h-11 w-full rounded-xl border bg-transparent px-4 text-sm transition-all focus:outline-none disabled:cursor-not-allowed disabled:opacity-60';
const PORTFOLIO_SELECT_CLASS = `${PORTFOLIO_INPUT_CLASS} appearance-none pr-10`;
const PORTFOLIO_FILE_PICKER_CLASS =
  'input-surface input-focus-glow flex h-11 w-full cursor-pointer items-center justify-center rounded-xl border bg-transparent px-4 text-sm transition-all focus:outline-none disabled:cursor-not-allowed disabled:opacity-60';
const PORTFOLIO_RISK_DASHBOARD_TEXT = {
  zh: {
    title: '持仓风险看板',
    riskFlags: '风险旗标',
    concentration: '个股集中',
    sector: '行业集中',
    drawdown: '回撤',
    stopLoss: '止损',
    aiSignal: 'AI 信号',
    priceQuality: '价格质量',
    active: '需处理',
    stable: '正常',
    unavailable: '不可用',
    maxDrawdown: '最大回撤',
    topPosition: 'Top1',
    topSector: 'Top1',
    triggered: '触发',
    near: '接近',
    missingPrice: '缺价',
    stalePrice: '过期价',
    positions: '持仓',
    snapshotUnavailable: '持仓快照不可用',
    snapshotUnavailableDescription: '无法确认持仓数量或估值，请刷新重试。',
  },
  en: {
    title: 'Portfolio risk dashboard',
    riskFlags: 'Risk flags',
    concentration: 'Position concentration',
    sector: 'Sector concentration',
    drawdown: 'Drawdown',
    stopLoss: 'Stop loss',
    aiSignal: 'AI signals',
    priceQuality: 'Price quality',
    active: 'Needs action',
    stable: 'Normal',
    unavailable: 'Unavailable',
    maxDrawdown: 'Max drawdown',
    topPosition: 'Top1',
    topSector: 'Top1',
    triggered: 'Triggered',
    near: 'Near',
    missingPrice: 'Missing price',
    stalePrice: 'Stale price',
    positions: 'Positions',
    snapshotUnavailable: 'Portfolio snapshot unavailable',
    snapshotUnavailableDescription: 'Holdings and valuation are unknown. Refresh to try again.',
  },
} as const;

type RiskDashboardText = typeof PORTFOLIO_RISK_DASHBOARD_TEXT[PortfolioPageLanguage];
type PortfolioRiskFlagTone = 'success' | 'warning' | 'danger' | 'neutral';

type PortfolioRiskFlag = {
  key: string;
  label: string;
  value: string;
  detail: string;
  tone: PortfolioRiskFlagTone;
};

type PortfolioRiskAvailability = {
  concentration: boolean;
  sectorConcentration: boolean;
  drawdown: boolean;
  stopLoss: boolean;
  decisionSignalRisk: boolean;
};

function getSignalTime(item: DecisionSignalItem): number {
  return parseDecisionSignalDate(item.createdAt)?.getTime()
    ?? parseDecisionSignalDate(item.updatedAt)?.getTime()
    ?? 0;
}

function isNewerSignal(left: DecisionSignalItem | undefined, right: DecisionSignalItem): boolean {
  if (!left) return true;
  return getSignalTime(right) > getSignalTime(left);
}

function formatPortfolioLimitation(limitation: string, language: PortfolioPageLanguage): string {
  return PORTFOLIO_LIMITATION_LABELS[limitation]?.[language] ?? limitation;
}

function hasRiskBlockField(value: unknown, field: string): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && field in value;
}

function hasBooleanField(value: unknown, field: string): value is Record<string, boolean> {
  if (!hasRiskBlockField(value, field)) return false;
  return typeof value[field] === 'boolean';
}

function hasNumberField(value: unknown, field: string): value is Record<string, number> {
  if (!hasRiskBlockField(value, field)) return false;
  return typeof value[field] === 'number' && Number.isFinite(value[field]);
}

function hasFreshFxEvidence(snapshot: PortfolioSnapshotResponse | null): boolean {
  return snapshot !== null
    && snapshot.fxStale === false
    && Array.isArray(snapshot.accounts)
    && snapshot.accounts.every((account) => account.fxStale === false);
}

function hasUsablePositionQuote(position: PortfolioPositionItem): boolean {
  return position.priceAvailable === true
    && hasPositionPrice(position)
    && Number.isFinite(position.lastPrice)
    && position.lastPrice > 0;
}

function hasCompletePositionPriceCoverage(snapshot: PortfolioSnapshotResponse | null): boolean {
  return snapshot !== null
    && Array.isArray(snapshot.accounts)
    && snapshot.accounts.every((account) => (
      Array.isArray(account.positions)
        && account.positions.every(hasUsablePositionQuote)
    ));
}

function getValidTopPositionRows(risk: PortfolioRiskResponse | null) {
  const concentration = risk?.concentration;
  const rows = concentration?.topPositions;
  if (!Array.isArray(rows) || rows.length === 0) return [];
  // Keep the summary, Top1 label and chart on the same complete evidence.
  // Filtering malformed rows could silently promote a different holding to Top1.
  const valid = rows.every((item, index) => (
    typeof item?.symbol === 'string'
      && item.symbol.trim().length > 0
      && typeof item.weightPct === 'number'
      && Number.isFinite(item.weightPct)
      && item.weightPct >= 0
      && item.weightPct <= 100
      && (index === 0 || item.weightPct <= rows[index - 1].weightPct)
  ));
  return valid && rows[0].weightPct > 0 && rows[0].weightPct === concentration?.topWeightPct ? rows : [];
}

function getClassifiedSectorRows(risk: PortfolioRiskResponse | null) {
  const rows = risk?.sectorConcentration?.topSectors;
  if (!Array.isArray(rows) || rows.length === 0) return [];
  // Sector flags, Top1 and pie charts must obey the same ordering/summary
  // contract as position concentration, without silently filtering bad rows.
  const valid = rows.every((item, index) => (
    typeof item?.sector === 'string'
      && item.sector.trim().length > 0
      && item.sector.trim().toUpperCase() !== UNCLASSIFIED_SECTOR
      && typeof item.weightPct === 'number'
      && Number.isFinite(item.weightPct)
      && item.weightPct >= 0
      && item.weightPct <= 100
      && (index === 0 || item.weightPct <= rows[index - 1].weightPct)
  ));
  return valid && rows[0].weightPct > 0 && rows[0].weightPct === risk?.sectorConcentration?.topWeightPct ? rows : [];
}

function hasCompleteSectorCoverage(risk: PortfolioRiskResponse | null) {
  const sectorConcentration = risk?.sectorConcentration;
  if (!sectorConcentration) return false;
  if (!Array.isArray(sectorConcentration.topSectors)) return false;
  if (!Array.isArray(sectorConcentration.errors)) return false;
  const coverage = sectorConcentration.coverage || {};
  if (
    !hasNumberField(coverage, 'classifiedCount')
    || !hasNumberField(coverage, 'unclassifiedCount')
    || !hasNumberField(coverage, 'failedCount')
  ) return false;
  const hasUnclassifiedRows = (sectorConcentration.topSectors || []).some((item) => (
    typeof item?.sector === 'string'
      && item.sector.trim().toUpperCase() === UNCLASSIFIED_SECTOR
      && Number.isFinite(Number(item.weightPct))
      && Number(item.weightPct) > 0
  ));
  const hasInvalidRows = (sectorConcentration.topSectors || []).some((item) => (
    typeof item?.sector !== 'string'
      || item.sector.trim().length === 0
      || typeof item.weightPct !== 'number'
      || !Number.isFinite(item.weightPct)
      || item.weightPct < 0
  ));
  return !hasUnclassifiedRows
    && !hasInvalidRows
    && coverage.classifiedCount > 0
    && coverage.unclassifiedCount === 0
    && coverage.failedCount === 0
    && sectorConcentration.errors.length === 0;
}

function getPortfolioRiskAvailability(
  risk: PortfolioRiskResponse | null,
  snapshot: PortfolioSnapshotResponse | null,
): PortfolioRiskAvailability {
  const concentration = risk?.concentration;
  const sectorConcentration = risk?.sectorConcentration;
  const drawdown = risk?.drawdown;
  const stopLoss = risk?.stopLoss;
  const decisionSignalRisk = risk?.decisionSignalRisk;

  const fxQualityAvailable = hasFreshFxEvidence(snapshot);
  const priceCoverageAvailable = hasCompletePositionPriceCoverage(snapshot);

  return {
    concentration: fxQualityAvailable
      && priceCoverageAvailable
      && hasNumberField(concentration, 'topWeightPct')
      && hasBooleanField(concentration, 'alert')
      && getValidTopPositionRows(risk).length > 0,
    sectorConcentration: fxQualityAvailable
      && priceCoverageAvailable
      && hasNumberField(sectorConcentration, 'topWeightPct')
      && hasBooleanField(sectorConcentration, 'alert')
      && hasCompleteSectorCoverage(risk)
      && getClassifiedSectorRows(risk).length > 0,
    drawdown: hasNumberField(drawdown, 'currentDrawdownPct')
      && hasNumberField(drawdown, 'maxDrawdownPct')
      && hasNumberField(drawdown, 'seriesPoints')
      && drawdown.seriesPoints > 1
      && hasBooleanField(drawdown, 'fxStale')
      && (drawdown.fxFallback === false || (drawdown.fxFallback === undefined && !drawdown.fxStale))
      && hasBooleanField(drawdown, 'alert'),
    stopLoss: priceCoverageAvailable
      && hasNumberField(stopLoss, 'triggeredCount')
      && hasNumberField(stopLoss, 'nearCount')
      && hasBooleanField(stopLoss, 'nearAlert'),
    decisionSignalRisk: hasBooleanField(decisionSignalRisk, 'available')
      && decisionSignalRisk.available === true
      && hasNumberField(decisionSignalRisk, 'total'),
  };
}

function buildPortfolioRiskFlags(
  risk: PortfolioRiskResponse | null,
  positions: FlatPosition[],
  snapshot: PortfolioSnapshotResponse | null,
  text: RiskDashboardText,
): PortfolioRiskFlag[] {
  const missingPriceCount = positions.filter((position) => !hasUsablePositionQuote(position)).length;
  const stalePriceCount = positions.filter((position) => hasUsablePositionQuote(position) && position.priceStale).length;
  const priceIssueCount = missingPriceCount + stalePriceCount;
  const concentration = risk?.concentration;
  const topPosition = getValidTopPositionRows(risk)[0];
  const sectorConcentration = risk?.sectorConcentration;
  const topClassifiedSector = getClassifiedSectorRows(risk)[0];
  const drawdown = risk?.drawdown;
  const stopLoss = risk?.stopLoss;
  const decisionSignalRisk = risk?.decisionSignalRisk;
  const availability = getPortfolioRiskAvailability(risk, snapshot);
  const snapshotAvailable = snapshot !== null;
  const defensiveSignalCount = availability.decisionSignalRisk ? (decisionSignalRisk?.total ?? 0) : 0;

  return [
    {
      key: 'concentration',
      label: text.concentration,
      value: availability.concentration ? formatPct(concentration?.topWeightPct) : '--',
      detail: availability.concentration ? `${text.topPosition}: ${topPosition?.symbol}` : text.unavailable,
      tone: availability.concentration ? (concentration?.alert ? 'danger' : 'success') : 'neutral',
    },
    {
      key: 'sector',
      label: text.sector,
      value: availability.sectorConcentration ? formatPct(topClassifiedSector?.weightPct) : '--',
      detail: availability.sectorConcentration ? `${text.topSector}: ${topClassifiedSector?.sector ?? '--'}` : text.unavailable,
      tone: availability.sectorConcentration ? (sectorConcentration?.alert ? 'danger' : 'success') : 'neutral',
    },
    {
      key: 'drawdown',
      label: text.drawdown,
      value: availability.drawdown ? formatPct(drawdown?.currentDrawdownPct) : '--',
      detail: availability.drawdown ? `${text.maxDrawdown}: ${formatPct(drawdown?.maxDrawdownPct)}` : text.unavailable,
      tone: availability.drawdown ? (drawdown?.alert ? 'danger' : 'success') : 'neutral',
    },
    {
      key: 'stop-loss',
      label: text.stopLoss,
      value: availability.stopLoss ? String(stopLoss?.triggeredCount ?? 0) : '--',
      detail: availability.stopLoss ? `${text.triggered}: ${stopLoss?.triggeredCount ?? 0} · ${text.near}: ${stopLoss?.nearCount ?? 0}` : text.unavailable,
      tone: availability.stopLoss ? (stopLoss?.nearAlert ? 'danger' : 'success') : 'neutral',
    },
    {
      key: 'ai-signal',
      label: text.aiSignal,
      value: availability.decisionSignalRisk ? String(defensiveSignalCount) : '--',
      detail: availability.decisionSignalRisk ? `${text.active}: ${defensiveSignalCount}` : text.unavailable,
      tone: availability.decisionSignalRisk ? (defensiveSignalCount > 0 ? 'warning' : 'success') : 'neutral',
    },
    {
      key: 'price-quality',
      label: text.priceQuality,
      value: snapshotAvailable ? String(priceIssueCount) : '--',
      detail: snapshotAvailable
        ? `${text.missingPrice}: ${missingPriceCount} · ${text.stalePrice}: ${stalePriceCount}`
        : text.unavailable,
      tone: snapshotAvailable
        ? missingPriceCount > 0 ? 'danger' : stalePriceCount > 0 ? 'warning' : 'success'
        : 'neutral',
    },
  ];
}

function riskFlagBadgeVariant(tone: PortfolioRiskFlagTone): 'success' | 'warning' | 'danger' | 'default' {
  if (tone === 'success') return 'success';
  if (tone === 'warning') return 'warning';
  if (tone === 'danger') return 'danger';
  return 'default';
}

const PortfolioRiskFlagCard: React.FC<{
  flag: PortfolioRiskFlag;
  text: RiskDashboardText;
}> = ({ flag, text }) => (
  <div className="min-w-0 rounded-xl border border-border/70 bg-surface/55 px-2 py-2 sm:px-3 sm:py-2.5">
    <div className="flex min-w-0 items-center justify-between gap-1.5 sm:gap-2">
      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <StatusDot tone={flag.tone} className="h-1.5 w-1.5 shrink-0 sm:h-2 sm:w-2" />
        <span className="truncate text-[13px] font-semibold text-foreground sm:text-sm">{flag.label}</span>
      </div>
      <Badge
        variant={riskFlagBadgeVariant(flag.tone)}
        className="shrink-0 px-1.5 text-[10px] sm:px-2 sm:text-xs"
      >
        {flag.tone === 'success' ? text.stable : flag.tone === 'neutral' ? text.unavailable : text.active}
      </Badge>
    </div>
    <div className="mt-1 text-base font-semibold leading-tight text-foreground sm:mt-2 sm:text-lg">{flag.value}</div>
    <div className="mt-0.5 truncate text-[11px] text-secondary sm:mt-1 sm:text-xs">{flag.detail}</div>
  </div>
);

const DECISION_SIGNAL_MARKETS = new Set<DecisionSignalMarket>(['cn', 'hk', 'us', 'jp', 'kr', 'tw', 'au']);
type PortfolioAccountMarket = 'cn' | 'hk' | 'us' | 'jp' | 'kr' | 'tw' | 'au';

const ACCOUNT_MARKETS: Array<{ code: PortfolioAccountMarket; label: 'marketCn' | 'marketHk' | 'marketUs' | 'marketJp' | 'marketKr' | 'marketTw' | 'marketAu'; currency: string }> = [
  { code: 'cn', label: 'marketCn', currency: 'CNY' },
  { code: 'hk', label: 'marketHk', currency: 'HKD' },
  { code: 'us', label: 'marketUs', currency: 'USD' },
  { code: 'jp', label: 'marketJp', currency: 'JPY' },
  { code: 'kr', label: 'marketKr', currency: 'KRW' },
  { code: 'tw', label: 'marketTw', currency: 'TWD' },
  { code: 'au', label: 'marketAu', currency: 'AUD' },
];

function defaultCurrencyForMarket(market: PortfolioAccountMarket): string {
  return ACCOUNT_MARKETS.find((item) => item.code === market)?.currency ?? 'CNY';
}

function toDecisionSignalMarket(value: string | null | undefined): DecisionSignalMarket | undefined {
  const normalized = String(value || '').toLowerCase();
  return DECISION_SIGNAL_MARKETS.has(normalized as DecisionSignalMarket)
    ? normalized as DecisionSignalMarket
    : undefined;
}

function toPositionSignalLookupKey(stockCode: string, market?: DecisionSignalMarket): string {
  return `${market || ''}:${normalizeStockCode(stockCode).toUpperCase()}`;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex]);
    }
  }));

  return results;
}

async function loadPortfolioSignalLookup(lookup: PortfolioSignalLookup): Promise<PortfolioSignalLookupResult> {
  try {
    const response = await decisionSignalsApi.getLatest(lookup.stockCode, {
      market: lookup.market,
      limit: 1,
    });
    return { items: response.items, error: null };
  } catch (err) {
    return { items: [], error: getParsedApiError(err).message };
  }
}

const newTradeRow = (id: number) => ({
    id,
    symbol: '',
    tradeDate: getTodayIso(),
    side: 'buy' as PortfolioSide,
    quantity: '',
    price: '',
    fee: '',
    tax: '',
    tradeUid: '',
    note: '',
  });

const newCashRow = (id: number) => ({
    id,
    eventDate: getTodayIso(),
    direction: 'in' as PortfolioCashDirection,
    amount: '',
    currency: '',
    note: '',
  });

function matchesLiveAccount(
  previous: PortfolioAccountItem | undefined,
  current: PortfolioAccountItem | undefined,
): current is PortfolioAccountItem {
  if (!previous || !current || current.isActive === false) return false;
  const expected = buildPortfolioAccountFingerprint(previous);
  if (expected) return matchesPortfolioAccountFingerprint(current, expected);
  // Older servers may omit a scope for an explicitly selected account. Never
  // restore such a selection from storage, or rely on the numeric ID alone.
  return !previous.ledgerScope && previous.id === current.id
    && !!previous.createdAt && previous.createdAt === current.createdAt
    && previous.name === current.name && previous.broker === current.broker
    && previous.market === current.market && previous.baseCurrency === current.baseCurrency;
}

const PortfolioPage: React.FC = () => {
  const { language, t } = useUiLanguage();
  const { index } = useStockIndex();
  const securityNames = useMemo(
    () => new Map(index.map(item => [normalizeStockCode(item.canonicalCode), item.nameZh])),
    [index],
  );
  const text = PORTFOLIO_TEXT[language];
  const riskDashboardText = PORTFOLIO_RISK_DASHBOARD_TEXT[language];
  const decisionActionLabels = useMemo(() => buildDecisionActionLabelMap(t), [t]);

  // Set page title
  useEffect(() => {
    document.title = text.documentTitle;
  }, [text.documentTitle]);

  const hasDesktopPrefsRef = useRef<boolean>(hasDesktopPortfolioPreferencesBridge());
  const initialAccountSnapshotRef = useRef<StoredPortfolioAccountSnapshot | null>(null);
  if (initialAccountSnapshotRef.current === null) {
    initialAccountSnapshotRef.current = hasDesktopPrefsRef.current
      ? { raw: null, value: null }
      : readStoredPortfolioAccountSnapshot();
  }
  const initialCostSnapshotRef = useRef<StoredPortfolioCostMethodSnapshot | null>(null);
  if (initialCostSnapshotRef.current === null) {
    initialCostSnapshotRef.current = hasDesktopPrefsRef.current
      ? { raw: null, value: null }
      : readStoredPortfolioCostMethodSnapshot();
  }
  const needsInitialAccountRestore = hasDesktopPrefsRef.current
    || initialAccountSnapshotRef.current.value !== 'all';
  const initialRestoreDoneRef = useRef<boolean>(!needsInitialAccountRestore);
  const userModifiedAccountRef = useRef<boolean>(false);
  const userModifiedCostMethodRef = useRef<boolean>(false);

  const [accounts, setAccounts] = useState<PortfolioAccountItem[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<AccountOption>('all');
  const [accountSelectionReady, setAccountSelectionReady] = useState<boolean>(() => !needsInitialAccountRestore);
  const [accountsLoading, setAccountsLoading] = useState<boolean>(() => needsInitialAccountRestore);
  const [accountsLoadError, setAccountsLoadError] = useState<ParsedApiError | null>(null);
  const [postWriteVerificationFailed, setPostWriteVerificationFailed] = useState(false);
  const [restoredAccountFallback, setRestoredAccountFallback] = useState(false);
  const [preferenceSaveFailureKind, setPreferenceSaveFailureKind] = useState<null | 'cleared' | 'readonly'>(null);
  const [showCreateAccount, setShowCreateAccount] = useState(false);
  const [accountCreating, setAccountCreating] = useState(false);
  const [accountCreateError, setAccountCreateError] = useState<string | null>(null);
  const [accountCreateSuccess, setAccountCreateSuccess] = useState<string | null>(null);
  const [accountForm, setAccountForm] = useState({
    name: '',
    broker: 'Demo',
    market: 'cn' as PortfolioAccountMarket,
    baseCurrency: 'CNY',
  });
  const [costMethod, setCostMethod] = useState<PortfolioCostMethod>(
    () => initialCostSnapshotRef.current?.value ?? 'fifo',
  );
  const [snapshot, setSnapshot] = useState<PortfolioSnapshotResponse | null>(null);
  const [risk, setRisk] = useState<PortfolioRiskResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fxRefreshing, setFxRefreshing] = useState(false);
  const [fxRefreshFeedback, setFxRefreshFeedback] = useState<FxRefreshFeedback | null>(null);
  const [error, setError] = useState<ParsedApiError | null>(null);
  const [riskWarning, setRiskWarning] = useState<string | null>(null);
  const [writeWarning, setWriteWarning] = useState<string | null>(null);
  const [portfolioSignals, setPortfolioSignals] = useState<DecisionSignalItem[]>([]);
  const [portfolioSignalsLoading, setPortfolioSignalsLoading] = useState(false);
  const [portfolioSignalsWarning, setPortfolioSignalsWarning] = useState<string | null>(null);
  const [portfolioSignalsRefreshKey, setPortfolioSignalsRefreshKey] = useState(0);
  const portfolioSignalsRequestRef = useRef(0);
  const [positionAnalysisMessage, setPositionAnalysisMessage] = useState<string | null>(null);

  const [brokers, setBrokers] = useState<PortfolioImportBrokerItem[]>([]);
  const [selectedBroker, setSelectedBroker] = useState('huatai');
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvDryRun, setCsvDryRun] = useState(true);
  const [csvParsing, setCsvParsing] = useState(false);
  const [csvCommittingAccounts, setCsvCommittingAccounts] = useState<Record<number, boolean>>({});
  const [csvParseResult, setCsvParseResult] = useState<PortfolioImportParseResponse | null>(null);
  const [csvCommitResultsByAccount, setCsvCommitResultsByAccount] = useState<Record<number, CsvCommitResultEntry>>({});
  const [brokerLoadWarning, setBrokerLoadWarning] = useState<string | null>(null);

  const [eventType, setEventType] = useState<EventType>('trade');
  const [eventDateFrom, setEventDateFrom] = useState('');
  const [eventDateTo, setEventDateTo] = useState('');
  const [eventSymbol, setEventSymbol] = useState('');
  const [eventSide, setEventSide] = useState<'' | PortfolioSide>('');
  const [cashRevision, refreshCash] = useState(0);
  const [eventActionType, setEventActionType] = useState<'' | PortfolioCorporateActionType>('');
  const [eventPage, setEventPage] = useState(1);
  const [eventTotal, setEventTotal] = useState(0);
  const [eventLoading, setEventLoading] = useState(false);
  const [eventsError, setEventsError] = useState<ParsedApiError | null>(null);
  const [tradeEvents, setTradeEvents] = useState<PortfolioTradeListItem[]>([]);
  const [corporateEvents, setCorporateEvents] = useState<PortfolioCorporateActionListItem[]>([]);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [pendingAccountDelete, setPendingAccountDelete] = useState<PendingAccountDelete | null>(null);
  const [accountDeleteLoading, setAccountDeleteLoading] = useState(false);
  const [tradeSubmittingAccounts, setTradeSubmittingAccounts] = useState<Record<number, boolean>>({});
  const [cashSubmittingAccounts, setCashSubmittingAccounts] = useState<Record<number, boolean>>({});
  const [corpSubmittingAccounts, setCorpSubmittingAccounts] = useState<Record<number, boolean>>({});

  const nextRow = useRef(1);
  const [tradeRows, setTradeRows] = useState<ReturnType<typeof newTradeRow>[]>([]);
  const [cashRows, setCashRows] = useState<ReturnType<typeof newCashRow>[]>([]);
  const [corpForm, setCorpForm] = useState({
    symbol: '',
    effectiveDate: getTodayIso(),
    actionType: 'cash_dividend' as PortfolioCorporateActionType,
    cashDividendPerShare: '',
    splitRatio: '',
    note: '',
  });

  const queryAccountId = selectedAccount === 'all' ? undefined : selectedAccount;
  const snapshotScopeKey = `${queryAccountId ?? 'all'}:${costMethod}`;
  const eventsScopeKey = `${queryAccountId ?? 'all'}:${eventType}:${eventDateFrom}:${eventDateTo}:${eventSymbol}:${eventSide}:${eventActionType}`;
  const eventsPageScopeKey = `${eventsScopeKey}:page:${eventPage}`;
  const refreshViewKey = `${selectedAccount === 'all' ? 'all' : `account:${selectedAccount}`}:cost:${costMethod}`;
  const refreshContextRef = useRef<FxRefreshContext>({ viewKey: refreshViewKey, requestId: 0 });
  const mountedRef = useRef(true);
  const accountsRequestRef = useRef(0);
  const accountsCommittedSeqRef = useRef(0);
  const brokersRequestRef = useRef(0);
  const snapshotRequestRef = useRef(0);
  const snapshotCommittedSeqRef = useRef(0);
  const riskCommittedSeqRef = useRef(0);
  const snapshotLoadingRequestRef = useRef(0);
  const eventsRequestRef = useRef(0);
  const eventsCommittedSeqRef = useRef(0);
  const activeQueryAccountIdRef = useRef<number | undefined>(queryAccountId);
  const accountsRef = useRef<PortfolioAccountItem[]>(accounts);
  const activeSnapshotScopeKeyRef = useRef(snapshotScopeKey);
  const activeEventsScopeKeyRef = useRef(eventsScopeKey);
  const activeEventPageRef = useRef(eventPage);
  const refreshPortfolioDataRef = useRef<(page?: number) => Promise<void>>(async () => undefined);
  activeQueryAccountIdRef.current = queryAccountId;
  accountsRef.current = accounts;
  activeSnapshotScopeKeyRef.current = snapshotScopeKey;
  activeEventsScopeKeyRef.current = eventsScopeKey;
  activeEventPageRef.current = eventPage;
  const tradeSubmitInFlightRef = useRef<Set<number>>(new Set());
  const cashSubmitInFlightRef = useRef<Set<number>>(new Set());
  const corpSubmitInFlightRef = useRef<Set<number>>(new Set());
  const corpFormRevisionRef = useRef(0);
  const csvParseInFlightRef = useRef(false);
  const csvCommitInFlightRef = useRef<Set<number>>(new Set());
  const csvCommitSeqRef = useRef(0);
  const deleteInFlightRef = useRef(false);
  const accountDeleteInFlightRef = useRef(false);
  const accountCreateInFlightRef = useRef(false);
  const analyzingPositionKeysRef = useRef<Set<string>>(new Set());
  const [analyzingPositionKeys, setAnalyzingPositionKeys] = useState<Record<string, boolean>>({});
  const hasAccounts = accounts.length > 0;
  const writableAccount = postWriteVerificationFailed || selectedAccount === 'all'
    ? undefined
    : accounts.find((item) => item.id === selectedAccount);
  const writableAccountId = writableAccount?.id;
  const tradeSubmitting = writableAccountId != null && Boolean(tradeSubmittingAccounts[writableAccountId]);
  const cashSubmitting = writableAccountId != null && Boolean(cashSubmittingAccounts[writableAccountId]);
  const corpSubmitting = writableAccountId != null && Boolean(corpSubmittingAccounts[writableAccountId]);
  const csvCommitting = writableAccountId != null && Boolean(csvCommittingAccounts[writableAccountId]);
  const activeCsvCommitEntry = queryAccountId != null
    ? (csvCommitResultsByAccount[queryAccountId] ?? null)
    : null;
  const writeBlocked = !writableAccountId;
  const canDeleteSelectedAccount = Boolean(writableAccountId) && !isLoading && !fxRefreshing && !accountDeleteLoading;
  const totalEventPages = Math.max(1, Math.ceil(eventTotal / DEFAULT_PAGE_SIZE));
  const currentEventCount = eventType === 'trade'
    ? tradeEvents.length
    : corporateEvents.length;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      accountsRequestRef.current += 1;
      accountsCommittedSeqRef.current = accountsRequestRef.current;
      brokersRequestRef.current += 1;
      snapshotRequestRef.current += 1;
      snapshotCommittedSeqRef.current = snapshotRequestRef.current;
      riskCommittedSeqRef.current = snapshotRequestRef.current;
      snapshotLoadingRequestRef.current += 1;
      eventsRequestRef.current += 1;
      eventsCommittedSeqRef.current = eventsRequestRef.current;
      refreshContextRef.current.requestId += 1;
    };
  }, []);

  const setAccountBusy = useCallback((
    setter: React.Dispatch<React.SetStateAction<Record<number, boolean>>>,
    accountId: number,
    busy: boolean,
  ) => {
    setter((prev) => {
      if (busy) {
        return prev[accountId] ? prev : { ...prev, [accountId]: true };
      }
      if (!prev[accountId]) return prev;
      const next = { ...prev };
      delete next[accountId];
      return next;
    });
  }, []);

  const updateCorpForm = useCallback((updater: (prev: typeof corpForm) => typeof corpForm) => {
    corpFormRevisionRef.current += 1;
    setCorpForm(updater);
  }, []);

  const isActiveRefreshContext = (requestedViewKey: string, requestedRequestId: number) => {
    return (
      mountedRef.current
      && refreshContextRef.current.viewKey === requestedViewKey
      && refreshContextRef.current.requestId === requestedRequestId
    );
  };

  const applyStorageWriteOutcome = useCallback((result: PortfolioPreferenceWriteResult) => {
    if (result.ok) {
      setPreferenceSaveFailureKind(null);
      return;
    }
    setPreferenceSaveFailureKind(result.clearedStale ? 'cleared' : 'readonly');
  }, []);

  useEffect(() => {
    if (!hasDesktopPrefsRef.current) {
      return undefined;
    }
    return subscribeDesktopPortfolioPreferenceWriteOutcome((outcome) => {
      if (!mountedRef.current) return;
      applyStorageWriteOutcome(outcome);
    });
  }, [applyStorageWriteOutcome]);

  const persistSelectedAccountPreference = useCallback((
    preference: StoredPortfolioAccountPreference,
    options: {
      expectedRaw?: string | null;
      expectedAccount?: StoredPortfolioAccountFingerprint | null;
      expectedDesktopAccount?: StoredPortfolioAccountPreference | null;
      expectedLedgerScopes?: string[];
      isRestoreFallback?: boolean;
    } = {},
  ) => {
    const cleanScopes = Array.isArray(options.expectedLedgerScopes)
      ? options.expectedLedgerScopes.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : [];
    if (hasDesktopPrefsRef.current) {
      const payload: {
        selectedAccount: StoredPortfolioAccountPreference;
        expectedSelectedAccount?: StoredPortfolioAccountPreference | null;
        expectedLedgerScopes?: string[];
      } = { selectedAccount: preference };
      if ('expectedDesktopAccount' in options) {
        payload.expectedSelectedAccount = options.expectedDesktopAccount ?? null;
      }
      if (cleanScopes.length > 0 && 'expectedDesktopAccount' in options) {
        payload.expectedLedgerScopes = cleanScopes;
      }
      void writeDesktopPortfolioPreferences(
        payload,
        { silentOutcome: Boolean(options.isRestoreFallback) },
      );
      return;
    }
    const localOptions: {
      expectedRaw?: string | null;
      expectedAccount?: StoredPortfolioAccountFingerprint | null;
      expectedLedgerScopes?: string[];
    } = {};
    if ('expectedRaw' in options) {
      localOptions.expectedRaw = options.expectedRaw;
    }
    if ('expectedAccount' in options) {
      localOptions.expectedAccount = options.expectedAccount;
    }
    if (cleanScopes.length > 0) {
      localOptions.expectedLedgerScopes = cleanScopes;
    }
    const localWrite = writeStoredPortfolioAccount(
      preference,
      undefined,
      localOptions,
    );
    if (options.isRestoreFallback) {
      return;
    }
    applyStorageWriteOutcome(localWrite);
  }, [applyStorageWriteOutcome]);

  const persistCostMethodPreference = useCallback((nextCostMethod: PortfolioCostMethod) => {
    if (hasDesktopPrefsRef.current) {
      void writeDesktopPortfolioPreferences({ costMethod: nextCostMethod });
      return;
    }
    const localWrite = writeStoredPortfolioCostMethod(nextCostMethod);
    applyStorageWriteOutcome(localWrite);
  }, [applyStorageWriteOutcome]);

  // A mutation receipt cannot prove ancestry. Only the active account list can
  // confirm that the previous selection still belongs to this ledger.
  const loadAccounts = useCallback(async (afterWrite = false) => {
    const requestId = accountsRequestRef.current + 1;
    accountsRequestRef.current = requestId;
    if (!initialRestoreDoneRef.current) {
      setAccountsLoading(true);
    }
    setAccountsLoadError(null);
    try {
      const [response, desktopPrefs] = await Promise.all([
        portfolioApi.getAccounts(false),
        !initialRestoreDoneRef.current && hasDesktopPrefsRef.current
          ? readDesktopPortfolioPreferences()
          : Promise.resolve(null),
      ]);
      if (!mountedRef.current || requestId < accountsCommittedSeqRef.current) return;
      accountsCommittedSeqRef.current = requestId;
      const items = response.accounts || [];
      const previousAccounts = accountsRef.current;
      accountsRef.current = items;
      setAccounts(items);
      setPostWriteVerificationFailed(false);
      setAccountsLoadError(null);

      if (!initialRestoreDoneRef.current) {
        initialRestoreDoneRef.current = true;
        const localAccountSnapshot = initialAccountSnapshotRef.current;
        const desktopAccountPref = desktopPrefs?.selectedAccount ?? null;
        const desktopCostMethod = desktopPrefs?.costMethod ?? null;

        if (hasDesktopPrefsRef.current) {
          if (desktopCostMethod && !userModifiedCostMethodRef.current) {
            setCostMethod(desktopCostMethod);
          }
          if (desktopPrefs?.writeFailed) {
            setPreferenceSaveFailureKind(desktopPrefs.clearedStale ? 'cleared' : 'readonly');
          }
        }

        const candidateAccountPref = hasDesktopPrefsRef.current
          ? desktopAccountPref
          : (localAccountSnapshot?.value ?? null);
        if (!userModifiedAccountRef.current) {
          if (candidateAccountPref && candidateAccountPref !== 'all') {
            const matched = items.find((item) => item.isActive !== false && matchesPortfolioAccountFingerprint(item, candidateAccountPref));
            if (matched) {
              activeQueryAccountIdRef.current = matched.id;
              setSelectedAccount(matched.id);
              setRestoredAccountFallback(false);
              const matchedFingerprint = buildPortfolioAccountFingerprint(matched);
              if (matchedFingerprint && matchedFingerprint.ledgerScope !== candidateAccountPref.ledgerScope) {
                persistSelectedAccountPreference(matchedFingerprint, {
                  expectedRaw: localAccountSnapshot?.raw ?? null,
                  expectedAccount: candidateAccountPref,
                  expectedDesktopAccount: desktopAccountPref,
                  expectedLedgerScopes: [
                    candidateAccountPref.ledgerScope,
                    ...(Array.isArray(matched.previousLedgerScopes) ? matched.previousLedgerScopes : []),
                  ],
                  isRestoreFallback: true,
                });
              }
            } else {
              // Archived, deleted, or cross-DB mismatched account: fall back safely to read-only 'all'.
              activeQueryAccountIdRef.current = undefined;
              setSelectedAccount('all');
              setRestoredAccountFallback(true);
              persistSelectedAccountPreference('all', {
                expectedRaw: localAccountSnapshot?.raw ?? null,
                expectedAccount: candidateAccountPref,
                expectedDesktopAccount: desktopAccountPref,
                isRestoreFallback: true,
              });
            }
          } else {
            const only = !candidateAccountPref && items.length === 1 && items[0].isActive !== false ? items[0].id : undefined;
            activeQueryAccountIdRef.current = only;
            setSelectedAccount(only ?? 'all');
            setRestoredAccountFallback(false);
          }
        }
        setAccountSelectionReady(true);
        setAccountsLoading(false);
      } else {
        const currentAccountId = activeQueryAccountIdRef.current;
        if (currentAccountId !== undefined) {
          const previous = previousAccounts.find((item) => item.id === currentAccountId);
          const expected = buildPortfolioAccountFingerprint(previous);
          const current = items.find((item) => item.id === currentAccountId);
          const next = buildPortfolioAccountFingerprint(current);
          const guard = expected && {
            expectedRaw: serializeStoredPortfolioAccount(expected),
            expectedAccount: expected,
            expectedDesktopAccount: expected,
            expectedLedgerScopes: previous?.previousLedgerScopes ?? undefined,
            isRestoreFallback: true,
          };
          if (!matchesLiveAccount(previous, current)) {
            activeQueryAccountIdRef.current = undefined;
            setSelectedAccount('all');
            setRestoredAccountFallback(true);
            setPendingDelete(null);
            setPendingAccountDelete(null);
            setCsvCommitResultsByAccount({});
            if (guard) persistSelectedAccountPreference('all', guard);
          } else if (guard && next && next.ledgerScope !== expected.ledgerScope) {
            persistSelectedAccountPreference(next, guard);
          }
        }
        setAccountSelectionReady(true);
        setAccountsLoading(false);
      }

      if (items.length === 0) setShowCreateAccount(true);
      return items;
    } catch (err) {
      if (
        !mountedRef.current
        || requestId < accountsCommittedSeqRef.current
        || requestId !== accountsRequestRef.current
      ) {
        return;
      }
      accountsCommittedSeqRef.current = requestId;
      const parsed = getParsedApiError(err);
      setAccountsLoading(false);
      setAccountsLoadError(parsed);
      if (afterWrite) {
        // The mutation already succeeded. Keep its result and block further writes until retry.
        setPostWriteVerificationFailed(true);
      } else {
        setError(parsed);
      }
    }
  }, [persistSelectedAccountPreference]);

  const verifyWriteTarget = async (accountId: number) => {
    const items = await loadAccounts();
    if (!items || !mountedRef.current || activeQueryAccountIdRef.current !== accountId) return;
    const current = items.find((item) => item.id === accountId);
    return matchesLiveAccount(writableAccount, current) ? current : undefined;
  };

  const loadBrokers = useCallback(async () => {
    const requestId = brokersRequestRef.current + 1;
    brokersRequestRef.current = requestId;
    const isActiveRequest = () => mountedRef.current && brokersRequestRef.current === requestId;
    const selectSupportedBroker = (items: PortfolioImportBrokerItem[]) => {
      setSelectedBroker((prev) => (
        items.some((item) => item.broker === prev) ? prev : items[0].broker
      ));
    };
    try {
      const response = await portfolioApi.listImportBrokers();
      if (!isActiveRequest()) return;
      const brokerItems = response.brokers || [];
      if (brokerItems.length === 0) {
        setBrokers(FALLBACK_BROKERS);
        setBrokerLoadWarning('券商列表接口返回为空，已回退为内置券商列表（华泰/中信/招商）。');
        selectSupportedBroker(FALLBACK_BROKERS);
        return;
      }
      setBrokers(brokerItems);
      setBrokerLoadWarning(null);
      selectSupportedBroker(brokerItems);
    } catch {
      if (!isActiveRequest()) return;
      setBrokers(FALLBACK_BROKERS);
      setBrokerLoadWarning('券商列表接口不可用，已回退为内置券商列表（华泰/中信/招商）。');
      selectSupportedBroker(FALLBACK_BROKERS);
    }
  }, []);

  const loadSnapshotAndRisk = useCallback(async () => {
    const scopeKey = snapshotScopeKey;
    const requestId = snapshotRequestRef.current + 1;
    snapshotRequestRef.current = requestId;
    const loadingRequestId = snapshotLoadingRequestRef.current + 1;
    snapshotLoadingRequestRef.current = loadingRequestId;
    const canCommitSnapshot = () => (
      mountedRef.current
      && activeSnapshotScopeKeyRef.current === scopeKey
      && requestId >= snapshotCommittedSeqRef.current
    );
    const canCommitRisk = () => (
      mountedRef.current
      && activeSnapshotScopeKeyRef.current === scopeKey
      && requestId >= riskCommittedSeqRef.current
    );
    setIsLoading(true);
    setRiskWarning(null);
    try {
      const snapshotData = await portfolioApi.getSnapshot({
        accountId: queryAccountId,
        costMethod,
        includeRealtime: false,
      });
      if (!canCommitSnapshot()) return;
      snapshotCommittedSeqRef.current = requestId;
      setSnapshot(snapshotData);
      setError(null);

      try {
        const riskData = await portfolioApi.getRisk({
          accountId: queryAccountId,
          costMethod,
          includeRealtime: false,
        });
        if (!canCommitRisk()) return;
        riskCommittedSeqRef.current = requestId;
        setRisk(riskData);
        setRiskWarning(null);
      } catch (riskErr) {
        if (!canCommitRisk() || requestId !== snapshotRequestRef.current) return;
        riskCommittedSeqRef.current = requestId;
        setRisk(null);
        const parsed = getParsedApiError(riskErr);
        setRiskWarning(parsed.message || '风险数据获取失败，已降级为仅展示快照数据。');
      }
    } catch (err) {
      if (!canCommitSnapshot() || requestId !== snapshotRequestRef.current) return;
      snapshotCommittedSeqRef.current = requestId;
      riskCommittedSeqRef.current = Math.max(riskCommittedSeqRef.current, requestId);
      setSnapshot(null);
      setRisk(null);
      setRiskWarning(null);
      setError(getParsedApiError(err));
    } finally {
      if (mountedRef.current && snapshotLoadingRequestRef.current === loadingRequestId) {
        setIsLoading(false);
      }
    }
  }, [queryAccountId, costMethod, snapshotScopeKey]);

  const loadEventsPage = useCallback(async (page: number) => {
    const scopeKey = eventsScopeKey;
    const requestId = eventsRequestRef.current + 1;
    eventsRequestRef.current = requestId;
    const canCommitEvents = () => (
      mountedRef.current
      && activeEventsScopeKeyRef.current === scopeKey
      && activeEventPageRef.current === page
      && requestId >= eventsCommittedSeqRef.current
    );
    setEventLoading(true);
    setEventsError(null);
    try {
      if (eventType === 'trade') {
        const response = await portfolioApi.listTrades({
          accountId: queryAccountId,
          dateFrom: eventDateFrom || undefined,
          dateTo: eventDateTo || undefined,
          symbol: eventSymbol || undefined,
          side: eventSide || undefined,
          page,
          pageSize: DEFAULT_PAGE_SIZE,
        });
        if (!canCommitEvents()) return;
        eventsCommittedSeqRef.current = requestId;
        setEventsError(null);
        setTradeEvents(response.items || []);
        setEventTotal(response.total || 0);
      } else {
        const response = await portfolioApi.listCorporateActions({
          accountId: queryAccountId,
          dateFrom: eventDateFrom || undefined,
          dateTo: eventDateTo || undefined,
          symbol: eventSymbol || undefined,
          actionType: eventActionType || undefined,
          page,
          pageSize: DEFAULT_PAGE_SIZE,
        });
        if (!canCommitEvents()) return;
        eventsCommittedSeqRef.current = requestId;
        setEventsError(null);
        setCorporateEvents(response.items || []);
        setEventTotal(response.total || 0);
      }
    } catch (err) {
      if (!canCommitEvents() || requestId !== eventsRequestRef.current) return;
      eventsCommittedSeqRef.current = requestId;
      setTradeEvents([]);
      setCorporateEvents([]);
      setEventsError(getParsedApiError(err));
    } finally {
      if (mountedRef.current && requestId === eventsRequestRef.current) {
        setEventLoading(false);
      }
    }
  }, [
    eventActionType,
    eventDateFrom,
    eventDateTo,
    eventSide,
    eventSymbol,
    eventType,
    eventsScopeKey,
    queryAccountId,
  ]);

  const loadEvents = useCallback(async () => {
    await loadEventsPage(eventPage);
  }, [eventPage, loadEventsPage]);

  const refreshPortfolioData = useCallback(async (page = eventPage) => {
    refreshCash(value => value + 1);
    await Promise.all([loadSnapshotAndRisk(), loadEventsPage(page)]);
  }, [eventPage, loadEventsPage, loadSnapshotAndRisk]);
  refreshPortfolioDataRef.current = refreshPortfolioData;

  const refreshAfterWrite = async (accountId: number, page?: number) => {
    const activeId = activeQueryAccountIdRef.current;
    if (!await loadAccounts(true) || !mountedRef.current) return;
    // A scope switch triggers its own snapshot and event queries.
    if (activeId === activeQueryAccountIdRef.current && (activeId === accountId || activeId === undefined)) {
      await refreshPortfolioDataRef.current(page);
    }
  };

  useEffect(() => {
    const scopeBaselineSeq = snapshotRequestRef.current;
    snapshotCommittedSeqRef.current = scopeBaselineSeq;
    riskCommittedSeqRef.current = scopeBaselineSeq;
    setRisk(null);
    setRiskWarning(null);
  }, [snapshotScopeKey]);

  useEffect(() => {
    setEventTotal(0);
  }, [eventsScopeKey]);

  useEffect(() => {
    eventsCommittedSeqRef.current = eventsRequestRef.current;
    setEventsError(null);
    setTradeEvents([]);
    setCorporateEvents([]);
  }, [eventsPageScopeKey]);

  useEffect(() => {
    void loadAccounts();
    void loadBrokers();
  }, [loadAccounts, loadBrokers]);

  useEffect(() => {
    if (!accountSelectionReady) return;
    void loadSnapshotAndRisk();
  }, [accountSelectionReady, loadSnapshotAndRisk]);

  useEffect(() => {
    if (!accountSelectionReady) return;
    void loadEvents();
  }, [accountSelectionReady, loadEvents]);

  useEffect(() => {
    refreshContextRef.current = {
      viewKey: refreshViewKey,
      requestId: refreshContextRef.current.requestId + 1,
    };
    setFxRefreshing(false);
    setFxRefreshFeedback(null);
  }, [refreshViewKey]);

  useEffect(() => {
    activeEventPageRef.current = 1;
    setEventPage(1);
  }, [eventType, queryAccountId, eventDateFrom, eventDateTo, eventSymbol, eventSide, eventActionType]);

  useEffect(() => {
    if (!writeBlocked) {
      setWriteWarning(null);
    }
  }, [writeBlocked]);

  const positionRows: FlatPosition[] = useMemo(() => {
    if (!snapshot) return [];
    const rows: FlatPosition[] = [];
    for (const account of snapshot.accounts || []) {
      for (const position of account.positions || []) {
        rows.push({
          ...position,
          accountId: account.accountId,
          accountName: account.accountName,
        });
      }
    }
    rows.sort((a, b) => Number(b.marketValueBase || 0) - Number(a.marketValueBase || 0));
    return rows;
  }, [snapshot]);
  // A missing snapshot is unknown, not a successfully loaded empty portfolio.
  const positionCount = snapshot === null ? '--' : positionRows.length;
  const portfolioMarketValue = snapshot?.totalMarketValue;
  const portfolioRiskFlags = useMemo(
    () => buildPortfolioRiskFlags(risk, positionRows, snapshot, riskDashboardText),
    [positionRows, risk, riskDashboardText, snapshot],
  );
  const riskAvailability = useMemo(
    () => getPortfolioRiskAvailability(risk, snapshot),
    [risk, snapshot],
  );
  const topClassifiedSector = useMemo(() => getClassifiedSectorRows(risk)[0], [risk]);
  const concentrationTopWeight = riskAvailability.sectorConcentration
    ? topClassifiedSector?.weightPct
    : riskAvailability.concentration
      ? risk?.concentration?.topWeightPct
      : null;

  const snapshotMatchesAccountScope = useMemo(() => {
    if (!snapshot) return false;
    const snapshotAccountIds = new Set((snapshot.accounts || []).map((account) => account.accountId));
    if (queryAccountId !== undefined) {
      return snapshotAccountIds.size === 1 && snapshotAccountIds.has(queryAccountId);
    }
    return accounts.length === 0 || Number(snapshot.accountCount || 0) === accounts.length;
  }, [accounts.length, queryAccountId, snapshot]);

  const positionSignalLookups = useMemo(() => {
    const lookups = new Map<string, PortfolioSignalLookup>();
    for (const row of positionRows) {
      const stockCode = String(row.symbol || '').trim();
      if (!stockCode) continue;
      const market = toDecisionSignalMarket(row.market);
      const key = toPositionSignalLookupKey(stockCode, market);
      if (!lookups.has(key)) {
        lookups.set(key, { stockCode, market });
      }
    }
    return Array.from(lookups.values());
  }, [positionRows]);

  useEffect(() => {
    const requestId = portfolioSignalsRequestRef.current + 1;
    portfolioSignalsRequestRef.current = requestId;

    if (positionSignalLookups.length === 0 || !snapshotMatchesAccountScope) {
      setPortfolioSignals([]);
      setPortfolioSignalsWarning(null);
      setPortfolioSignalsLoading(false);
      return;
    }

    const isActiveRequest = () => portfolioSignalsRequestRef.current === requestId;

    const loadPortfolioSignals = async () => {
      setPortfolioSignalsLoading(true);
      setPortfolioSignalsWarning(null);
      const results = await mapWithConcurrency(
        positionSignalLookups,
        PORTFOLIO_SIGNAL_LOOKUP_CONCURRENCY,
        loadPortfolioSignalLookup,
      );
      if (!isActiveRequest()) return;
      const collected = results.flatMap((result) => result.items);
      const failures = results.flatMap((result) => (result.error ? [result.error] : []));
      setPortfolioSignals(collected);
      setPortfolioSignalsWarning(
        failures.length > 0
          ? (
              collected.length > 0
                ? formatUiText(t('decisionSignals.portfolioPartialWarning'), { message: failures[0] })
                : failures[0]
            )
          : null,
      );
      if (isActiveRequest()) {
        setPortfolioSignalsLoading(false);
      }
    };

    void loadPortfolioSignals();

    return () => {
      portfolioSignalsRequestRef.current += 1;
    };
  }, [portfolioSignalsRefreshKey, positionSignalLookups, snapshotMatchesAccountScope, t]);

  const signalByPositionKey = useMemo(() => {
    const mapped = new Map<string, DecisionSignalItem>();
    for (const row of positionRows) {
      const rowMarket = String(row.market || '').toLowerCase();
      for (const signal of portfolioSignals) {
        const signalMarket = String(signal.market || '').toLowerCase();
        if (rowMarket && signalMarket && rowMarket !== signalMarket) {
          continue;
        }
        if (!areStockCodesEquivalent(row.symbol, signal.stockCode)) {
          continue;
        }
        const key = `${row.accountId}-${row.symbol}-${row.market}`;
        const existing = mapped.get(key);
        if (isNewerSignal(existing, signal)) {
          mapped.set(key, signal);
        }
      }
    }
    return mapped;
  }, [portfolioSignals, positionRows]);

  const handleAnalyzePosition = async (row: FlatPosition) => {
    const key = `${row.accountId}-${row.symbol}-${row.market}`;
    if (analyzingPositionKeysRef.current.has(key)) return;
    analyzingPositionKeysRef.current.add(key);
    setAnalyzingPositionKeys((prev) => ({ ...prev, [key]: true }));
    setPositionAnalysisMessage(null);
    setError(null);
    try {
      const task = await portfolioApi.analyzePosition(row.symbol, {
        accountId: row.accountId,
        analysisPhase: 'auto',
        force: false,
      });
      if (!mountedRef.current) return;
      setPositionAnalysisMessage(`已提交 ${row.symbol} 分析任务：${task.taskId}`);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      analyzingPositionKeysRef.current.delete(key);
      if (mountedRef.current) {
        setAnalyzingPositionKeys((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  };

  const sectorPieData = useMemo(() => {
    if (!riskAvailability.sectorConcentration) return [];
    return getClassifiedSectorRows(risk)
      .slice(0, 6)
      .map((item) => ({
        name: item.sector,
        value: Number(item.weightPct || 0),
      }))
      .filter((item) => item.value > 0);
  }, [risk, riskAvailability.sectorConcentration]);

  const positionFallbackPieData = useMemo(() => {
    if (!riskAvailability.concentration) {
      return [];
    }
    return getValidTopPositionRows(risk)
      .slice(0, 6)
      .map((item) => ({
        name: item.symbol,
        value: Number(item.weightPct || 0),
      }))
      .filter((item) => item.value > 0);
  }, [risk, riskAvailability.concentration]);

  const concentrationPieData = sectorPieData.length > 0 ? sectorPieData : positionFallbackPieData;
  const concentrationMode = sectorPieData.length > 0 ? 'sector' : 'position';

  const handleTradeSubmit = async (e: React.FormEvent, tradeForm: typeof tradeRows[number]) => {
    e.preventDefault();
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行录入或导入提交。');
      return;
    }
    const submittedAccountId = writableAccountId;
    if (tradeSubmitInFlightRef.current.has(submittedAccountId)) return;
    const submittedSymbol = tradeForm.symbol;
    const submittedTradeUid = tradeForm.tradeUid;
    const submittedNote = tradeForm.note;
    tradeSubmitInFlightRef.current.add(submittedAccountId);
    setAccountBusy(setTradeSubmittingAccounts, submittedAccountId, true);
    try {
      setWriteWarning(null);
      if (!await verifyWriteTarget(submittedAccountId)) return;
      await portfolioApi.createTrade({
        accountId: submittedAccountId,
        symbol: submittedSymbol,
        tradeDate: tradeForm.tradeDate,
        side: tradeForm.side,
        quantity: Number(tradeForm.quantity),
        price: Number(tradeForm.price),
        fee: Number(tradeForm.fee || 0),
        tax: Number(tradeForm.tax || 0),
        tradeUid: submittedTradeUid || undefined,
        note: submittedNote || undefined,
      });
      if (!mountedRef.current) return;
      setTradeRows(rows => rows.filter(row => row !== tradeForm));
      await refreshAfterWrite(submittedAccountId);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      tradeSubmitInFlightRef.current.delete(submittedAccountId);
      if (mountedRef.current) {
        setAccountBusy(setTradeSubmittingAccounts, submittedAccountId, false);
      }
    }
  };

  const handleCashSubmit = async (e: React.FormEvent, cashForm: typeof cashRows[number]) => {
    e.preventDefault();
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行录入或导入提交。');
      return;
    }
    const submittedAccountId = writableAccountId;
    if (cashSubmitInFlightRef.current.has(submittedAccountId)) return;
    const submittedNote = cashForm.note;
    cashSubmitInFlightRef.current.add(submittedAccountId);
    setAccountBusy(setCashSubmittingAccounts, submittedAccountId, true);
    try {
      setWriteWarning(null);
      if (!await verifyWriteTarget(submittedAccountId)) return;
      await portfolioApi.createCashLedger({
        accountId: submittedAccountId,
        eventDate: cashForm.eventDate,
        direction: cashForm.direction,
        amount: Number(cashForm.amount),
        currency: cashForm.currency || undefined,
        note: submittedNote || undefined,
      });
      if (!mountedRef.current) return;
      setCashRows(rows => rows.filter(row => row !== cashForm));
      await refreshAfterWrite(submittedAccountId);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      cashSubmitInFlightRef.current.delete(submittedAccountId);
      if (mountedRef.current) {
        setAccountBusy(setCashSubmittingAccounts, submittedAccountId, false);
      }
    }
  };

  const handleCorporateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行录入或导入提交。');
      return;
    }
    const submittedAccountId = writableAccountId;
    if (corpSubmitInFlightRef.current.has(submittedAccountId)) return;
    const submittedRevision = corpFormRevisionRef.current;
    const submittedSymbol = corpForm.symbol;
    const submittedNote = corpForm.note;
    corpSubmitInFlightRef.current.add(submittedAccountId);
    setAccountBusy(setCorpSubmittingAccounts, submittedAccountId, true);
    try {
      setWriteWarning(null);
      if (!await verifyWriteTarget(submittedAccountId)) return;
      await portfolioApi.createCorporateAction({
        accountId: submittedAccountId,
        symbol: submittedSymbol,
        effectiveDate: corpForm.effectiveDate,
        actionType: corpForm.actionType,
        cashDividendPerShare: corpForm.cashDividendPerShare ? Number(corpForm.cashDividendPerShare) : undefined,
        splitRatio: corpForm.splitRatio ? Number(corpForm.splitRatio) : undefined,
        note: submittedNote || undefined,
      });
      if (!mountedRef.current) return;
      if (corpFormRevisionRef.current === submittedRevision) {
        corpFormRevisionRef.current += 1;
        setCorpForm((prev) => ({
          ...prev,
          symbol: '',
          note: '',
        }));
      }
      await refreshAfterWrite(submittedAccountId);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      corpSubmitInFlightRef.current.delete(submittedAccountId);
      if (mountedRef.current) {
        setAccountBusy(setCorpSubmittingAccounts, submittedAccountId, false);
      }
    }
  };

  const handleParseCsv = async () => {
    if (!csvFile || csvParseInFlightRef.current) return;
    csvParseInFlightRef.current = true;
    const parseAccountId = activeQueryAccountIdRef.current;
    const parseStartedSeq = csvCommitSeqRef.current;
    try {
      setCsvParsing(true);
      const parsed = await portfolioApi.parseCsvImport(selectedBroker, csvFile);
      if (!mountedRef.current) return;
      setCsvParseResult(parsed);
      if (parseAccountId !== undefined) {
        setCsvCommitResultsByAccount((prev) => {
          const existing = prev[parseAccountId];
          if (!existing || existing.seq > parseStartedSeq) {
            return prev;
          }
          const next = { ...prev };
          delete next[parseAccountId];
          return next;
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      csvParseInFlightRef.current = false;
      if (mountedRef.current) {
        setCsvParsing(false);
      }
    }
  };

  const handleCommitCsv = async () => {
    if (!csvFile) return;
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行录入或导入提交。');
      return;
    }
    const submittedAccountId = writableAccountId;
    if (csvCommitInFlightRef.current.has(submittedAccountId)) return;
    const submittedBroker = selectedBroker;
    const submittedFile = csvFile;
    const submittedDryRun = csvDryRun;
    csvCommitInFlightRef.current.add(submittedAccountId);
    try {
      setWriteWarning(null);
      setAccountBusy(setCsvCommittingAccounts, submittedAccountId, true);
      if (!submittedDryRun && !await verifyWriteTarget(submittedAccountId)) return;
      const committed = await portfolioApi.commitCsvImport(
        submittedAccountId,
        submittedBroker,
        submittedFile,
        submittedDryRun,
      );
      const effectiveDryRun = typeof committed.dryRun === 'boolean' ? committed.dryRun : submittedDryRun;
      if (!mountedRef.current) return;
      const commitSeq = csvCommitSeqRef.current + 1;
      csvCommitSeqRef.current = commitSeq;
      setCsvCommitResultsByAccount((prev) => ({
        ...prev,
        [submittedAccountId]: {
          result: committed,
          dryRun: effectiveDryRun,
          seq: commitSeq,
        },
      }));
      if (!effectiveDryRun) await refreshAfterWrite(submittedAccountId);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      csvCommitInFlightRef.current.delete(submittedAccountId);
      if (mountedRef.current) {
        setAccountBusy(setCsvCommittingAccounts, submittedAccountId, false);
      }
    }
  };

  const openDeleteDialog = (item: PendingDelete) => {
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行删除修正。');
      return;
    }
    setPendingDelete(item);
  };

  const openAccountDeleteDialog = () => {
    if (!writableAccount) {
      setWriteWarning('请先选择具体账户，再删除持仓账户。');
      return;
    }
    setPendingAccountDelete({
      accountId: writableAccount.id,
      accountName: writableAccount.name,
    });
  };

  const handleConfirmAccountDelete = async () => {
    if (!pendingAccountDelete || accountDeleteLoading || accountDeleteInFlightRef.current) return;

    accountDeleteInFlightRef.current = true;
    try {
      setAccountDeleteLoading(true);
      setWriteWarning(null);
      const deletedAccountId = pendingAccountDelete.accountId;
      const deletedAccount = await verifyWriteTarget(deletedAccountId);
      if (!deletedAccount) return;
      const deletedFingerprint = buildPortfolioAccountFingerprint(deletedAccount);
      const expectedRaw = deletedFingerprint
        ? serializeStoredPortfolioAccount(deletedFingerprint)
        : null;
      await portfolioApi.deleteAccount(deletedAccountId);
      if (!mountedRef.current) return;
      setCsvCommitResultsByAccount((prev) => {
        if (!(deletedAccountId in prev)) return prev;
        const next = { ...prev };
        delete next[deletedAccountId];
        return next;
      });
      const hasRemainingAccounts = accounts.some((item) => item.id !== deletedAccountId);
      userModifiedAccountRef.current = true;
      activeQueryAccountIdRef.current = undefined;
      setSelectedAccount('all');
      setRestoredAccountFallback(false);
      if (deletedFingerprint && expectedRaw !== null) {
        // Fall back to read-only 'all' with lock-free retirement/CAS so we neither auto-enable another
        // unchosen write target nor clobber a newer explicit selection in another window/tab.
        persistSelectedAccountPreference('all', {
          expectedRaw,
          expectedAccount: deletedFingerprint,
          expectedDesktopAccount: deletedFingerprint,
          expectedLedgerScopes: Array.isArray(deletedAccount?.previousLedgerScopes)
            ? deletedAccount.previousLedgerScopes
            : undefined,
        });
      }
      setPendingAccountDelete(null);
      setShowCreateAccount(!hasRemainingAccounts);
      await loadAccounts();
      if (!mountedRef.current) return;
      activeEventPageRef.current = 1;
      setEventPage(1);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      accountDeleteInFlightRef.current = false;
      if (mountedRef.current) {
        setAccountDeleteLoading(false);
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleteLoading || deleteInFlightRef.current) return;
    if (!writableAccountId) {
      setWriteWarning('请先在右上角选择具体账户，再进行删除修正。');
      setPendingDelete(null);
      return;
    }

    const submittedAccountId = writableAccountId;
    const submittedEventsScopeKey = eventsScopeKey;
    deleteInFlightRef.current = true;
    const nextPage = pendingDelete.eventType === eventType && currentEventCount === 1 && eventPage > 1 ? eventPage - 1 : eventPage;
    try {
      setDeleteLoading(true);
      setWriteWarning(null);
      if (!await verifyWriteTarget(submittedAccountId)) return;
      if (pendingDelete.eventType === 'trade') {
        await portfolioApi.deleteTrade(pendingDelete.id);
      } else if (pendingDelete.eventType === 'cash') {
        await portfolioApi.deleteCashLedger(pendingDelete.id);
      } else {
        await portfolioApi.deleteCorporateAction(pendingDelete.id);
      }
      if (!mountedRef.current) return;
      setPendingDelete(null);
      if (activeEventsScopeKeyRef.current === submittedEventsScopeKey && nextPage !== eventPage) {
        activeEventPageRef.current = nextPage;
        setEventPage(nextPage);
      }
      await refreshAfterWrite(
        submittedAccountId,
        activeEventsScopeKeyRef.current === submittedEventsScopeKey ? nextPage : undefined,
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setError(getParsedApiError(err));
    } finally {
      deleteInFlightRef.current = false;
      if (mountedRef.current) {
        setDeleteLoading(false);
      }
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (accountCreating || accountCreateInFlightRef.current) return;
    const name = accountForm.name.trim();
    if (!name) {
      setAccountCreateError(text.accountNameRequired);
      setAccountCreateSuccess(null);
      return;
    }
    accountCreateInFlightRef.current = true;
    try {
      setAccountCreating(true);
      setAccountCreateError(null);
      setAccountCreateSuccess(null);
      const created = await portfolioApi.createAccount({
        name,
        broker: accountForm.broker.trim() || undefined,
        market: accountForm.market,
        baseCurrency: accountForm.baseCurrency.trim() || defaultCurrencyForMarket(accountForm.market),
      });
      if (!mountedRef.current) return;
      accountsRequestRef.current += 1;
      accountsCommittedSeqRef.current = accountsRequestRef.current;
      userModifiedAccountRef.current = true;
      initialRestoreDoneRef.current = true;
      activeQueryAccountIdRef.current = created.id;
      const updatedAccounts = [...accountsRef.current.filter((item) => item.id !== created.id), created];
      accountsRef.current = updatedAccounts;
      setAccounts(updatedAccounts);
      setSelectedAccount(created.id);
      setAccountSelectionReady(true);
      setAccountsLoading(false);
      setAccountsLoadError(null);
      setRestoredAccountFallback(false);
      const createdFingerprint = buildPortfolioAccountFingerprint(created);
      persistSelectedAccountPreference(createdFingerprint ?? 'all');
      setShowCreateAccount(false);
      setWriteWarning(null);
      setAccountForm({
        name: '',
        broker: 'Demo',
        market: accountForm.market,
        baseCurrency: accountForm.baseCurrency,
      });
      setAccountCreateSuccess(text.createAccountSucceeded);
      await loadAccounts();
      if (!mountedRef.current) return;
    } catch (err) {
      if (!mountedRef.current) return;
      const parsed = getParsedApiError(err);
      setAccountCreateError(parsed.message || text.createAccountFailed);
      setAccountCreateSuccess(null);
    } finally {
      accountCreateInFlightRef.current = false;
      if (mountedRef.current) {
        setAccountCreating(false);
      }
    }
  };

  const handleRefresh = async () => {
    refreshCash(value => value + 1);
    await Promise.all([loadAccounts(), loadSnapshotAndRisk(), loadEvents(), loadBrokers()]);
    if (!mountedRef.current) return;
    setPortfolioSignalsRefreshKey((current) => current + 1);
  };

  const reloadSnapshotAndRiskForScope = useCallback(async (
    requestedViewKey: string,
    requestedRequestId: number,
    requestedAccountId: number | undefined,
    requestedCostMethod: PortfolioCostMethod,
  ): Promise<boolean> => {
    if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
      return false;
    }
    const snapReqId = snapshotRequestRef.current + 1;
    snapshotRequestRef.current = snapReqId;

    setRiskWarning(null);

    try {
      const snapshotData = await portfolioApi.getSnapshot({
        accountId: requestedAccountId,
        costMethod: requestedCostMethod,
        includeRealtime: false,
      });
      if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        return false;
      }
      if (snapReqId < snapshotCommittedSeqRef.current) {
        return true;
      }
      snapshotCommittedSeqRef.current = snapReqId;
      setSnapshot(snapshotData);
      setError(null);

      try {
        const riskData = await portfolioApi.getRisk({
          accountId: requestedAccountId,
          costMethod: requestedCostMethod,
          includeRealtime: false,
        });
        if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
          return false;
        }
        if (snapReqId < riskCommittedSeqRef.current) {
          return true;
        }
        riskCommittedSeqRef.current = snapReqId;
        setRisk(riskData);
        setRiskWarning(null);
      } catch (riskErr) {
        if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
          return false;
        }
        if (snapReqId < riskCommittedSeqRef.current || snapReqId !== snapshotRequestRef.current) {
          return true;
        }
        riskCommittedSeqRef.current = snapReqId;
        setRisk(null);
        const parsed = getParsedApiError(riskErr);
        setRiskWarning(parsed.message || '风险数据获取失败，已降级为仅展示快照数据。');
      }
      return true;
    } catch (err) {
      if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        return false;
      }
      if (snapReqId < snapshotCommittedSeqRef.current || snapReqId !== snapshotRequestRef.current) {
        return true;
      }
      snapshotCommittedSeqRef.current = snapReqId;
      riskCommittedSeqRef.current = Math.max(riskCommittedSeqRef.current, snapReqId);
      setSnapshot(null);
      setRisk(null);
      setRiskWarning(null);
      setError(getParsedApiError(err));
      return false;
    }
  }, []);

  const handleRefreshFx = async () => {
    if (!hasAccounts || isLoading || fxRefreshing) {
      return;
    }

    const requestedViewKey = refreshViewKey;
    const requestedAccountId = queryAccountId;
    const requestedCostMethod = costMethod;
    const requestedRequestId = refreshContextRef.current.requestId + 1;
    refreshContextRef.current = {
      viewKey: requestedViewKey,
      requestId: requestedRequestId,
    };

    try {
      setFxRefreshing(true);
      setFxRefreshFeedback(null);
      const result = await portfolioApi.refreshFx({
        accountId: requestedAccountId,
      });
      if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        return;
      }
      const reloaded = await reloadSnapshotAndRiskForScope(
        requestedViewKey,
        requestedRequestId,
        requestedAccountId,
        requestedCostMethod,
      );
      if (!reloaded || !isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        return;
      }
      setFxRefreshFeedback(buildFxRefreshFeedback(result));
    } catch (err) {
      if (!isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        return;
      }
      setError(getParsedApiError(err));
    } finally {
      if (isActiveRefreshContext(requestedViewKey, requestedRequestId)) {
        setFxRefreshing(false);
      }
    }
  };

  const decisionSignalRiskPreviewItems = (risk?.decisionSignalRisk?.items ?? []).slice(0, 3);
  const formatDecisionSignalRiskAction = (signal: Partial<DecisionSignalItem>): string => (
    getDecisionActionLabel(
      signal.action,
      signal.actionLabel,
      null,
      text.alert,
      decisionActionLabels,
    ) ?? text.alert
  );
  const snapshotQualityMessage = snapshot?.dataQuality === 'partial' && snapshot.limitations?.length
    ? snapshot.limitations
      .map((limitation) => formatPortfolioLimitation(limitation, language))
      .join(language === 'en' ? '; ' : '；')
    : null;

  const handleSelectAccount = (rawValue: string) => {
    const next = normalizePortfolioAccountOption(rawValue);
    setPendingDelete(null);
    setPendingAccountDelete(null);
    userModifiedAccountRef.current = true;
    setRestoredAccountFallback(false);
    activeQueryAccountIdRef.current = next === 'all' ? undefined : next;
    setSelectedAccount(next);
    if (next === 'all') {
      persistSelectedAccountPreference('all');
      return;
    }
    const matched = accounts.find((item) => item.id === next);
    const fingerprint = buildPortfolioAccountFingerprint(matched);
    persistSelectedAccountPreference(fingerprint ?? 'all');
  };

  const handleSelectCostMethod = (rawValue: string) => {
    const next = normalizeStoredPortfolioCostMethod(rawValue);
    userModifiedCostMethodRef.current = true;
    setCostMethod(next);
    persistCostMethodPreference(next);
  };

  const accountPicker = (label: string, entry = false) => (
  <select
    aria-label={label}
    value={String(selectedAccount)}
    onChange={(e) => handleSelectAccount(e.target.value)}
    className={PORTFOLIO_SELECT_CLASS}
  >
    <option value="all">{entry ? '请选择具体账户' : text.allAccounts}</option>
    {accounts.map((account) => (
      <option key={account.id} value={account.id}>
        {account.name} (#{account.id})
      </option>
    ))}
  </select>
  );

  return (
    <div className="portfolio-page min-h-screen space-y-4 p-4 md:p-6">
      <section className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <h1 className="text-xl font-semibold text-foreground" title={text.description}>{text.title}</h1>
        {hasAccounts ? (
          <div className="min-w-0 sm:ml-auto">
            <div className="flex min-w-0 flex-nowrap items-center gap-1.5 sm:justify-end sm:gap-2 [&_select]:!h-9 [&_select]:!py-0 [&_select]:!pr-6 [&_select]:!pl-2.5 [&_select]:!text-sm sm:[&_select]:!pl-4">
              <div className="min-w-0 flex-1 sm:w-56 sm:flex-none" title={text.accountView}>
                {accountPicker(text.accountView)}
              </div>
              <div className="w-[5.75rem] shrink-0 sm:w-40" title={text.costMethod}>
                <select
                  aria-label={text.costMethod}
                  value={costMethod}
                  onChange={(e) => handleSelectCostMethod(e.target.value)}
                  className={PORTFOLIO_SELECT_CLASS}
                >
                  <option value="fifo">{text.fifo}</option>
                  <option value="avg">{text.avg}</option>
                </select>
              </div>
              <div className="flex shrink-0 flex-nowrap items-center justify-end gap-1 whitespace-nowrap sm:gap-2">
                <button
                  type="button"
                  className="btn-secondary inline-flex !h-9 w-9 shrink-0 items-center justify-center !px-0 !py-0 !text-sm sm:!w-auto sm:!px-3"
                  onClick={() => {
                    setShowCreateAccount((prev) => !prev);
                    setAccountCreateError(null);
                    setAccountCreateSuccess(null);
                  }}
                  title={showCreateAccount ? text.collapseCreate : text.createAccount}
                >
                  {showCreateAccount
                    ? <Minus className="h-4 w-4 sm:hidden" aria-hidden="true" />
                    : <Plus className="h-4 w-4 sm:hidden" aria-hidden="true" />}
                  <span className="sr-only sm:not-sr-only">{showCreateAccount ? text.collapseCreate : text.createAccount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={isLoading || fxRefreshing}
                  className="btn-secondary inline-flex !h-9 !w-9 shrink-0 items-center justify-center !px-0 !py-0"
                  title={isLoading ? text.refreshing : text.refreshData}
                >
                  <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span className="sr-only">{isLoading ? text.refreshing : text.refreshData}</span>
                </button>
                <button
                  type="button"
                  onClick={openAccountDeleteDialog}
                  disabled={!canDeleteSelectedAccount}
                  className="btn-secondary inline-flex !h-9 w-9 shrink-0 items-center justify-center !px-0 !py-0 !text-sm sm:!w-auto sm:!px-3 border-red-400/40 text-red-100 hover:bg-red-500/15 disabled:border-white/10 disabled:text-secondary"
                  title={accountDeleteLoading ? text.deletingAccount : text.deleteAccount}
                >
                  <Trash2 className="h-4 w-4 sm:hidden" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{accountDeleteLoading ? text.deletingAccount : text.deleteAccount}</span>
                </button>
              </div>
            </div>
          </div>
        ) : accountsLoadError ? (
          <div className="flex flex-wrap items-center gap-2">
            <InlineAlert
              variant="warning"
              className="inline-block rounded-lg px-3 py-2 text-xs shadow-none"
              message={accountsLoadError.message || text.noAccounts}
            />
            <button
              type="button"
              className="btn-secondary text-xs px-3 py-2"
              disabled={accountsLoading}
              onClick={() => void loadAccounts()}
            >
              {accountsLoading ? text.refreshing : text.retryLoadAccounts}
            </button>
          </div>
        ) : (
          <InlineAlert
            variant="warning"
            className="inline-block rounded-lg px-3 py-2 text-xs shadow-none"
            message={text.noAccounts}
          />
        )}
      </section>

      {error ? <ApiErrorAlert error={error} onDismiss={() => setError(null)} /> : null}
      {postWriteVerificationFailed ? (
        <InlineAlert variant="warning" message={text.postWriteVerificationFailed} />
      ) : null}
      {restoredAccountFallback ? (
        <InlineAlert
          variant="warning"
          title={text.restoredAccountFallbackTitle}
          message={text.restoredAccountFallbackMessage}
        />
      ) : null}
      {preferenceSaveFailureKind ? (
        <InlineAlert
          variant="warning"
          title={text.preferenceSaveWarningTitle}
          message={
            preferenceSaveFailureKind === 'cleared'
              ? text.preferenceSaveWarningCleared
              : text.preferenceSaveWarningReadOnly
          }
        />
      ) : null}
      {riskWarning ? (
        <InlineAlert
          variant="warning"
          title={text.riskDegraded}
          message={riskWarning}
        />
      ) : null}
      {writeWarning ? (
        <InlineAlert
          variant="warning"
          title={text.operationHint}
          message={writeWarning}
        />
      ) : null}
      {positionAnalysisMessage ? (
        <InlineAlert
          variant="success"
          title={text.analysisTask}
          message={positionAnalysisMessage}
        />
      ) : null}

      {(showCreateAccount || !hasAccounts) ? (
        <Card padding="md">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">{text.createAccount}</h2>
            {hasAccounts ? (
              <button
                type="button"
                className="btn-secondary text-xs px-3 py-1"
                onClick={() => {
                  setShowCreateAccount(false);
                  setAccountCreateError(null);
                  setAccountCreateSuccess(null);
                }}
              >
                {text.collapse}
              </button>
            ) : (
              <span className="text-xs text-secondary">{text.createAccountAutoSwitch}</span>
            )}
          </div>
          {accountCreateError ? (
            <InlineAlert
              variant="danger"
              className="mt-2 rounded-lg px-2 py-1 text-xs shadow-none"
              title={text.createAccountFailedTitle}
              message={accountCreateError}
            />
          ) : null}
          {accountCreateSuccess ? (
            <InlineAlert
              variant="success"
              className="mt-2 rounded-lg px-2 py-1 text-xs shadow-none"
              title={text.createAccountSucceededTitle}
              message={accountCreateSuccess}
            />
          ) : null}
          <form className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-2" onSubmit={handleCreateAccount}>
            <input
              className={`${PORTFOLIO_INPUT_CLASS} md:col-span-2`}
              placeholder={text.accountNamePlaceholder}
              value={accountForm.name}
              onChange={(e) => setAccountForm((prev) => ({ ...prev, name: e.target.value }))}
            />
            <input
              className={PORTFOLIO_INPUT_CLASS}
              placeholder={text.brokerPlaceholder}
              value={accountForm.broker}
              onChange={(e) => setAccountForm((prev) => ({ ...prev, broker: e.target.value }))}
            />
            <input
              className={PORTFOLIO_INPUT_CLASS}
              placeholder={text.baseCurrencyPlaceholder}
              value={accountForm.baseCurrency}
              onChange={(e) => setAccountForm((prev) => ({ ...prev, baseCurrency: e.target.value.toUpperCase() }))}
            />
            <select
              className={PORTFOLIO_SELECT_CLASS}
              value={accountForm.market}
              onChange={(e) => {
                const market = e.target.value as PortfolioAccountMarket;
                setAccountForm((prev) => ({
                  ...prev,
                  market,
                  // Follow the market's currency unless the user typed a different one.
                  baseCurrency: prev.baseCurrency === defaultCurrencyForMarket(prev.market)
                    ? defaultCurrencyForMarket(market)
                    : prev.baseCurrency,
                }));
              }}
            >
              {ACCOUNT_MARKETS.map(({ code, label }) => (
                <option key={code} value={code}>
                  {text.marketOption.replace('{market}', text[label]).replace('{code}', code)}
                </option>
              ))}
            </select>
            <button type="submit" className="btn-secondary text-sm" disabled={accountCreating}>
              {accountCreating ? text.creatingAccount : text.createAccountSubmit}
            </button>
          </form>
        </Card>
      ) : null}

      {snapshotQualityMessage ? (
        <InlineAlert
          variant="warning"
          title={text.snapshotPartialTitle}
          message={snapshotQualityMessage}
          className="rounded-xl px-3 py-2 text-xs shadow-none"
        />
      ) : null}

      <section className="grid grid-cols-2 gap-2 md:gap-3 xl:grid-cols-4">
        <Card variant="gradient" padding="none" className="min-w-0 [&_.gradient-border-card-inner]:p-3 md:[&_.gradient-border-card-inner]:p-4">
          <p className="text-[11px] text-secondary md:text-xs">{text.totalEquity}</p>
          <p className="mt-1 text-base font-semibold leading-tight text-foreground tabular-nums md:text-xl">{formatMoney(snapshot?.totalEquity, snapshot?.currency || 'CNY')}</p>
        </Card>
        <Card variant="gradient" padding="none" className="min-w-0 [&_.gradient-border-card-inner]:p-3 md:[&_.gradient-border-card-inner]:p-4">
          <p className="text-[11px] text-secondary md:text-xs">{text.totalMarketValue}</p>
          <p className="mt-1 text-base font-semibold leading-tight text-foreground tabular-nums md:text-xl">{formatMoney(snapshot?.totalMarketValue, snapshot?.currency || 'CNY')}</p>
        </Card>
        <Card variant="gradient" padding="none" className="min-w-0 [&_.gradient-border-card-inner]:p-3 md:[&_.gradient-border-card-inner]:p-4">
          <p className="text-[11px] text-secondary md:text-xs">{text.totalCash}</p>
          <p className="mt-1 text-base font-semibold leading-tight text-foreground tabular-nums md:text-xl">{formatMoney(snapshot?.totalCash, snapshot?.currency || 'CNY')}</p>
        </Card>
        <Card variant="gradient" padding="none" className="min-w-0 [&_.gradient-border-card-inner]:p-3 md:[&_.gradient-border-card-inner]:p-4">
          <div className="flex items-center justify-between gap-1.5 md:gap-3">
            <p className="min-w-0 truncate text-[11px] text-secondary md:text-xs">{text.fxStatus}</p>
            <button
              type="button"
              className="btn-secondary shrink-0 whitespace-nowrap !px-2 !py-0.5 !text-[11px] md:!px-3 md:!py-1 md:!text-xs"
              onClick={() => void handleRefreshFx()}
              disabled={!hasAccounts || isLoading || fxRefreshing}
            >
              {fxRefreshing ? text.refreshing : text.refreshFx}
            </button>
          </div>
          <div className="mt-1.5 md:mt-2">{snapshot?.fxStale === true
            ? <Badge variant="warning">{text.stale}</Badge>
            : snapshot?.fxStale === false
              ? <Badge variant="success">{text.latest}</Badge>
              : <Badge variant="default">{riskDashboardText.unavailable}</Badge>}</div>
          {fxRefreshFeedback ? (
            <InlineAlert
              variant={getFxRefreshFeedbackVariant(fxRefreshFeedback.tone)}
              title={text.fxRefreshResult}
              message={fxRefreshFeedback.text}
              className="mt-3 rounded-xl px-3 py-2 text-xs shadow-none"
            />
          ) : null}
        </Card>
      </section>

      <section className="grid grid-cols-1 gap-3 lg:grid-cols-4">
        <Card className="min-w-0 p-4 md:p-5 lg:col-span-3" padding="none">
          <div className="mb-3 flex flex-col gap-2 sm:mb-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-cyan" />
              <h2 className="text-sm font-semibold text-foreground">{riskDashboardText.title}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
              <span>{riskDashboardText.positions}: {positionCount}</span>
              <span>{text.totalMarketValue}: {formatMoney(portfolioMarketValue, snapshot?.currency || 'CNY')}</span>
            </div>
          </div>
          <div className="grid gap-2">
            <div className="min-w-0">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-secondary">
                <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                {riskDashboardText.riskFlags}
              </div>
              <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
                {portfolioRiskFlags.map((flag) => (
                  <PortfolioRiskFlagCard key={flag.key} flag={flag} text={riskDashboardText} />
                ))}
              </div>
            </div>

          </div>
        </Card>
        <Card className="min-w-0 flex flex-col" padding="sm">
          <h2 className="text-sm font-semibold text-foreground mb-1">
            {concentrationMode === 'sector' ? text.sectorConcentration : text.positionConcentrationFallback}
          </h2>
          {concentrationPieData.length > 0 ? (
            <div className="h-44 flex-1">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={concentrationPieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius="88%">
                    {concentrationPieData.map((entry, index) => (
                      <Cell key={`cell-${entry.name}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => `${Number(value).toFixed(2)}%`} />
                  <Legend iconSize={10} wrapperStyle={{ fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState
              title={text.noConcentrationTitle}
              description={text.noConcentrationDescription}
              className="border-none bg-transparent px-4 py-10 shadow-none"
            />
          )}
          <div className="mt-1 text-xs text-secondary space-y-1">
            <div>{text.displayScope}: {concentrationMode === 'sector' ? text.sectorDimension : text.positionDimensionFallback}</div>
            <div>{text.sectorAlert}: {riskAvailability.sectorConcentration ? (risk?.sectorConcentration?.alert ? text.yes : text.no) : riskDashboardText.unavailable}</div>
            <div>{text.topWeight}: {formatPct(concentrationTopWeight)}</div>
          </div>
        </Card>
      </section>

      <section>
        <Card className="min-w-0" padding="md">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-foreground">{text.positionsTitle}</h2>
            <span className="text-xs text-secondary">{formatUiText(text.countItems, { count: positionCount })}</span>
          </div>
          {portfolioSignalsWarning ? (
            <InlineAlert
              variant="warning"
              title={t('decisionSignals.portfolioWarningTitle')}
              message={portfolioSignalsWarning}
              className="mb-3 rounded-xl px-3 py-2 text-xs shadow-none"
            />
          ) : null}
          {snapshot === null ? (
            <EmptyState
              title={isLoading || (!accountSelectionReady && accountsLoading) ? text.refreshing : riskDashboardText.snapshotUnavailable}
              description={riskDashboardText.snapshotUnavailableDescription}
              className="border-none bg-transparent px-4 py-8 shadow-none"
            />
          ) : positionRows.length === 0 ? (
            <EmptyState
              title={text.noPositionsTitle}
              description={text.noPositionsDescription}
              className="border-none bg-transparent px-4 py-8 shadow-none"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-[800px] w-full text-sm">
                <thead className="text-xs text-secondary border-b border-white/10">
                  <tr>
                    <th className="text-left py-2 pr-2">{language === 'en' ? 'Security / Code' : '证券名称 / 代码'}</th>
                    <th className="text-right py-2 pr-2">{text.quantity}</th>
                    <th className="text-right py-2 pr-2">{text.avgCost}</th>
                    <th className="text-right py-2 pr-2">{text.lastPrice}</th>
                    <th className="text-right py-2 pr-2">{text.marketValue}</th>
                    <th className="text-right py-2 pr-3">
                      <span className="block">{text.unrealizedPnl}</span>
                      <span className="block">{text.returnPct}</span>
                    </th>
                    <th className="whitespace-nowrap text-right py-2 pr-3">
                      <span className="block">{language === 'en' ? 'Daily P&L' : '当日盈亏'}</span>
                      <span className="block">{language === 'en' ? 'Price change %' : '涨跌幅'}</span>
                    </th>
                    <th className="min-w-[9rem] text-right py-2 pr-3">{t('decisionSignals.portfolioColumn')}</th>
                    <th className="w-20 text-right py-2">{text.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {positionRows.map((row) => {
                    const rowKey = `${row.accountId}-${row.symbol}-${row.market}`;
                    const analyzing = Boolean(analyzingPositionKeys[rowKey]);
                    const signal = signalByPositionKey.get(rowKey);
                    const name = securityNames.get(normalizeStockCode(row.symbol))?.trim() || signal?.stockName?.trim();
                    return (
                    <tr key={rowKey} className="border-b border-white/5">
                      <td className="py-2 pr-2" title={selectedAccount === 'all' ? row.accountName : undefined}>
                        <div className="max-w-44 font-medium text-foreground">
                          <WatchlistLink code={row.symbol} name={name ?? undefined}>
                            {name && name !== row.symbol && <span className="block font-mono text-xs font-normal text-secondary">{row.symbol}</span>}
                          </WatchlistLink>
                        </div>
                      </td>
                      <td className="py-2 pr-2 text-right">{row.quantity.toFixed(2)}</td>
                      <td className="py-2 pr-2 text-right">{row.cycleUnitCost?.toFixed(4) ?? '—'}</td>
                      <td className="py-2 pr-2 text-right">
                        <div>{formatPositionPrice(row)}</div>
                        <div className={`text-[11px] ${hasPositionPrice(row) ? 'text-secondary' : 'text-warning'}`}>
                          {getPositionPriceLabel(row)}
                        </div>
                      </td>
                      <td className="py-2 pr-2 text-right">{formatPositionMoney(row.marketValueBase, row)}</td>
                      {[
                        { id: 'cycle', amount: row.cyclePnlBase, pct: row.cycleReturnPct },
                        { id: 'daily', amount: row.dailyPnlBase, pct: row.dailyChangePct },
                      ].map(({ id, amount, pct }) => (
                        <td key={id} className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">
                          <div className={hasPositionPrice(row) && amount != null ? getPnlToneClass(amount) : 'text-secondary'}>
                            {amount == null ? '—' : formatPositionMoney(amount, row)}
                          </div>
                          <div className={`text-xs ${hasPositionPrice(row) && pct != null ? getPnlToneClass(pct) : 'text-secondary'}`}>
                            {pct == null ? '—' : formatSignedPct(pct)}
                          </div>
                        </td>
                      ))}
                      <td className="py-2 pr-3 text-right align-top">
                        <PortfolioSignalSummary item={signal} loading={portfolioSignalsLoading} />
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void handleAnalyzePosition(row)}
                          disabled={analyzing}
                          className="btn-secondary px-2 py-1 text-xs disabled:cursor-wait disabled:opacity-60"
                        >
                          {analyzing ? text.submitting : text.analyze}
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </section>

      {writeBlocked && hasAccounts && !postWriteVerificationFailed ? (
        <InlineAlert
          variant="warning"
          className="rounded-lg px-3 py-2 text-xs shadow-none"
          message={text.writeBlocked}
        />
      ) : null}

      <section className="grid grid-cols-2 gap-2 md:gap-3 xl:grid-cols-4">
        <Card padding="none" className="min-w-0 p-3 md:p-4">
          <h3 className="mb-1.5 truncate text-xs font-semibold text-foreground md:mb-2 md:text-sm">{text.drawdownMonitor}</h3>
          <div className="space-y-0.5 text-[11px] text-secondary md:space-y-1 md:text-xs">
            <div>{text.maxDrawdown}: {riskAvailability.drawdown ? formatPct(risk?.drawdown?.maxDrawdownPct) : '--'}</div>
            <div>{text.currentDrawdown}: {riskAvailability.drawdown ? formatPct(risk?.drawdown?.currentDrawdownPct) : '--'}</div>
            <div>{text.alert}: {riskAvailability.drawdown ? (risk?.drawdown?.alert ? text.yes : text.no) : riskDashboardText.unavailable}</div>
          </div>
        </Card>
        <Card padding="none" className="min-w-0 p-3 md:p-4">
          <h3 className="mb-1.5 truncate text-xs font-semibold text-foreground md:mb-2 md:text-sm">{text.stopLossWarning}</h3>
          <div className="space-y-0.5 text-[11px] text-secondary md:space-y-1 md:text-xs">
            <div>{text.triggeredCount}: {riskAvailability.stopLoss ? (risk?.stopLoss?.triggeredCount ?? 0) : '--'}</div>
            <div>{text.nearCount}: {riskAvailability.stopLoss ? (risk?.stopLoss?.nearCount ?? 0) : '--'}</div>
            <div>{text.alert}: {riskAvailability.stopLoss ? (risk?.stopLoss?.nearAlert ? text.yes : text.no) : riskDashboardText.unavailable}</div>
          </div>
        </Card>
        <Card padding="none" className="min-w-0 p-3 md:p-4">
          <h3 className="mb-1.5 truncate text-xs font-semibold text-foreground md:mb-2 md:text-sm">{text.scope}</h3>
          <div className="space-y-0.5 text-[11px] text-secondary md:space-y-1 md:text-xs">
            <div>{text.accountCount}: {snapshot?.accountCount ?? '--'}</div>
            <div>{text.currency}: {snapshot?.currency || '--'}</div>
            <div>{text.costMethodShort}: {(snapshot?.costMethod || costMethod).toUpperCase()}</div>
          </div>
        </Card>
        <Card padding="none" className="min-w-0 p-3 md:p-4">
          <h3 className="mb-1.5 truncate text-xs font-semibold text-foreground md:mb-2 md:text-sm">{text.aiRiskSignals}</h3>
          <div className="space-y-0.5 text-[11px] text-secondary md:space-y-1 md:text-xs">
            {!riskAvailability.decisionSignalRisk ? (
              <div className="text-warning">{text.aiRiskUnavailable}</div>
            ) : (
              <>
                <div>{text.aiRiskTotal}: {risk?.decisionSignalRisk?.total ?? 0}</div>
                <div className="text-[10px] md:text-xs">
                  {text.sellSignals}: {risk?.decisionSignalRisk?.actions?.sell ?? 0} · {text.reduceSignals}: {risk?.decisionSignalRisk?.actions?.reduce ?? 0} · {text.alertSignals}: {risk?.decisionSignalRisk?.actions?.alert ?? 0}
                </div>
                {decisionSignalRiskPreviewItems.length > 0 ? (
                  <div className="space-y-1 pt-1">
                    {decisionSignalRiskPreviewItems.map((item) => (
                      <div key={`${item.accountId ?? 'all'}-${item.market}-${item.symbol}-${item.signal.id ?? item.signal.action}`} className="truncate text-foreground">
                        {item.symbol} · {formatDecisionSignalRiskAction(item.signal)}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div>{text.noAiRiskSignals}</div>
                )}
              </>
            )}
          </div>
        </Card>
      </section>

      <section className="portfolio-entry grid min-w-0 gap-3">
        <Card padding="md">
          <div className="entry-heading">
            <h3 id="portfolio-trade-entry">交易流水</h3>
            {tradeRows.length > 0 && <><span>金额不含费税</span>{hasAccounts && accountPicker('录入账户', true)}</>}
          </div>
            <div className="ledger-filters">
              <select id="portfolio-events" className={PORTFOLIO_SELECT_CLASS} value={eventType} onChange={(e) => setEventType(e.target.value as EventType)}>
                <option value="trade">交易流水</option>
                <option value="corporate">公司行为</option>
              </select>
              <button type="button" className="btn-secondary text-sm" onClick={() => { refreshCash(value => value + 1); void loadEvents(); }} disabled={eventLoading}>
                {eventLoading ? '加载中...' : '刷新流水'}
              </button>
              <input className={PORTFOLIO_INPUT_CLASS} type="date" aria-label="交易起始日期" value={eventDateFrom} onChange={(e) => setEventDateFrom(e.target.value)} />
              <input className={PORTFOLIO_INPUT_CLASS} type="date" aria-label="交易结束日期" value={eventDateTo} onChange={(e) => setEventDateTo(e.target.value)} />
              <input className={PORTFOLIO_INPUT_CLASS} placeholder="按股票代码筛选" value={eventSymbol}
                onChange={(e) => setEventSymbol(e.target.value)} />
            {eventType === 'trade' ? (
              <select className={PORTFOLIO_SELECT_CLASS} value={eventSide} onChange={(e) => setEventSide(e.target.value as '' | PortfolioSide)}>
                <option value="">全部买卖方向</option>
                <option value="buy">买入</option>
                <option value="sell">卖出</option>
              </select>
            ) : null}
            {eventType === 'corporate' ? (
              <select className={PORTFOLIO_SELECT_CLASS} value={eventActionType}
                onChange={(e) => setEventActionType(e.target.value as '' | PortfolioCorporateActionType)}>
                <option value="">全部公司行为</option>
                <option value="cash_dividend">现金分红</option>
                <option value="split_adjustment">拆并股调整</option>
              </select>
            ) : null}
            </div>
            <div className="ledger-scroll">
              {!accountSelectionReady ? (
                accountsLoading ? (
                  <EmptyState
                    title={text.ledgerAwaitingAccountsTitle}
                    description={text.ledgerAwaitingAccountsDescription}
                    className="border-none bg-transparent px-3 py-6 shadow-none"
                  />
                ) : (
                  <InlineAlert
                    variant="warning"
                    title={text.ledgerAccountsFailedTitle}
                    message={text.ledgerAccountsFailedMessage}
                    className="rounded-lg px-3 py-2 text-xs shadow-none"
                  />
                )
              ) : eventsError ? (
                <InlineAlert
                  variant="danger"
                  title="流水加载失败"
                  message={eventsError.message || '无法加载事件流水，请刷新重试。'}
                  className="rounded-lg px-3 py-2 text-xs shadow-none"
                />
              ) : (
                <>
                  {eventType === 'trade' && tradeEvents.length > 0 && <table>
                    <thead><tr>{['日期','方向','证券代码','成交价','数量','成交金额','费税','币种',writeBlocked ? '账户' : '操作'].map(label => <th key={label}>{label}</th>)}</tr></thead>
                    <tbody>{tradeEvents.map(item => <tr key={item.id}>
                      <td>{item.tradeDate}</td><td className={item.side === 'buy' ? 'text-red-500' : 'text-emerald-500'}>{formatSideLabel(item.side)}</td>
                      <td>{item.symbol}</td><td>{item.price}</td><td>{item.quantity}</td>
                      <td>{(item.quantity * item.price).toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</td>
                      <td>{Number((item.fee + item.tax).toFixed(4))}</td><td>{item.currency}</td>
                      <td>{writeBlocked ? '#'+item.accountId : <button onClick={() => openDeleteDialog({
                        eventType: 'trade', id: item.id,
                        message: `确认删除 ${item.tradeDate} 的${formatSideLabel(item.side)}流水 ${item.symbol}（数量 ${item.quantity}，价格 ${item.price}）吗？`,
                      })}>删除</button>}</td>
                    </tr>)}</tbody>
                  </table>}
                  {eventType === 'corporate' && corporateEvents.map((item) => (
                    <div key={`ca-${item.id}`} className="flex items-start justify-between gap-3 border-b border-white/5 py-2 text-xs text-secondary">
                      <div className="min-w-0">
                        {item.effectiveDate} {formatCorporateActionLabel(item.actionType)} {item.symbol}
                      </div>
                      {!writeBlocked ? (
                        <button
                          type="button"
                          className="btn-secondary shrink-0 !px-3 !py-1 !text-[11px]"
                          onClick={() => openDeleteDialog({
                            eventType: 'corporate',
                            id: item.id,
                            message: `确认删除 ${item.effectiveDate} 的公司行为 ${formatCorporateActionLabel(item.actionType)}（${item.symbol}）吗？`,
                          })}
                        >
                          删除
                        </button>
                      ) : null}
                    </div>
                  ))}
                  {!eventLoading
                    && ((eventType === 'trade' && tradeEvents.length === 0)
                      || (eventType === 'corporate' && corporateEvents.length === 0)) ? (
                        <EmptyState
                          title="暂无流水"
                          description="调整筛选条件或先录入一笔交易、资金流水或公司行为。"
                          className="border-none bg-transparent px-3 py-6 shadow-none"
                        />
                      ) : null}
                </>
              )}
            </div>
            {totalEventPages > 1 && <div className="flex items-center justify-between text-xs text-secondary">
              <span>第 {eventPage} / {totalEventPages} 页</span>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary text-xs px-3 py-1" disabled={eventPage <= 1}
                  onClick={() => setEventPage((prev) => Math.max(1, prev - 1))}>
                  上一页
                </button>
                <button type="button" className="btn-secondary text-xs px-3 py-1" disabled={eventPage >= totalEventPages}
                  onClick={() => setEventPage((prev) => Math.min(totalEventPages, prev + 1))}>
                  下一页
                </button>
              </div>
            </div>}
          {tradeRows.map((row, index) => {
            const update = (patch: Partial<typeof row>) => setTradeRows(rows =>
              rows.map(item => item.id === row.id ? { ...item, ...patch } : item));
            return <form key={row.id} className="entry-row entry-trade" onSubmit={e => void handleTradeSubmit(e, row)}>
              <label>方向<select value={row.side} className={row.side === 'buy' ? 'text-red-500' : 'text-emerald-500'}
                onChange={e => update({ side: e.target.value as PortfolioSide })}>
                <option value="buy">买入</option><option value="sell">卖出</option>
              </select></label>
              <label>日期<input type="date" value={row.tradeDate} onChange={e => update({ tradeDate: e.target.value })} required /></label>
              <label>证券代码<input placeholder="股票代码（例如 600519）" value={row.symbol} onChange={e => update({ symbol: e.target.value })} required /></label>
              <label>成交价<input type="number" step="0.0001" min="0.0001" placeholder="成交价（必填）" value={row.price} onChange={e => update({ price: e.target.value })} required /></label>
              <label>数量<input type="number" step="0.0001" min="0.0001" placeholder="数量（必填）" value={row.quantity} onChange={e => update({ quantity: e.target.value })} required /></label>
              <div>成交金额<output>{row.quantity && row.price ? (Number(row.price) * Number(row.quantity)).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : '—'}</output></div>
              <label>手续费<input type="number" step="0.0001" min="0" placeholder="0" value={row.fee} onChange={e => update({ fee: e.target.value })} /></label>
              <label>税费<input type="number" step="0.0001" min="0" placeholder="0" value={row.tax} onChange={e => update({ tax: e.target.value })} /></label>
              <div className="entry-buttons">
                <button type="submit" className="btn-secondary" disabled={!writableAccountId || tradeSubmitting}>提交交易</button>
                <button type="button" aria-label={`移除交易草稿 ${index + 1}`} disabled={tradeSubmitting}
                  onClick={() => setTradeRows(rows => rows.filter(item => item.id !== row.id))}>×</button>
              </div>
            </form>;
          })}
          <button className="entry-add" onClick={() => {
            const row = newTradeRow(nextRow.current++);
            setTradeRows(rows => [...rows, rows.length ? { ...row, symbol: rows.at(-1)!.symbol, tradeDate: rows.at(-1)!.tradeDate } : row]);
          }}>＋ 添加交易行</button>
        </Card>
        <Card padding="md">
          <div className="entry-heading"><h3>资金流水</h3>
            {cashRows.length > 0 && <><span>币种留空使用账户基准币</span>{hasAccounts && accountPicker('资金录入账户', true)}</>}
          </div>
          {accountSelectionReady && <CashLedgerDetails key={selectedAccount} accountId={queryAccountId} revision={cashRevision} pageSize={DEFAULT_PAGE_SIZE}
            onDelete={item => openDeleteDialog({eventType: 'cash', id: item.id,
              message: `确认删除 ${item.eventDate} 的资金流水（${formatCashDirectionLabel(item.direction)} ${item.amount} ${item.currency}）吗？`})} />}
          {cashRows.map((row, index) => {
            const update = (patch: Partial<typeof row>) => setCashRows(rows =>
              rows.map(item => item.id === row.id ? { ...item, ...patch } : item));
            return <form key={row.id} className="entry-row entry-cash" onSubmit={e => void handleCashSubmit(e, row)}>
              <label>方向<select value={row.direction} onChange={e => update({ direction: e.target.value as PortfolioCashDirection })}>
                <option value="in">流入</option><option value="out">流出</option>
              </select></label>
              <label>日期<input type="date" value={row.eventDate} onChange={e => update({ eventDate: e.target.value })} required /></label>
              <label>金额<input type="number" min="0.0001" step="0.0001" placeholder="金额" value={row.amount} onChange={e => update({ amount: e.target.value })} required /></label>
              <label>币种<input placeholder={writableAccount?.baseCurrency || '账户基准币'} value={row.currency} onChange={e => update({ currency: e.target.value.toUpperCase() })} /></label>
              <label>备注<input placeholder="可选" value={row.note} onChange={e => update({ note: e.target.value })} /></label>
              <div className="entry-buttons">
                <button type="submit" className="btn-secondary" disabled={!writableAccountId || cashSubmitting}>提交资金流水</button>
                <button type="button" aria-label={`移除资金草稿 ${index + 1}`} disabled={cashSubmitting}
                  onClick={() => setCashRows(rows => rows.filter(item => item.id !== row.id))}>×</button>
              </div>
            </form>;
          })}
          <button className="entry-add" onClick={() => {
            const row = newCashRow(nextRow.current++);
            setCashRows(rows => [...rows, rows.length ? { ...row, eventDate: rows.at(-1)!.eventDate, currency: rows.at(-1)!.currency } : row]);
          }}>＋ 添加资金行</button>
        </Card>
        <Card style={{ display: "none" }} padding="md">
          <h3 className="text-sm font-semibold text-foreground mb-3">手工录入：公司行为</h3>
          <form className="grid gap-2 lg:grid-cols-5 [&>div]:col-span-2" onSubmit={handleCorporateSubmit}>
            <input className={PORTFOLIO_INPUT_CLASS} placeholder="股票代码" value={corpForm.symbol}
              onChange={(e) => updateCorpForm((prev) => ({ ...prev, symbol: e.target.value }))} required />
            <div className="grid grid-cols-2 gap-2">
              <input className={PORTFOLIO_INPUT_CLASS} type="date" value={corpForm.effectiveDate}
                onChange={(e) => updateCorpForm((prev) => ({ ...prev, effectiveDate: e.target.value }))} required />
              <select className={PORTFOLIO_SELECT_CLASS} value={corpForm.actionType}
                onChange={(e) => updateCorpForm((prev) => ({ ...prev, actionType: e.target.value as PortfolioCorporateActionType }))}>
                <option value="cash_dividend">现金分红</option>
                <option value="split_adjustment">拆并股调整</option>
              </select>
            </div>
            {corpForm.actionType === 'cash_dividend' ? (
              <input className={PORTFOLIO_INPUT_CLASS} type="number" min="0" step="0.000001" placeholder="每股分红"
                value={corpForm.cashDividendPerShare}
                onChange={(e) => updateCorpForm((prev) => ({ ...prev, cashDividendPerShare: e.target.value, splitRatio: '' }))} required />
            ) : (
              <input className={PORTFOLIO_INPUT_CLASS} type="number" min="0" step="0.000001" placeholder="拆并股比例"
                value={corpForm.splitRatio}
                onChange={(e) => updateCorpForm((prev) => ({ ...prev, splitRatio: e.target.value, cashDividendPerShare: '' }))} required />
            )}
            <button type="submit" className="btn-secondary w-full" disabled={!writableAccountId || corpSubmitting}>提交企业行为</button>
          </form>
        </Card>
      </section>

      <section hidden>
        <Card padding="md">
          <h3 id="portfolio-csv-import" className="text-sm font-semibold text-foreground mb-3">券商 CSV 导入</h3>
          <div className="space-y-2">
            {brokerLoadWarning ? (
              <InlineAlert
                variant="warning"
                className="rounded-lg px-2 py-1 text-xs shadow-none"
                message={brokerLoadWarning}
              />
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <select className={PORTFOLIO_SELECT_CLASS} value={selectedBroker} onChange={(e) => setSelectedBroker(e.target.value)}>
                {brokers.length > 0 ? (
                  brokers.map((item) => <option key={item.broker} value={item.broker}>{formatBrokerLabel(item.broker, item.displayName)}</option>)
                ) : (
                  <option value="huatai">huatai（华泰）</option>
                )}
              </select>
              <label className={PORTFOLIO_FILE_PICKER_CLASS}>
                选择 CSV
                <input type="file" accept=".csv" className="hidden"
                  onChange={(e) => setCsvFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
              </label>
            </div>
            <div className="flex items-center gap-2 text-xs text-secondary">
              <input id="csv-dry-run" type="checkbox" checked={csvDryRun} onChange={(e) => setCsvDryRun(e.target.checked)} />
              <label htmlFor="csv-dry-run">仅预演（不写入）</label>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary flex-1" disabled={!csvFile || csvParsing} onClick={() => void handleParseCsv()}>
                {csvParsing ? '解析中...' : '解析文件'}
              </button>
              <button type="button" className="btn-secondary flex-1"
                disabled={!csvFile || !writableAccountId || csvCommitting} onClick={() => void handleCommitCsv()}>
                {csvCommitting ? '提交中...' : '提交导入'}
              </button>
            </div>
            {csvParseResult ? (
              <InlineAlert
                variant={getCsvParseVariant(csvParseResult)}
                title="CSV 解析结果"
                message={`有效 ${csvParseResult.recordCount} 条，跳过 ${csvParseResult.skippedCount} 条，错误 ${csvParseResult.errorCount} 条。`}
                className="rounded-lg px-3 py-2 text-xs shadow-none"
              />
            ) : null}
            {activeCsvCommitEntry ? (
              <InlineAlert
                variant={getCsvCommitVariant(activeCsvCommitEntry.result, activeCsvCommitEntry.dryRun)}
                title={activeCsvCommitEntry.dryRun ? 'CSV 预演结果' : 'CSV 提交结果'}
                message={`${activeCsvCommitEntry.dryRun ? '预演检查' : '实际写入'}：写入 ${activeCsvCommitEntry.result.insertedCount} 条，重复 ${activeCsvCommitEntry.result.duplicateCount} 条，失败 ${activeCsvCommitEntry.result.failedCount} 条。`}
                className="rounded-lg px-3 py-2 text-xs shadow-none"
              />
            ) : null}
          </div>
        </Card>


      </section>
      <ConfirmDialog
        isOpen={Boolean(pendingDelete)}
        title="删除错误流水"
        message={pendingDelete?.message || '确认删除这条流水吗？'}
        confirmText={deleteLoading ? '删除中...' : '确认删除'}
        cancelText="取消"
        isDanger
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deleteLoading) {
            setPendingDelete(null);
          }
        }}
      />
      <ConfirmDialog
        isOpen={Boolean(pendingAccountDelete)}
        title={text.deleteAccountTitle}
        message={
          pendingAccountDelete
            ? formatUiText(text.deleteAccountMessage, {
              name: pendingAccountDelete.accountName,
              id: pendingAccountDelete.accountId,
            })
            : ''
        }
        confirmText={accountDeleteLoading ? text.deletingAccount : text.deleteAccountConfirm}
        isDanger
        onConfirm={() => void handleConfirmAccountDelete()}
        onCancel={() => {
          if (!accountDeleteLoading) {
            setPendingAccountDelete(null);
          }
        }}
      />
    </div>
  );
};

export default PortfolioPage;
