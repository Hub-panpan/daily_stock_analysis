import { useEffect, useState, type ReactNode } from 'react';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import apiClient from '../../api';
import { num, rows, type FetchResult, type PageResult } from '../../utils/vibeEvidence';
import { blockOf, parseReview, staleNote, type ReviewBlockId } from '../../utils/vibeMarketReview';
import type { ReviewTiersResult } from '../../utils/vibeReviewTiers';

const base = '/api/v1/market-sentiment/daily-review/vibe';
const noData = '数据源本次未返回可用数据';
const percent = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
const numeral = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const amount = (value: number | null | undefined) => value == null ? '—' : `${(value / 1e8).toFixed(2)} 亿`;

const movementColor = (value: number | null | undefined) =>
  value == null || value === 0 ? 'text-secondary-text' : value > 0 ? 'text-price-up' : 'text-price-down';

function Movement({ value, format = percent }: {
  value: number | null | undefined;
  format?: (value: number | null | undefined) => string;
}) {
  return <span className={`font-medium tabular-nums ${movementColor(value)}`}>{format(value)}</span>;
}

const signedAmount = (value: number | null | undefined) => `${value != null && value > 0 ? '+' : ''}${amount(value)}`;

function Table({ headings, entries }: { headings: string[]; entries: ReactNode[][] }) {
  if (!entries.length) return <p className="text-sm text-secondary-text">{noData}</p>;
  return <div className="max-h-96 overflow-auto">
    <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
      <thead className="sticky top-0 bg-surface text-secondary-text"><tr>{headings.map(label => <th key={label} scope="col" className="px-2 py-2 font-medium">{label}</th>)}</tr></thead>
      <tbody>{entries.map((entry, index) => <tr key={index} className="border-t border-subtle hover:bg-hover">
        {entry.map((cell, col) => <td key={col} className="px-2 py-2">{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function MarketHistoryChart({ kind, points, partial, ma20, ma60 }: {
  kind: 'turnover' | 'margin';
  points: { date: string; value: number | null }[];
  partial?: boolean;
  ma20?: number | null;
  ma60?: number | null;
}) {
  const isTurnover = kind === 'turnover';
  const values = points.slice(-60).map(({ date, value }) => ({
    date, value: value == null ? null : value / 1e8,
  }));
  if (!values.some(item => item.value != null)) return <p className="text-sm text-secondary-text">{noData}</p>;
  const orange = '#f59e0b';
  return <div className="w-full min-w-0" style={{ height: isTurnover ? 220 : 160 }} data-testid={`review-chart-${kind}`}>
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <ComposedChart data={values} margin={{ top: 12, right: 16, left: 0, bottom: 2 }}>
        <CartesianGrid vertical={false} stroke="currentColor" opacity={0.13} />
        <XAxis dataKey="date" tickFormatter={day => String(day).slice(5)} tick={{ fontSize: 10, fill: 'currentColor' }}
          tickMargin={7} minTickGap={24} axisLine={false} tickLine={false} />
        <YAxis width={62} tick={{ fontSize: 10, fill: 'currentColor' }} tickFormatter={value => numeral(Number(value))}
          domain={isTurnover ? [0, 'auto'] : ['auto', 'auto']} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={{ background: 'hsl(var(--popover))', color: 'hsl(var(--popover-foreground))', borderRadius: 8 }}
          formatter={value => [`${numeral(Number(value))} 亿元`, isTurnover ? '两市成交额' : '两融余额']} />
        {isTurnover ? <>
          <Bar dataKey="value" fill={orange} isAnimationActive={false}>
            {values.map((row, index) => <Cell key={row.date} fill={partial && index === values.length - 1 ? '#94a3b8' : orange} />)}
          </Bar>
          {ma20 != null && <ReferenceLine y={ma20 / 1e8} stroke={orange} strokeDasharray="5 4" label={{ value: '20 日均', position: 'insideTopLeft', fontSize: 10, fill: orange }} />}
          {ma60 != null && <ReferenceLine y={ma60 / 1e8} stroke="#94a3b8" strokeDasharray="5 4" label={{ value: '60 日均', position: 'insideBottomLeft', fontSize: 10, fill: '#94a3b8' }} />}
        </> : <Line type="linear" dataKey="value" stroke={orange} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />}
      </ComposedChart>
    </ResponsiveContainer>
  </div>;
}

function MetricCards({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode }[] }) {
  return <div className={`grid grid-cols-2 gap-2 ${items.length === 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
    {items.map(item => <div key={item.label} className="min-w-0 rounded-lg border border-subtle bg-surface/50 px-3 py-2.5">
      <p className="text-[11px] text-secondary-text">{item.label}</p>
      <p className="mt-1 font-mono text-lg font-semibold tabular-nums">{item.value}</p>
      {item.sub && <p className="mt-1 text-[11px] leading-4 text-secondary-text">{item.sub}</p>}
    </div>)}
  </div>;
}

export default function VibeReviewSections({ revision }: { revision: number }) {
  const [page, setPage] = useState<PageResult | null>(null);
  const [quotes, setQuotes] = useState<FetchResult | null>(null);
  const [tiers, setTiers] = useState<ReviewTiersResult | null>(null);
  const [live, setLive] = useState(true);
  const [loadedKey, setLoadedKey] = useState('');
  const requestKey = `${revision}:${live}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    const params = { refresh: revision > 0, live };
    const options = { signal: controller.signal, timeout: 85_000 };
    void apiClient.get<FetchResult>(`${base}/global`, { ...options, params })
      .then(response => {
        if (!controller.signal.aborted) setQuotes(response.data);
      }).catch(() => {
        if (!controller.signal.aborted) setQuotes(null);
      });
    void apiClient.get<PageResult>(`${base}/page`, { ...options, params }).then(async response => {
      if (controller.signal.aborted) return;
      setPage(response.data);
      setLoadedKey(requestKey);
      setTiers(null);
      const day = response.data.context.review_date;
      if (!day) return;
      const result = await apiClient.get<ReviewTiersResult>(`${base}/tiers`, {
        ...options, params: { refresh: revision > 0, trade_date: day },
      }).catch(() => null);
      if (!controller.signal.aborted) setTiers(result?.data ?? null);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setPage(null);
        setTiers(null);
        setLoadedKey(requestKey);
      }
    });
    return () => controller.abort();
  }, [requestKey, revision, live]);

  const data = parseReview(page);
  const { breadth, short, trend, flow, turnover, margin, valuation, dragon } = data;
  function block(id: ReviewBlockId | undefined, title: string, day: string | null | undefined, content: ReactNode) {
    const source = id && blockOf(page, id);
    const stale = id && staleNote(page, id, day ?? null);
    return <section className="min-w-0 rounded-xl border border-subtle bg-surface/60 p-4">
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      {(day || stale) && <p className="mb-3 text-xs text-secondary-text">{day} {stale && <span className="text-amber-500">{stale}</span>}</p>}
      {source && source.via_fallback && <p className="mb-3 text-xs text-amber-500">{source.via_fallback.note}</p>}
      {content ?? <p role="status" className="text-sm text-secondary-text">{source && source.error ? source.error : loading ? '加载中…' : noData}</p>}
    </section>;
  }

  const globalNames: Record<string, string> = { usDJI: '道琼斯', usIXIC: '纳斯达克综合', hkHSI: '恒生指数', hkHSTECH: '恒生科技' };
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-2">
      <div>
        <h2 className="font-semibold">市场全景</h2>
        <p className="mt-1 text-xs text-secondary-text">
          {page?.context.review_date ?? (loading ? '正在读取 Vibe Research 行情' : 'Vibe Research 数据暂不可用')}
          {page?.context.live ? ' · 盘中快照' : ''}
        </p>
      </div>
      <div className="flex gap-1" aria-label="行情模式">
        {[true, false].map(mode => <button key={String(mode)} type="button" aria-pressed={live === mode} onClick={() => setLive(mode)}
          className={`rounded-lg border px-3 py-1.5 text-xs ${live === mode ? 'border-primary/40 text-primary' : 'border-subtle text-secondary-text'}`}>
          {mode ? '盘中优先' : '完整交易日'}
        </button>)}
      </div>
    </div>

    {page && <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {[
        ['涨跌面', breadth?.label || '—'],
        ['两市成交额', amount(trend?.lastAmount)],
        ['涨停 / 跌停', `${numeral(short?.zt)} / ${numeral(short?.dt)}`],
        ['最高连板', numeral(short?.maxBoards)],
        ['两融余额', amount(margin?.balance)],
        ['沪深 300 市盈率', numeral(valuation?.pe)],
      ].map(([label, value]) => <div key={label} className="rounded-lg border border-subtle px-3 py-2">
        <p className="text-xs text-secondary-text">{label}</p><p className="mt-1 text-sm font-semibold tabular-nums">{value}</p>
      </div>)}
    </section>}
    {block(undefined, '海外指数 · 腾讯快照', undefined, quotes && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Object.entries(globalNames).map(([code, name]) => {
        const quote = rows(quotes.envelope).find(row => row.key === code);
        const price = quote?.fields.price;
        const change = num(quote?.fields.change_pct);
        return <div key={code} className="border-t border-subtle pt-2 text-sm">
          <div className="text-secondary-text">{name}</div>
          <div className={`mt-1 text-lg font-semibold tabular-nums ${movementColor(change)}`}>{numeral(num(price))}</div>
          <div className="text-xs"><Movement value={change} /></div>
          <div className="mt-1 text-[10px] text-muted-text">{price?.fetched_at?.slice(0, 16).replace('T', ' ')}</div>
        </div>;
      })}
    </div>)}

    {block('breadth', '全市场涨跌分布 · 沪深京', breadth?.date, breadth && <>
      <p className="mb-3 text-sm"><span className="text-price-up">上涨 {numeral(breadth.up)}</span> · <span className="text-price-down">下跌 {numeral(breadth.down)}</span> · <span className="text-secondary-text">平盘 {numeral(breadth.flat)}</span> · 成交额 {amount(breadth.amount)}</p>
      {!!breadth.buckets.length && <div className="mb-4 overflow-x-auto"><div className="flex min-w-[660px] gap-1">
        {breadth.buckets.map(bucket => <div key={bucket.key} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1 text-[9px] text-secondary-text">
          <span>{numeral(bucket.count)}</span>
          <div className={`w-full rounded-t ${bucket.key > 0 ? 'bg-[var(--home-price-up)]' : bucket.key < 0 ? 'bg-[var(--home-price-down)]' : 'bg-slate-400/60'}`}
            style={{ height: bucket.count / Math.max(1, ...breadth.buckets.map(value => value.count)) * 72 }} />
          <span className="text-center">{bucket.label}</span>
        </div>)}
      </div></div>}
      <Table headings={['市场', '上涨', '下跌', '平盘', '成交额']} entries={breadth.exchanges.map(item => [item.name, <span className="text-price-up">{numeral(item.up)}</span>, <span className="text-price-down">{numeral(item.down)}</span>, numeral(item.flat), amount(item.amount)])} />
    </>)}

    <div className="grid gap-4 lg:grid-cols-2">
      {block('sentiment', '短线情绪与连板梯队', short?.dates.sentiment, short && <>
        <p className="mb-3 text-sm"><span className="text-price-up">涨停 {numeral(short.zt)}</span> · 炸板 {numeral(short.zb)} · <span className="text-price-down">跌停 {numeral(short.dt)}</span> · 最高 {numeral(short.maxBoards)} 板</p>
        <p className="mb-3 text-xs text-secondary-text">封板率 {short.sealRate == null ? '—' : percent(short.sealRate * 100)} · {short.dates.zt} {short.ladder.map(item => `${item.boards}${item.plus ? '+' : ''} 板 ${item.count} 只`).join(' · ')}</p>
        <Table headings={['证券', '行业', '连板', '首封', '题材归因']} entries={short.stocks.map(item => [`${item.name} ${item.code}`, item.industry, numeral(item.boards), item.firstSeal || '—', item.reason || '—'])} />
      </>)}
      {block('yzt', '昨日涨停今日表现', short?.dates.yzt, short?.yesterday && <>
        <p className="mb-3 text-sm">平均 <Movement value={short.yesterday.avg} /> · 中位数 <Movement value={short.yesterday.median} /> · <span className="text-price-up">上涨 {short.yesterday.up}</span> · <span className="text-price-down">下跌 {short.yesterday.down}</span></p>
        {short.promotion ? <Table headings={['梯队', '样本', '晋级', '晋级率']} entries={short.promotion.map(item => [item.label, item.base, item.promoted, item.rate == null ? '—' : percent(item.rate * 100)])} />
          : <p className="text-xs text-secondary-text">{short.promotionGap}</p>}
      </>)}
    </div>

    {block(undefined, '涨停行业分档 · 东财与同花顺', tiers?.date, tiers && <Table headings={['行业', '分档', '今日涨停', '前两日', '代表证券', '题材标签']} entries={tiers.groups.map(group => [
      group.industry, tiers.tiers.find(tier => tier.id === group.tier)?.label ?? '—', group.today,
      group.prev.map(numeral).join(' / '), group.stocks.map(stock => stock.name || stock.symbol).join('、'),
      group.tags.map(tag => tag.tag).join('、'),
    ])} />)}

    {block('trend', '主要指数中长线与量能', trend?.date, trend && <>
      <Table headings={['指数', '收盘', '当日', '5 日', '20 日', '60 日', '250 日', '年初至今', 'MA20', 'MA60', 'MA250', '距年内高点']} entries={trend.indices.map(item => [
        item.name, numeral(item.close), <Movement value={item.chg} />, <Movement value={item.r5} />, <Movement value={item.r20} />, <Movement value={item.r60} />, <Movement value={item.r250} />, <Movement value={item.ytd} />,
        numeral(item.ma20), numeral(item.ma60), numeral(item.ma250), <Movement value={item.offHigh} />,
      ])} />
    </>)}

    <div className="grid gap-4 lg:grid-cols-2">
      {block('trend', '两市成交额（亿元）', trend?.amountDate, trend && <>
        <p className="mb-2 text-xs text-secondary-text">{trend.partial ? '盘中累计' : '最新'} {amount(trend.lastAmount)} · 20 日均 {amount(trend.ma20)} · 60 日均 {amount(trend.ma60)}</p>
        <MarketHistoryChart kind="turnover" points={trend.amounts.map(item => ({ date: item.date, value: item.total }))}
          partial={trend.partial} ma20={trend.ma20} ma60={trend.ma60} />
        <p className="text-[11px] text-secondary-text">沪深两市成交额合计，虚线标记 20 日与 60 日均值。</p>
      </>)}
      {block('margin', '两融余额（亿元）', margin?.date, margin && <>
        <p className="mb-2 text-xs text-secondary-text">交易日数据于下一交易日公布。</p>
        <MarketHistoryChart kind="margin" points={margin.series.map(item => ({ date: item.date, value: item.balance }))} />
        <MetricCards items={[
          { label: '比 5 个交易日前', value: <Movement value={margin.chg5} format={signedAmount} /> },
          { label: '比 20 个交易日前', value: <Movement value={margin.chg20} format={signedAmount} /> },
          { label: '近 5 日融资净买入', value: <Movement value={margin.netBuy5} format={signedAmount} />, sub: `融资余额占流通市值 ${percent(margin.floatPct).replace(/^\+/, '')}` },
        ]} />
      </>)}
    </div>

    {block('valuation', '沪深 300 估值与国债收益率', valuation?.date, valuation && <>
      <MetricCards items={[
        { label: '市盈率', value: valuation.pe == null ? '—' : `${numeral(valuation.pe)} 倍`, sub: `计算用股本口径 ${numeral(valuation.peCalc)} 倍` },
        { label: '股息率', value: percent(valuation.dy).replace(/^\+/, ''), sub: `计算用股本口径 ${percent(valuation.dyCalc).replace(/^\+/, '')}` },
        { label: '10 年国债收益率', value: percent(valuation.y10).replace(/^\+/, ''), sub: valuation.y10Date },
        { label: '股息率 − 国债（百分点）', value: <Movement value={valuation.dySpread} format={value => value == null ? '—' : `${value > 0 ? '+' : ''}${numeral(value)}`} />,
          sub: `盈利收益率 − 国债 ${numeral(valuation.eySpread)} 个百分点` },
      ]} />
      <p className="mt-2 text-[11px] text-secondary-text">市盈率与股息率来自中证指数，国债收益率来自中债。盈利收益率为市盈率的倒数。</p>
    </>)}

    <div className="grid gap-4 lg:grid-cols-2">
      {block('board_flow', `行业资金流${flow ? ` · ${flow.source}` : ''}`, flow?.date, flow && <Table headings={['行业', '涨跌幅', '净流入', '代表证券']} entries={flow.rows.map(item => [item.name, <Movement value={item.pct} />, <Movement value={item.net} format={signedAmount} />, item.leader])} />)}
      {block('turnover', '成交额榜', turnover?.date, turnover && <Table headings={['证券', '行业', '收盘', '涨跌幅', '成交额']} entries={turnover.rows.map(item => [`${item.name} ${item.code}`, item.industry, numeral(item.price), <Movement value={item.pct} />, amount(item.amount)])} />)}
      {block('dragon', '龙虎榜 · 净买入与净卖出', dragon?.date, dragon && <Table headings={['证券', '涨跌幅', '净买额', '上榜原因']} entries={[...dragon.buy, ...dragon.sell].map(item => [`${item.name} ${item.code}`, <Movement value={item.pct} />, <Movement value={item.net} format={signedAmount} />, item.reason])} />)}
    </div>
  </div>;
}
