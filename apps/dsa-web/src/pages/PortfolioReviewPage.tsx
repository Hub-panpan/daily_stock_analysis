import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import IndexChart from '../components/index-board/IndexChart';
import type { ChartSignal } from '../components/index-board/IndexChart';
import type { IndexBar, Period, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import { useStockIndex } from '../hooks/useStockIndex';
import { normalizeStockCode } from '../utils/stockCode';

type Cycle = {
  id: number; account_id: number; account_name: string; code: string; currency: string;
  opened: string; closed: string | null; days: number; buy_count: number; sell_count: number;
  buy_amount: number; sell_amount: number; realized: number; dividends: number; fees: number;
  quantity: number; cost: number;
};
type Trade = { id: number; date: string; side: 'buy' | 'sell'; quantity: number; price: number; amount: number; fee: number; tax: number; note: string | null };
const discipline = { pending: '待评', followed: '遵守', violated: '违反', na: '不适用' };
type ChecklistItem = { rule: string; status: keyof typeof discipline };
type Review = { plan: string; stop: string; strategy: string; note: string; checklist: ChecklistItem[] };
type ReviewTemplate = {
  id: number; kind: 'plan' | 'strategy'; account_id: number | null; code: string | null;
  title: string; plan: string; stop: string; rules: string[]; created_at: string;
};
type Account = { id: number; name: string };
type Detail = Cycle & {
  period: Period; trades: Trade[]; review: Partial<Review>; bars: IndexBar[]; indicators: SeriesIndicator[];
  quote_date: string | null; unrealized: number | null; entry_matches?: string[];
};
const endpoint = '/api/v1/portfolio/reviews';
const tabs = ['流水', '笔记', '计划', '策略', 'AI评', '统计'] as const;
const emptyReview: Review = { plan: '', stop: '', strategy: '', note: '', checklist: [] };
const periods: [Period, string][] = [['daily', '日K'], ['weekly', '周K'], ['monthly', '月K']];
const indicators: SubIndicator[] = ['volume', 'kdj', 'brick'];
const input = 'w-full rounded-md border border-border bg-card px-2 py-1.5';
const number = (value: number | null) => value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export default function PortfolioReviewPage() {
  const [cycles, setCycles] = useState<Cycle[]>();
  const [account, setAccount] = useState('');
  const [scope, setScope] = useState('all');
  const [selected, setSelected] = useState<number>();
  const [period, setPeriod] = useState<Period>('daily');
  const detailId = useRef<number>(undefined);
  const [detail, setDetail] = useState<Detail>();
  const [draft, setDraft] = useState<Review>(emptyReview);
  const [tab, setTab] = useState<typeof tabs[number]>('流水');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [templates, setTemplates] = useState<ReviewTemplate[]>([]);
  const [availableAccounts, setAvailableAccounts] = useState<Account[]>([]);
  const [newTemplate, setNewTemplate] = useState<'plan' | 'strategy' | null>(null);
  const { index } = useStockIndex();
  const names = useMemo(() => new Map(index.map(item => [normalizeStockCode(item.canonicalCode), item.nameZh])), [index]);
  const accounts = new Map(availableAccounts.map(item => [item.id, item.name]));
  const accountCycles = cycles?.filter(cycle => !account || String(cycle.account_id) === account) ?? [];
  const visible = accountCycles.filter(cycle => scope === 'all' || (scope === 'open' ? !cycle.closed : Boolean(cycle.closed)));
  const active = visible.find(row => row.id === selected) ?? visible[0];
  const id = active?.id;
  const current = detail?.id === id ? detail : undefined;
  const chartReady = current?.period === period;
  const currentIndex = visible.findIndex(item => item.id === id);
  const followed = draft.checklist.filter(item => item.status === 'followed').length;
  const violated = draft.checklist.filter(item => item.status === 'violated').length;
  const completion = followed + violated;
  const dirty = current != null && JSON.stringify(draft) !== JSON.stringify({ ...emptyReview, ...current.review });

  useEffect(() => {
    const abort = new AbortController();
    api.get<{ items: Cycle[] }>(endpoint, { signal: abort.signal }).then(({data}) => {
      if (!abort.signal.aborted) setCycles(data.items);
    }).catch(() => { if (!abort.signal.aborted) setMessage('无法读取成交账本。'); });
    return () => abort.abort();
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      api.get<{ items: ReviewTemplate[] }>(`${endpoint}/templates`, { signal: abort.signal }),
      api.get<{ accounts: Account[] }>('/api/v1/portfolio/accounts', { signal: abort.signal }),
    ]).then(([library, data]) => {
      if (!abort.signal.aborted) {
        setTemplates(library.data.items);
        setAvailableAccounts(data.data.accounts);
      }
    }).catch(() => { if (!abort.signal.aborted) setMessage('账户或复盘模板读取失败。'); });
    return () => abort.abort();
  }, []);

  async function saveTemplate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await api.post(`${endpoint}/templates`, {
        kind: newTemplate, title: fields.get('title'), account_id: Number(fields.get('account_id')) || null,
        code: fields.get('code') ?? '', plan: fields.get('plan') ?? '', stop: fields.get('stop') ?? '',
        rules: String(fields.get('rules') ?? '').split('\n').map(rule => rule.trim()).filter(Boolean),
      });
      const { data } = await api.get<{ items: ReviewTemplate[] }>(`${endpoint}/templates`);
      setTemplates(data.items);
      setNewTemplate(null);
      setMessage('模板已保存。');
    } catch { setMessage('模板保存失败，请核对账户、名称和内容。'); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (id == null) return;
    const abort = new AbortController();
    api.get<Detail>(`${endpoint}/${id}`, { params: { period }, signal: abort.signal }).then(({data}) => {
      if (abort.signal.aborted) return;
      setDetail(data);
      if (detailId.current !== id) setDraft({ ...emptyReview, ...data.review });
      detailId.current = id;
    }).catch(() => { if (!abort.signal.aborted) setMessage('无法读取交易复盘。'); });
    return () => abort.abort();
  }, [id, period]);

  const signals = useMemo(() => {
    if (!current) return [];
    const grouped = new Map<string, ChartSignal>();
    for (const trade of current.trades) {
      const bar = current.bars.find(item => item.date <= trade.date && (item.period_end ?? item.date) >= trade.date);
      if (!bar) continue;
      const side = trade.side === 'buy' ? '买' : '卖';
      const key = `${bar.date}:${side}`;
      const description = `${side} ${trade.date} · ${trade.price} × ${trade.quantity} · 费税 ${number(trade.fee + trade.tax)}`;
      const previous = grouped.get(key);
      grouped.set(key, { date: bar.date, label: side, placement: trade.side === 'buy' ? 'below' : 'above',
        detail: previous ? `${previous.detail}；${description}` : description });
    }
    return [...grouped.values()];
  }, [current]);

  async function save() {
    if (!current) return;
    setBusy(true);
    setMessage('');
    try {
      const { data } = await api.put<Review>(`${endpoint}/${current.id}`, draft);
      setDetail(value => value?.id === current.id ? { ...value, review: data } : value);
      setMessage('复盘已保存。');
    } catch { setMessage('保存失败，请确认成交流水仍存在。'); }
    finally { setBusy(false); }
  }

  async function requestCommentary() {
    if (!current) return;
    setBusy(true);
    setMessage('');
    try {
      const { data } = await api.post<{ text: string }>(`${endpoint}/${current.id}/commentary`);
      setAi(data.text);
    } catch { setMessage('点评生成失败，请检查 AI 配置后重试。'); }
    finally { setBusy(false); }
  }

  function exportReview(format: 'md' | 'pdf') {
    if (!current) return;
    const file = [
      `# 交易复盘 ${current.code}`, `${current.opened} — ${current.closed ?? '持仓中'}`,
      `已实现盈亏 ${number(current.realized)} ${current.currency}`,
      '## 计划', draft.plan, `止损：${draft.stop}`, '## 策略', draft.strategy,
      ...draft.checklist.map(item => `- ${item.rule}：${discipline[item.status]}`),
      '## 笔记', draft.note, '## 流水',
      ...current.trades.map(trade => `- ${trade.date} ${trade.side === 'buy' ? '买' : '卖'} ${trade.quantity} × ${trade.price}，费税 ${number(trade.fee + trade.tax)}`),
      ...(ai ? ['## AI 点评', ai] : []),
    ].join('\n\n');
    if (format === 'pdf') {
      const printFrame = document.createElement('iframe');
      printFrame.title = '复盘打印预览';
      printFrame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
      document.body.append(printFrame);
      const win = printFrame.contentWindow;
      if (!win) { printFrame.remove(); return; }
      const content = win.document.createElement('pre');
      content.style.cssText = 'white-space:pre-wrap;font:12pt system-ui;overflow-wrap:anywhere';
      content.textContent = file;
      win.document.body.append(content);
      win.addEventListener('afterprint', () => printFrame.remove(), { once: true });
      win.print();
      return;
    }
    const url = URL.createObjectURL(new Blob([file], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `交易复盘-${current.code}-${current.opened}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const stats = [...new Set(accountCycles.map(cycle => cycle.currency))].map(currency => {
    const closed = accountCycles.filter(cycle => cycle.closed && cycle.currency === currency);
    const wins = closed.filter(cycle => cycle.realized + cycle.dividends > 0);
    const losses = closed.filter(cycle => cycle.realized + cycle.dividends < 0);
    const profit = wins.reduce((sum, cycle) => sum + cycle.realized + cycle.dividends, 0);
    const loss = losses.reduce((sum, cycle) => sum - cycle.realized - cycle.dividends, 0);
    return { currency, count: closed.length, winRate: closed.length ? wins.length / closed.length * 100 : null,
      ratio: wins.length && losses.length ? (profit / wins.length) / (loss / losses.length) : null, pnl: profit - loss };
  });
  return <main className="space-y-3 px-2 pb-6 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-2">
        <select aria-label="复盘账户" className={input + ' max-w-44'} disabled={dirty || busy} value={account} onChange={event => setAccount(event.target.value)}>
          <option value="">全部账户</option>{[...accounts].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <select aria-label="交易状态" className={input + ' max-w-36'} disabled={dirty || busy} value={scope} onChange={event => setScope(event.target.value)}>
          <option value="all">全部交易</option><option value="open">持仓中</option><option value="closed">已清仓</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={busy} onClick={() => setNewTemplate('plan')}>＋计划</button>
        <button className="btn-secondary" disabled={busy} onClick={() => setNewTemplate('strategy')}>保存策略模板</button>
        <Link className="btn-secondary" to="/portfolio#portfolio-trade-entry">新增成交</Link>
        <Link className="btn-secondary" to="/portfolio#portfolio-csv-import">导入流水</Link>
      </div>
    </div>
    {newTemplate && <form onSubmit={saveTemplate} className="grid gap-2 rounded-xl border border-border bg-card p-3 sm:grid-cols-2">
      <h2 className="font-semibold sm:col-span-2">{newTemplate === 'plan' ? '新建事前计划' : '新建策略模板'}</h2>
      <label>名称<input name="title" className={input} required maxLength={160} /></label>
      {newTemplate === 'plan' ? <>
        <label>计划账户<select name="account_id" className={input} required defaultValue={account || String(active?.account_id ?? '')}>
          <option value="">选择账户</option>{[...accounts].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select></label>
        <label>股票代码<input name="code" className={input} required maxLength={16} defaultValue={active?.code} /></label>
        <label>止损计划<input name="stop" className={input} maxLength={300} /></label>
        <label className="sm:col-span-2">计划内容<textarea name="plan" className={input} rows={4} required maxLength={4000} /></label>
      </> : <label className="sm:col-span-2">策略纪律（每行一条）<textarea name="rules" className={input} rows={5} required maxLength={6030} /></label>}
      <div className="flex gap-2"><button className="btn-primary" disabled={busy}>保存模板</button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setNewTemplate(null)}>取消</button></div>
    </form>}
    {message && <p role="status" className="text-secondary-text">{message}</p>}
    {cycles && !visible.length && <p className="rounded-xl border border-border bg-card p-5 text-secondary-text">
      {cycles.length ? '没有符合当前条件的交易。' : '还没有成交记录。录入或导入到账户后，交易轮次将在这里显示。'}
    </p>}
    {active && <div className="grid min-w-0 gap-2 xl:grid-cols-[184px_minmax(0,1fr)_minmax(310px,30%)]">
      <aside className="space-y-1 rounded-xl border border-border bg-card p-2">
        <h2 className="px-2 py-1 font-semibold">交易轮次 · {visible.length}</h2>
        {visible.map(row => <button key={row.id} disabled={dirty || busy} aria-pressed={id === row.id}
          className={`block w-full rounded-md px-2 py-2 text-left ${id === row.id ? 'bg-hover' : ''}`}
          onClick={() => {setSelected(row.id);setAi('');setMessage('');}}>
          <strong>{names.get(normalizeStockCode(row.code)) ?? row.code}</strong> <span className="text-xs text-secondary-text">{row.code}</span>
          <span className="block text-xs text-secondary-text">{row.account_name} · {row.opened} · {row.closed ? '已清仓' : '持仓中'}</span>
        </button>)}
      </aside>
      <section className={`min-w-0 rounded-xl border border-border bg-card ${fullscreen ? 'fixed inset-0 z-50 overflow-auto' : ''}`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <strong className="mr-auto">{names.get(normalizeStockCode(active.code)) ?? active.code} <span className="text-secondary-text">{active.code}</span></strong>
          <button disabled={dirty || busy || currentIndex <= 0} onClick={() => {setSelected(visible[currentIndex - 1].id);setAi('');}}>上一轮</button>
          <span>{currentIndex + 1}/{visible.length}</span>
          <button disabled={dirty || busy || currentIndex + 1 >= visible.length} onClick={() => {setSelected(visible[currentIndex + 1].id);setAi('');}}>下一轮</button>
          {periods.map(([value, label]) => <button key={value} aria-pressed={value === period} disabled={busy}
            className={`rounded px-2 py-1 ${value === period ? 'bg-hover' : ''}`} onClick={() => setPeriod(value)}>{label}</button>)}
          <button onClick={() => setFullscreen(value => !value)}>{fullscreen ? '退出全屏' : '全屏'}</button>
        </div>
        <p className="px-3 py-2 text-xs text-secondary-text">建仓 {active.opened} · {active.days} 天 · 买／卖 {active.buy_count}／{active.sell_count} 笔 · {active.closed ? `清仓 ${active.closed}` : '持仓中'}</p>
        {chartReady && current?.bars.length ? <IndexChart bars={current.bars} indicators={current.indicators} signals={signals} ma={false}
          subs={indicators} unit={current.currency} trend regimes={false} brickVersion="original" />
          : <p className="p-6 text-secondary-text">{chartReady ? '本地没有覆盖该轮交易的日线。成交仍可在右侧查看。' : '正在读取复盘…'}</p>}
        <p className="px-3 py-2 text-xs text-secondary-text">买卖标记按成交日期定位，十字线显示原始成交价和数量。 · <a href="https://www.tradingview.com/">TradingView Lightweight Charts™</a></p>
      </section>
      <aside className="min-w-0 rounded-xl border border-border bg-card p-3">
        <div role="group" aria-label="复盘模块" className="mb-3 flex flex-wrap gap-1">
          {tabs.map(item => <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}
            className={`rounded-md px-2 py-1 ${tab === item ? 'bg-hover font-semibold' : 'text-secondary-text'}`}>{item}</button>)}
        </div>
        {tab === '统计' ? <ul className="space-y-3">{stats.map(item => <li key={item.currency} className="rounded-md border border-border p-2">
          {item.currency} · 已清仓 {item.count} 轮<br />胜率 {item.winRate == null ? '—' : `${number(item.winRate)}%`} · 盈亏比 {number(item.ratio)}<br />已清仓盈亏（含分红） {number(item.pnl)}
        </li>)}</ul> : current && <>
          {tab === '流水' && <>
            <div className="mb-2 space-y-1 text-xs tabular-nums">
              <p>累计买入 {number(current.buy_amount)} · 卖出净回收 {number(current.sell_amount)} {current.currency}</p>
              <p>已实现盈亏 {number(current.realized)} · 分红 {number(current.dividends)}</p>
              <p>剩余 {number(current.quantity)} · 剩余成本 {number(current.cost)} · 浮动盈亏 {number(current.unrealized)}</p>
              {!current.closed && current.quote_date && <p>估值行情 {current.quote_date}（本地收盘）</p>}
              {current.entry_matches?.length ? <p>入场日收盘命中 {current.entry_matches.join('、')}</p> : null}
            </div>
            <div className="max-h-[62vh] overflow-auto"><table className="w-full text-xs tabular-nums"><thead><tr>
              {['方向','日期','价格','数量','费税'].map(col => <th key={col} className="p-1 text-left">{col}</th>)}
            </tr></thead><tbody>{current.trades.map(trade => <tr key={trade.id} className="border-t border-border">
              <td className={trade.side === 'buy' ? 'text-red-500' : 'text-emerald-500'}>{trade.side === 'buy' ? '买' : '卖'}</td>
              <td className="whitespace-nowrap p-1">{trade.date}</td><td>{trade.price}</td><td>{trade.quantity}</td><td>{number(trade.fee + trade.tax)}</td>
            </tr>)}</tbody></table></div>
            <Link className="mt-2 inline-block text-cyan underline" to="/portfolio#portfolio-events">在账本中修正流水</Link>
          </>}
          {tab === '笔记' && <label className="grid gap-1">复盘笔记<textarea className={input} rows={9} maxLength={8000}
            placeholder="入场依据、离场逻辑、情绪与纪律、事后总结" value={draft.note}
            onChange={event => setDraft(previous => ({ ...previous, note: event.target.value }))} /></label>}
          {tab === '计划' && <div className="space-y-3">
            <label className="grid gap-1">引用该股计划
              <select className={input} value="" onChange={event => {
                const item = templates.find(row => String(row.id) === event.target.value);
                if (item) setDraft(previous => ({ ...previous, plan: `[${item.title} · ${item.created_at.slice(0, 10)}]\n${item.plan}`, stop: item.stop }));
              }}>
                <option value="">选择已保存计划</option>{templates.filter(item =>
                  item.kind === 'plan' && item.account_id === current.account_id && normalizeStockCode(item.code ?? '') === normalizeStockCode(current.code),
                ).map(item => <option key={item.id} value={item.id}>{item.title} · {item.created_at.slice(0, 10)}</option>)}
              </select>
            </label>
            <label className="grid gap-1">交易计划<textarea aria-label="交易计划" className={input} rows={7} maxLength={4000}
              placeholder="入场条件、目标价、仓位和离场计划" value={draft.plan}
              onChange={event => setDraft(previous => ({ ...previous, plan: event.target.value }))} /></label>
            <label className="grid gap-1">止损计划<input className={input} maxLength={300} value={draft.stop}
              onChange={event => setDraft(previous => ({ ...previous, stop: event.target.value }))} /></label>
          </div>}
          {tab === '策略' && <div className="space-y-2">
            <label className="grid gap-1">引用策略模板
              <select className={input} value="" onChange={event => {
                const item = templates.find(row => String(row.id) === event.target.value);
                if (item) setDraft(previous => ({ ...previous, strategy: item.title, checklist: item.rules.map(rule => ({rule, status: 'pending'})) }));
              }}>
                <option value="">选择已保存策略</option>{templates.filter(item => item.kind === 'strategy').map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            <label>交易策略<input className={input} maxLength={160} value={draft.strategy}
              onChange={event => setDraft(previous => ({ ...previous, strategy: event.target.value }))} /></label>
            <p>执行纪律 {followed} 遵守 · {violated} 违反 · 遵守率 {completion ? `${number(followed / completion * 100)}%` : '—'}</p>
            {draft.checklist.map((item, index) => <div key={index} className="flex gap-1">
              <input aria-label={`纪律条目 ${index + 1}`} className={input} maxLength={200} value={item.rule}
                onChange={event => setDraft(previous => ({...previous, checklist: previous.checklist.map((entry, i) => i === index ? {...entry, rule: event.target.value} : entry)}))} />
              <select aria-label={`执行结果 ${index + 1}`} className="rounded-md border border-border bg-card" value={item.status}
                onChange={event => setDraft(previous => ({...previous, checklist: previous.checklist.map((entry, i) => i === index ? {...entry, status: event.target.value as ChecklistItem['status']} : entry)}))}>
                {Object.entries(discipline).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <button aria-label={`移除纪律条目 ${index + 1}`} onClick={() => setDraft(previous => ({...previous, checklist: previous.checklist.filter((_, i) => i !== index)}))}>×</button>
            </div>)}
            <button className="btn-secondary" disabled={draft.checklist.length >= 30}
              onClick={() => setDraft(previous => ({...previous, checklist: [...previous.checklist, {rule: '', status: 'pending'}]}))}>添加纪律条目</button>
          </div>}
          {tab === 'AI评' && <div className="space-y-2">
            <p className="text-xs text-secondary-text">生成时将把已保存的复盘文字和交易笔数等摘要发给已配置的模型。</p>
            <button className="btn-secondary" disabled={busy || dirty} onClick={() => void requestCommentary()}>生成 AI 点评</button>
            {ai && <p className="whitespace-pre-wrap">{ai}</p>}
          </div>}
          <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
            <button className="btn-primary" disabled={!dirty || busy || !chartReady} onClick={() => void save()}>保存复盘</button>
            {dirty && <button className="btn-secondary" disabled={busy} onClick={() => setDraft({ ...emptyReview, ...current.review })}>放弃修改</button>}
            <button className="btn-secondary" onClick={() => exportReview('md')}>Markdown</button>
            <button className="btn-secondary" onClick={() => exportReview('pdf')}>打印／PDF</button>
          </div>
        </>}
      </aside>
    </div>}
  </main>;
}
