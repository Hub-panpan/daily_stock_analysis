import { useEffect, useState } from 'react';
import { WatchlistLink } from '../components/common/WatchlistLink';
import { Activity, ChartNoAxesColumn, Radio, Wallet, RefreshCw, ArrowUpDown, BookOpen } from 'lucide-react';
import { LineChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { Drawer } from '../components/common/Drawer';
import { parseRotationReport } from '../utils/rotationReport';
import './rotation.css';

type Row = {
  code: string;
  name: string;
  rank?: number;
  move?: number;
  close: number;
  corr20: number;
  corr60: number;
  up20: number;
  down20: number;
  rs20: number;
  bias10: number;
  bias20: number;
  bias60: number;
  j: number;
  white: number;
  yellow: number;
  brick_direction: number;
  rules: Record<string, string>;
};
type Snapshot = {
  day: string;
  signal: string;
  rows: Row[];
  market: {
    close: number;
    change_pct: number;
    two_day_pct: number;
    regime: { kind: number; days: number };
    trade_position: { last_signal?: { date: string; kind: number } };
  };
  account: {
    equity: number;
    cash: number;
    drawdown: number;
    rounds: number;
    wins: number;
    plan: string[];
    selling: boolean;
    positions: Record<string, { price: number; qty: number; gain: number; value: number; date: string }>;
    fills: string[];
  };
};
type Entry = { day: string; state: string; report?: string; data?: Snapshot };
type Dashboard = {
  group: string;
  enabled: boolean;
  times: string[];
  initial: number;
  history: Entry[];
  preview: Partial<Entry>;
};
const url = '/api/v1/index-board/rotation/';
const fmt = (n?: number | null, k = 2) =>
  n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k });
const pct = (n?: number) => (n == null ? '—' : (n > 0 ? '+' : '') + fmt(n) + '%');
const tone = (n: number) => (n > 0 ? 'rot-up' : n < 0 ? 'rot-down' : '');
type Field =
  'rank' | 'close' | 'corr20' | 'corr60' | 'rs20' | 'up20' | 'down20' | 'bias10' | 'bias20' | 'bias60' | 'j';
export default function RotationPage() {
  const { language } = useUiLanguage();
  const t = (zh: string, en: string) => (language === 'en' ? en : zh);
  const [guideOpen, setGuideOpen] = useState(false);
  const [info, setInfo] = useState<Dashboard>();
  const [error, setError] = useState(false);
  const [sending, setSending] = useState(false);
  const [reload, setReload] = useState(0);
  const [tab, setTab] = useState(0);
  const [source, setSource] = useState('');
  const [field, setField] = useState<Field>('rank');
  const [asc, setAsc] = useState(true);
  const [query, setQuery] = useState('');
  const busy = ['loading', 'interpreting'].includes(info?.preview.state ?? '');
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const { data } = await api.get<Dashboard>(url + 'overview', { signal: controller.signal });
        if (controller.signal.aborted) return;
        setInfo(data);
        setError(false);
        if (['loading', 'interpreting'].includes(data.preview.state ?? '')) timer = setTimeout(read, 3500);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [reload]);
  async function run() {
    setSending(true);
    try {
      const { data } = await api.post<Dashboard>(url + 'preview');
      setInfo(data);
      setSource('preview');
      setTab(0);
      setReload((r) => r + 1);
    } catch {
      setError(true);
    } finally {
      setSending(false);
    }
  }
  const history = info?.history ?? [];
  const official = history.find((h) => h.data)?.data;
  const account = official?.account;
  const preview = info?.preview;
  const showPreview =
    source === 'preview' || (!source && !!preview?.data && (!official || preview.data.day > official.day));
  const entry = showPreview ? preview : history.find((h) => h.day === (source || official?.day));
  const data = entry?.data;
  const market = data?.market;
  const last = market?.trade_position.last_signal;
  const equity = account?.equity ?? info?.initial ?? 100000;
  const curve = history
    .flatMap((h) => (h.data ? [{ day: h.day, value: h.data.account.equity }] : []))
    .reverse();
  const labels: Record<Field, string> = {
    rank: t('排名', 'Rank'),
    close: t('收盘', 'Close'),
    corr20: t('20日相关', '20D corr'),
    corr60: t('60日相关', '60D corr'),
    rs20: t('相对沪深300', 'vs CSI 300'),
    up20: t('上涨弹性', 'Up beta'),
    down20: t('下跌弹性', 'Down beta'),
    bias10: 'MA10',
    bias20: 'MA20',
    bias60: 'MA60',
    j: 'KDJ · J',
  };
  const fields = (Object.keys(labels) as Field[]).slice(1);
  const ranked = (data?.rows ?? []).filter((r) => r.rank != null);
  const leaders = ranked.filter((r) => (r.rank ?? Infinity) <= 5);
  const signed = leaders.some((r) => r.corr20 < 0 || r.corr60 < 0);
  const breadth = ([
    ['bias20', t('站上 MA20', 'Above MA20')],
    ['rs20', t('20 日跑赢沪深 300', 'Beat CSI 300 · 20D')],
    ['brick_direction', t('砖形走高', 'Rising brick')],
  ] as const).map(([key, label]) => {
    const valid = ranked.filter((r) => r[key] != null);
    return { label, total: valid.length, count: valid.filter((r) => r[key] > 0).length };
  });
  const rows = (data?.rows ?? [])
    .filter((r) => (r.name + r.code).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => {
      const x = a[field],
        y = b[field];
      return x == null ? (y == null ? 0 : 1) : y == null ? -1 : (asc ? 1 : -1) * (x - y);
    });
  const heading = (f: Field) => (
    <th key={f}>
      <button
        onClick={() => {
          setField(f);
          setAsc(field === f ? !asc : f === 'rank');
        }}
      >
        {labels[f]} {field === f ? asc ? '↑' : '↓' : <ArrowUpDown size={12} />}
      </button>
    </th>
  );
  const group = info?.group;
  const renderReportBody = (report?: string) => {
    if (!report) return null;
    const { aiModel, aiText, quantitative, disclaimer } = parseRotationReport(report);
    if (!aiText) return <article>{report}</article>;
    return (
      <>
        <div className="rot-ai">
          <div className="rot-ai-head">
            <span className="rot-ai-badge">{t('AI 解读', 'AI commentary')}</span>
            {aiModel && <code className="rot-ai-model">{aiModel}</code>}
          </div>
          <p className="rot-ai-body">{aiText}</p>
          {disclaimer && <p className="rot-ai-note">{disclaimer}</p>}
        </div>
        {quantitative && (
          <details className="rot-raw">
            <summary>{t('量化播报原文', 'Quantitative broadcast text')}</summary>
            <article>{quantitative}</article>
          </details>
        )}
      </>
    );
  };
  const scheduleLabel = [
    info?.enabled
      ? t('交易日大盘复盘后运行', 'After market review') + ' · ' + info.times.join(' / ')
      : t('定时任务未开启', 'Schedule off'),
    t('仅模拟交易', 'Paper trading only'),
  ].join(' · ');
  return (
    <div className="rotation text-foreground">
      <header>
        <div>
          <h1>
            {t('ETF轮动', 'ETF rotation')} <small title={group}>{group}</small>
          </h1>
          <p className="rot-wide">{scheduleLabel}</p>
        </div>
        <div className="rot-actions">
          <button className="rot-help" aria-haspopup="dialog" onClick={() => setGuideOpen(true)}>
            <BookOpen size={16} />
            <span className="rot-wide">{t('战法说明指引', 'Strategy guide')}</span>
            <span className="rot-compact">{t('指引', 'Guide')}</span>
          </button>
          <button className="btn-primary" disabled={busy || sending || !group} onClick={run}>
            <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
            <span className="rot-wide">{busy || sending ? t('分析中', 'Running') : t('手动执行分析', 'Run preview')}</span>
            <span className="rot-compact">{busy || sending ? t('分析中', 'Running') : t('分析', 'Run')}</span>
          </button>
        </div>
      </header>
      {error && (
        <button onClick={() => setReload((r) => r + 1)}>
          {t('读取失败，点击重试', 'Request failed. Retry')}
        </button>
      )}
      {info && !group && (
        <p>{t('请先配置自选分组', 'Configure a watchlist group first')} AMV_ROTATION_GROUP</p>
      )}
      {preview?.state === 'failed' && (
        <p role="alert">
          {t(
            '预览未完成，请检查活跃市值、行情和复权数据后重试。',
            'Preview failed. Check market data and retry.',
          )}
        </p>
      )}
      <section className="rot-summary">
        <div>
          <span><Activity size={16} />{t('活跃市值 · 亿', 'AMV · 100M')}</span>
          <strong>{fmt(market?.close, 1)}</strong>
          <small className={tone(market?.change_pct ?? 0)}>{pct(market?.change_pct)}</small>
        </div>
        <div>
          <span><ChartNoAxesColumn size={16} />{t('市场环境', 'Market regime')}</span>
          <strong className={market ? tone(market.regime.kind ? 1 : -1) : undefined}>{market ? (market.regime.kind ? t('多头', 'Bull') : t('空头', 'Bear')) : '—'}</strong>
          <small>{market ? market.regime.days + t(' 个交易日', ' sessions') : '—'}</small>
        </div>
        <div>
          <span><Radio size={16} />{t('当日信号', 'Signal')}</span>
          <strong>{data ? data.signal || t('无新信号', 'No change') : '—'}</strong>
          <small>{last ? t('上次 ', 'Last ') + (last.kind ? 'B' : 'S') + ' · ' + last.date : '—'}</small>
        </div>
        <div>
          <span><Wallet size={16} />{t('正式模拟账户 · 元', 'Paper equity · CNY')}</span>
          <strong>{fmt(equity)}</strong>
          <small>
            {account?.selling
              ? t('待退出', 'Exit pending')
              : account?.plan.length
                ? t('待建仓', 'Entry pending')
                : Object.keys(account?.positions ?? {}).length
                  ? t('持仓中', 'Invested')
                  : t('空仓等待 B 点', 'Waiting for B')}
          </small>
        </div>
      </section>
      <Drawer
        isOpen={guideOpen}
        onClose={() => setGuideOpen(false)}
        title={t('ETF轮动战法说明指引', 'ETF rotation strategy guide')}
        side="right"
      >
        <div className="rot-guide">
          <p className="rot-compact">{scheduleLabel}</p>
          <h2>{t('为什么用活跃市值选 ETF？', 'Why track active market value?')}</h2>
          <p>{t(
            '先用活跃市值的 B/S 信号决定何时参与，再从自选组中找近期与市场涨跌最同步的 5 只 ETF。多空区间帮助理解市场环境，进入多头区间本身不会触发买入。',
            'AMV buy and sell signals time exposure. The portfolio targets five ETFs whose daily returns move most closely with AMV. A bullish regime alone does not trigger a purchase.',
          )}</p>
          <p>{t(
            '高相关只说明涨跌节奏相近。比如两只 ETF 都跟随市场上涨，涨幅较小的那只也可能排名更高。前五还可能集中在同一行业，市场下跌时一起回撤。',
            'High correlation measures co-movement. An ETF with smaller gains can rank higher. Several picks may track the same sector and fall together.',
          )}</p>
          {[
            [
              t('多头、B 点和持仓为什么会不同？', 'Regime, signals and positions'),
              t('先看「当日信号」。多空区间描述市场环境，B/S 由活跃市值自己的持仓状态和收盘数据计算，模拟账户还要等下一交易日开盘执行。三个状态可以不同。', 'Regime describes the market. AMV signals use their own position state and closing data. Paper fills follow at the next open. These states can differ.'),
              t('B 点：活跃市值策略空仓时，当日涨幅 ≥ 4%，或今天与上一交易日涨跌幅相加 ≥ 4%，且当天没有跌到 −2.3% 或更低。两日直接相加，不算复利。例如昨日 +2.5%、今日 +1.5%，合计正好 4%，满足条件。', 'B: while AMV is flat, a daily gain of at least 4% or a two-session sum of at least 4% qualifies unless today is down 2.3% or more. Add returns directly: +2.5% and +1.5% qualify.'),
              t('S 点：活跃市值策略持仓时，单日跌幅 ≥ 2.3%，或收盘低于含当天在内的 10 日均值，任一成立就触发。恰好等于均线不算跌破。这里比较的是活跃市值，不看单只 ETF 是否破线。', 'S: while invested, AMV falls at least 2.3% in a day or closes strictly below its rolling 10-session mean including today. Equality does not count. Individual ETF averages do not trigger exits.'),
              t('「上次 B」只说明历史信号。若启动模拟时已经错过它，即使市场仍在多头区间，也要等下一次新的 B。', 'A prior B is historical. A newly started paper account waits for a fresh B even during a bullish regime.'),
            ],
            [
              t('怎样从 20 日和 60 日相关性看主线？', 'Reading 20D and 60D correlations'),
              t('相关系数介于 −1 和 +1。越接近 +1，日涨跌越同步；接近 0，线性关系弱；接近 −1，走势越倾向相反。0.85 不代表胜率 85%，也不能说明谁涨得更多。', 'Correlation runs from −1 (opposite) through 0 (little linear relationship) to +1 (aligned). A reading of 0.85 gives neither an 85% win rate nor a return forecast.'),
              t('假设甲的 20 日 / 60 日为 0.86 / 0.42，乙为 0.81 / 0.78。甲近期更同步，乙在两个窗口表现较一致。程序仍把甲排在乙前面，不会把两个数字平均。两个窗口有重叠，不能据此断定趋势会延续。', 'Suppose A shows 0.86 / 0.42 and B shows 0.81 / 0.78. A tracks more closely lately, while B is consistent across windows. A ranks higher on 20D alone. The overlapping windows cannot establish persistence.'),
              t('没有最低相关性门槛。即使整体相关性偏弱，也按有效名次选前五。箭头表示相对上一份正式快照的名次变化。原第 8 名变第 3 名显示 ↑5。', 'There is no correlation floor. Arrows track rank against the prior scheduled snapshot. Moving from eighth to third shows ↑5.'),
            ],
            [
              t('相对强度和涨跌弹性分别回答什么？', 'Relative strength and directional sensitivity'),
              t('相对沪深 300 看谁跑得快。ETF 近 20 日累计涨 6%，沪深 300 涨 2%，相对强度就是 +4 个百分点。若分别跌 3% 和 5%，仍是 +2 个百分点，说明跌得少。', 'Relative strength is the 20-session ETF return minus CSI 300 return. +6% versus +2% gives +4 percentage points. −3% versus −5% still gives +2 points.'),
              t('弹性看幅度。把最近 20 日按活跃市值上涨、下跌分成两组，分别计算 ETF 日收益对活跃市值日收益的回归斜率。平盘不计。单侧少于 5 天或该侧活跃市值涨跌幅没有变化时显示 —。', 'Split the last 20 sessions by AMV sign, excluding flat days. Each beta is the slope of ETF returns against AMV returns for that side. A dash means fewer than five observations or zero AMV variance.'),
              t('例如上涨弹性 1.3、下跌弹性 1.6，说明历史样本中下跌侧更敏感。即使相关性很高，也要留意下行波动。斜率描述样本关系，不能直接当作明天的涨跌幅。', 'An up beta of 1.3 and down beta of 1.6 suggest greater sensitivity on down days in this sample. Slopes do not predict tomorrow’s return.'),
            ],
            [
              t('均线、白黄线、砖形和战法命中怎么看？', 'Technical columns and strategy matches'),
              t('MA10、MA20、MA60 列显示偏离率。用复权收盘价除以对应均价，再减 1。例如收盘 1.05、20 日均价 1.00，MA20 显示 +5%。正值表示站在均线上方，负值表示在下方。', 'MA columns show adjusted close divided by the respective average minus one. A close of 1.05 versus a 20-day average of 1.00 gives +5%. Negative means below the average.'),
              t('白线是对收盘价连续做两次 10 日指数平滑，黄线是 14、28、57、114 日均价的平均。白上黄表示短期趋势线高于较长期基准。历史不足 114 根日线时，黄线暂不可用。', 'White applies a 10-day EMA twice. Yellow averages the 14, 28, 57 and 114-day moving averages and needs 114 bars. White above yellow places the short trend above its longer baseline.'),
              t('砖形比较平滑后的指标与前一天的高低，升为红、降为绿，和当天 K 线颜色可能不同。KDJ 的 J 值反映短线动量，可能超出 0 到 100。战法列列出命中的 B1、宽松版、B2 或周线 B1。即使多项命中，也不会替代活跃市值 B 点。', 'Brick color tracks a smoothed indicator versus yesterday, red for rising and green for falling. KDJ J may extend outside 0–100. B1, relaxed B1, B2 and weekly B1 matches cannot replace an AMV B.'),
            ],
            [
              t('算一笔从买入到卖出的账', 'A worked trade from entry to exit'),
              t('假设本轮有 10 万元，每只预算 2 万元。若开盘价为 1 元，买 20,000 份加手续费要 20,002 元，超过预算。按 100 份向下取整，实际买 19,900 份，费用 1.99 元，合计支出 19,901.99 元，剩余 98.01 元留在现金里。', 'With ¥100,000, each budget is ¥20,000. At ¥1, 20,000 units cost ¥20,002 including fees. Rounding down to 19,900 units gives a ¥1.99 fee, ¥19,901.99 total and ¥98.01 unspent.'),
              t('假设没有分红和拆分，退出开盘价为 1.10 元。卖出金额 21,890 元，手续费 2.189 元，扣除买入总支出后净赚约 1,985.82 元。买卖两边均按万一计算，不补足到 5 元。', 'Without distributions or splits, selling at ¥1.10 yields ¥21,890 gross with a ¥2.189 fee. Net profit is about ¥1,985.82 after entry costs. Both sides charge 0.01% with no minimum.'),
              t('持仓期间按实际收盘价估值，分红计入现金，拆分调整份额。下一轮按届时现金重新等分。模拟按历史开盘价成交，未模拟滑点、排队和部分成交。', 'Holdings use raw closing prices. Dividends credit cash and splits adjust units. The next round divides available cash again. Historical open fills omit slippage, order queues and partial execution.'),
            ],
            [
              t('账户收益、回撤和盈利轮数如何核对？', 'Equity, drawdown and winning rounds'),
              t('账户权益等于现金加全部持仓市值。累计收益用当前权益除以初始 10 万元再减 1。持仓收益已计买入手续费和已收分红，卖出手续费等实际模拟退出时再扣。', 'Equity equals cash plus market value. Total return divides equity by the initial ¥100,000 and subtracts one. Open gains include entry costs and dividends. Exit fees apply at the simulated sale.'),
              t('最大回撤看历次正式快照中，从此前最高权益跌下来的最深幅度。比如从 11 万元降到 9.9 万元，该次回撤为 −10%。盘中波动不会逐笔计入。', 'Maximum drawdown is the deepest fall from prior peak equity across scheduled snapshots. ¥110,000 to ¥99,000 is −10%. Intraday swings are excluded.'),
              t('一篮子全部卖完才算一轮。退出后现金高于本轮建仓前现金才计为盈利，持平不算赢。即使 5 只中有 3 只赚钱，整轮仍可能亏损。', 'A round closes once the entire basket exits. Cash must exceed the starting balance to count as a win. Three winning ETFs out of five can still produce a losing round.'),
            ],
            [
              t('为什么没有排名、成交或历史记录？', 'Missing rankings, fills or records'),
              t('先看行情日期。正式任务要求活跃市值更新到当天、至少有 66 条历史记录，并检查 ETF 和基准的近期交易日是否齐全。可排名的 ETF 少于 5 只时，暂停本次计算，不拿缺失值凑数。', 'Check the date first. Scheduled runs require current AMV data with at least 66 bars and recent ETF and benchmark coverage. Fewer than five valid ranks stalls the run.'),
              t('再区分缺行情和无法成交。有行情但开盘价无效、无成交量或最高价等于最低价时，买入跳过，卖出顺延。若整根日线缺失，程序先等待数据，不能把它当作已成交。', 'With a bar but no valid open, volume or trading range, entries are skipped and exits deferred. Missing required bars instead trigger a data retry.'),
              t('最后核对来源。手动预览使用本地最新活跃市值日期，仅在服务内存中保留，重启后清空。切换历史排名不会回拨正式账户。资金曲线至少需要两期正式快照。', 'Manual preview uses the latest local AMV date and clears on restart. Viewing past ranks leaves the current paper account unchanged. The curve needs two scheduled snapshots.'),
            ],
          ].map(([question, ...answers], index) => (
            <details key={question}>
              <summary>{String(index + 1).padStart(2, '0')}{'\u3000'}{question}</summary>
              {answers.map((answer) => <p key={answer}>{answer}</p>)}
            </details>
          ))}
          <h2>{t('程序每天怎样执行？', 'How the daily run works')}</h2>
          <ol>
            {[
              [t('收盘后核对数据', 'Check closing data'), t(
                '交易日定时大盘复盘结束后，程序读取分组、活跃市值、ETF 和沪深 300 行情，先按历史开盘价结算此前的计划，再判断今天的新信号。',
                'After scheduled market review, load the watchlist, AMV, ETF and CSI 300 data. Settle prior plans at recorded opens before acting on today’s signal.',
              )],
              [t('每天排名，空仓遇 B 才锁定前五', 'Rank daily and select on B when flat'), t(
                '用截至当日的 20 个交易日，计算 ETF 复权日涨跌幅与活跃市值日涨跌幅的皮尔逊相关系数。按系数从高到低取前五，同分按代码升序。搜索和表头排序不会改变名单。',
                'Rank by Pearson correlation of adjusted ETF daily returns with AMV daily returns over 20 sessions through today. Take the top five, breaking ties by ascending code. Table controls do not affect selection.',
              )],
              [t('下一交易日开盘模拟买入', 'Enter at the next trading open'), t(
                '每只分配本轮资金的 20%，含手续费按 100 份向下取整，买卖各按成交额的万分之一（0.01%）收费，免 5 元最低收费。例如成交 1 万元，单边费用为 1 元。无量或一字行情跳过买入，资金留作现金，不递补第六名。',
                'Allocate 20% per pick in lots of 100 units, including costs of 0.01% per side with no minimum (¥1 on ¥10,000). Skip zero-volume or single-price entries and retain cash without replacing the pick.',
              )],
              [t('持仓观察，排名变化不换股', 'Monitor without rotating mid-round'), t(
                '对照 60 日相关性看同步性是否稳定，用相对沪深 300 强度看是否跑赢，用上下跌弹性看涨跌幅度。均线、白黄线、KDJ、砖形和战法命中辅助复盘，均不参与选股或调仓。',
                'Compare 60-day correlation for persistence, excess return versus CSI 300 for strength, and up/down betas for sensitivity. These and technical signals are for review only.',
              )],
              [t('出现 S 后计划清仓', 'Plan the exit on S'), t(
                '出现 S 点，或程序核对发现活跃市值策略已退出持仓状态，就计划下一交易日开盘全部卖出。无量或一字行情顺延卖出。清仓后等待新的 B 点，重新选股。',
                'An S or an AMV position already marked closed schedules a full exit at the next open. Defer zero-volume or single-price exits. Once flat, wait for a new B and select again.',
              )],
              [t('保存快照与复盘', 'Archive the session'), t(
                '定时任务保存排名和模拟账户，生成报告并尝试推送飞书。AI 只解读结果。数据不足或计算失败时约每 15 分钟重试至 20 点，仍失败则提醒，不补买错过的 B 点。',
                'Save rankings and paper equity, generate a report and attempt Feishu delivery. AI only comments. Retry data or calculation failures roughly every 15 minutes until 20:00 Shanghai time, then alert without replaying missed entries.',
              )],
            ].map(([title, body]) => (
              <li key={title}><strong>{title}</strong><p>{body}</p></li>
            ))}
          </ol>
          <aside>{t(
            '举例：周五收盘出现 B，若周一开市，就按周一开盘价模拟买入，周一收盘任务才记账。周一排名即使变了，仍使用周五名单。手动执行仅预览，不记账、不推送，全程不连接券商。',
            'Example: a Friday B fixes the basket. If Monday trades, Monday’s closing run records fills at Monday’s open using Friday’s picks. Manual previews never book trades or notify. No broker is connected.',
          )}</aside>
        </div>
      </Drawer>
      <section className="rot-card">
        <nav>
          {[t('动态排名', 'Ranking'), t('模拟账户', 'Account'), t('历史复盘', 'History')].map((name, i) => (
            <button key={i} aria-pressed={i === tab} onClick={() => setTab(i)}>
              {name}
            </button>
          ))}
        </nav>
        {tab === 0 && (
          <>
            <header>
              <select
                aria-label={t('行情日期', 'Snapshot')}
                value={showPreview ? 'preview' : (entry?.day ?? '')}
                onChange={(e) => setSource(e.target.value)}
              >
                {preview?.state && (
                  <option value="preview">
                    {t('手动预览', 'Preview')} · {preview.data?.day ?? '…'}
                  </option>
                )}
                {history
                  .filter((h) => h.data)
                  .map((h) => (
                    <option key={h.day} value={h.day}>
                      {h.day} · {t('定时', 'Scheduled')}
                    </option>
                  ))}
                {!history.length && !preview?.state && (
                  <option value="">{t('暂无快照', 'No snapshots')}</option>
                )}
              </select>
              <input
                type="search"
                placeholder={t('搜索代码或名称', 'Search code or name')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </header>
            <p>
              {t(
                '按20日相关性选前五。手动预览不记账、不推送。',
                'Top five by 20-day correlation. Preview does not trade or notify.',
              )}
            </p>
            {data && !query.trim() && (
              <div className="rot-viz">
                <section>
                  <div className="rot-viz-title">
                    <strong>{t('相关性前五', 'Top correlations')}</strong>
                    <small><em />{t('20日', '20D')} <em />{t('60日', '60D')}</small>
                  </div>
                  {leaders.map((r) => (
                    <div className="rot-leader" key={r.code}>
                      <b>{r.rank}</b>
                      <span title={r.name}>
                        <WatchlistLink code={r.code} name={r.name} />
                      </span>
                      <div>
                        {[r.corr20, r.corr60].map((v, i) => (
                          <div key={i} className="rot-track">
                            {v != null && <i style={{
                              left: (signed ? 50 + Math.min(v, 0) * 50 : 0) + '%',
                              width: Math.min(1, Math.abs(v)) * (signed ? 50 : 100) + '%',
                            }} />}
                          </div>
                        ))}
                      </div>
                      <b>{fmt(r.corr20, 3)}</b><small>{fmt(r.corr60, 3)}</small>
                    </div>
                  ))}
                </section>
                <section>
                  <div className="rot-viz-title">
                    <strong>{t('自选池强度', 'Pool breadth')}</strong>
                    <small>{ranked.length}{t(' 只参排', ' ranked')}</small>
                  </div>
                  {breadth.map(({ label, total, count }) => (
                    <div key={label} className="rot-breadth">
                      <span>{label}</span><b>{total ? count + ' / ' + total : '—'}</b>
                      <div className="rot-track"><i style={{ width: (total ? count / total * 100 : 0) + '%' }} /></div>
                    </div>
                  ))}
                </section>
              </div>
            )}
            {data ? (
              <>
                <div className="rot-scroll">
                  <table>
                    <thead>
                      <tr>
                        {heading('rank')}
                        <th>
                          {t('证券', 'ETF')} · {rows.length}
                        </th>
                        {fields.map(heading)}
                        <th>{t('白黄线 / 砖形', 'Lines / Brick')}</th>
                        <th>{t('战法命中', 'Signals')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.code}>
                          <td>
                            <b className={r.rank && r.rank <= 5 ? 'rot-best' : ''}>{r.rank ?? '—'}</b>
                          </td>
                          <td>
                            <WatchlistLink code={r.code} name={r.name}>
                              <small>
                                {r.code}
                                {r.move ? '  ' + (r.move > 0 ? '↑' : '↓') + Math.abs(r.move) : ''}
                              </small>
                            </WatchlistLink>
                          </td>
                          {fields.map((f) => (
                            <td
                              key={f}
                              className={f === 'rs20' || f.startsWith('bias') ? tone(r[f] ?? 0) : ''}
                            >
                              {f === 'corr20' ? (
                                <i style={{ backgroundSize: Math.abs(r[f] ?? 0) * 100 + '% 100%' }}>
                                  {fmt(r[f], 3)}
                                </i>
                              ) : f.startsWith('bias') ? (
                                pct(r[f])
                              ) : (
                                fmt(r[f], f === 'close' || f === 'corr60' ? 3 : 2)
                              )}
                            </td>
                          ))}
                          <td>
                            {r.yellow == null
                              ? '—'
                              : r.white > r.yellow
                                ? t('白上黄', 'W > Y')
                                : t('白下黄', 'W ≤ Y')}{' '}
                            /{' '}
                            {r.brick_direction > 0
                              ? t('红', 'Up')
                              : r.brick_direction < 0
                                ? t('绿', 'Down')
                                : '—'}
                          </td>
                          <td>
                            {Object.keys(r.rules)
                              .filter((k) => r.rules[k] === 'matched')
                              .join(' · ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p>
                  {t(
                    '相对强度为20日超额百分点，均线列为收盘偏离率。弹性按20日计算，单侧少于5天显示 —。',
                    '20D excess in pp. MA columns show price deviations. Betas need five observations per side.',
                  )}
                </p>
              </>
            ) : (
              <div className="rot-empty">
                {busy
                  ? t('正在核对行情并计算排名…', 'Calculating rankings…')
                  : t(
                      '暂无排名，点击手动执行分析查看最近一期行情。',
                      'Run a preview for the latest available session.',
                    )}
              </div>
            )}
            {entry?.report && (
              <details open>
                <summary>{t('本期量化与 AI 解读', 'Quantitative and AI report')}</summary>
                {renderReportBody(entry.report)}
              </details>
            )}
            {preview?.state === 'interpreting' && (
              <p>{t('排名已就绪，AI 正在生成解读…', 'Ranking ready. Writing commentary…')}</p>
            )}
          </>
        )}
        {tab === 1 && (
          <>
            <h2>
              {t('模拟资金曲线', 'Equity curve')} · {official?.day ?? t('尚未记账', 'Not started')}
            </h2>
            <p>
              {t('现金', 'Cash')} ¥{fmt(account?.cash ?? equity)} · {t('累计收益', 'Return')}{' '}
              {pct((equity / (info?.initial ?? equity) - 1) * 100)} · {t('最大回撤', 'Drawdown')}{' '}
              {pct((account?.drawdown ?? 0) * 100)} · {t('盈利轮数', 'Wins')} {account?.wins ?? 0}/
              {account?.rounds ?? 0}
            </p>
            {curve.length > 1 ? (
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={curve}>
                  <XAxis dataKey="day" minTickGap={35} />
                  <YAxis domain={['auto', 'auto']} width={85} />
                  <Tooltip />
                  <Line dataKey="value" stroke="#3289ef" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="rot-empty">
                {t('积累两期正式快照后显示资金曲线', 'Two scheduled snapshots required')}
              </div>
            )}
            <h2>{t('当前持仓', 'Positions')}</h2>
            {account?.plan.length ? (
              <p>
                {t('待建仓', 'Pending')} {account.plan.join(' · ')}
              </p>
            ) : null}
            {Object.entries(account?.positions ?? {}).map(([code, p]) => (
              <article key={code}>
                {code} · {p.date} · {p.qty} × {fmt(p.price, 3)} · ¥{fmt(p.value)} · {pct(p.gain * 100)}
              </article>
            ))}
            {!Object.keys(account?.positions ?? {}).length && <p>{t('当前无持仓', 'No open positions')}</p>}
            <h2>{t('模拟成交流水', 'Fills')}</h2>
            {history
              .flatMap((h) => h.data?.account.fills ?? [])
              .map((f, i) => (
                <article key={i}>{f}</article>
              ))}
          </>
        )}
        {tab === 2 && (
          <>
            {!history.length && (
              <div className="rot-empty">
                {t('首份定时报告生成后在此归档。手动预览见动态排名。', 'Scheduled reports will appear here.')}
              </div>
            )}
            {history.map((h) => (
              <details key={h.day}>
                <summary>
                  {h.day} · {h.data?.signal || '—'} ·{' '}
                  {h.data?.rows
                    .filter((r) => r.rank && r.rank <= 5)
                    .map((r) => r.name)
                    .join(' / ')}
                </summary>
                {h.data && (
                  <button
                    className="text-primary"
                    onClick={() => {
                      setSource(h.day);
                      setTab(0);
                      setQuery('');
                    }}
                  >
                    {t('查看当日排名', 'View ranking')}
                  </button>
                )}
                {renderReportBody(h.report)}
              </details>
            ))}
          </>
        )}
      </section>
    </div>
  );
}
