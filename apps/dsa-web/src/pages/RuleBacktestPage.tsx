import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api';
import { getParsedApiError } from '../api/error';

type Result = {
  code: string; rule: string; start: string; end: string; first_available: string | null; last_available: string | null;
  evaluated: number; insufficient: number; incomplete_signals: number; overlap_signals: number;
  trade_count: number; return_pct: number | null; win_rate: number | null; closed_drawdown_pct: number | null;
  trades: { signal_date: string; entry_date: string; entry_price: number; exit_date: string; exit_price: number; return_pct: number }[];
};
const endpoint = '/api/v1/backtest/rules';
const input = 'rounded-md border border-border bg-card px-2 py-1.5';
const percent = (value: number | null) => value == null ? '—' : `${value.toFixed(2)}%`;
const price = (value: number) => value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 3 });

export default function RuleBacktestPage() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('code') || '');
  const [rule, setRule] = useState('b1');
  const [rules, setRules] = useState<Record<string, string>>({});
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [latestSession, setLatestSession] = useState('');
  const [hold, setHold] = useState(5);
  const [fees, setFees] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result>();

  useEffect(() => {
    const controller = new AbortController();
    api.get<{ rules: Record<string, string>; latest_session: string }>(endpoint, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setRules(data.rules);
        setLatestSession(data.latest_session);
        setEnd(data.latest_session);
        const first = new Date(data.latest_session);
        first.setUTCFullYear(first.getUTCFullYear() - 1);
        setStart(first.toISOString().slice(0, 10));
      }).catch(() => { if (!controller.signal.aborted) setError('回测配置读取失败。'); });
    return () => controller.abort();
  }, []);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setResult(undefined);
    setBusy(true);
    try {
      const { data } = await api.post<Result>(
        `${endpoint}/run`, { code: code.trim(), rule, start, end, hold_days: hold, fee_bps: fees },
        { timeout: 120000 },
      );
      setResult(data);
    } catch (error) {
      setError(getParsedApiError(error).message || '战法回测失败。');
    } finally {
      setBusy(false);
    }
  }

  return <main className="space-y-3 px-2 pb-6 text-sm">
    <form onSubmit={run} className="space-y-2 rounded-xl border border-border bg-card p-3">
      <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">股票代码<input className={input} value={code} onChange={e => setCode(e.target.value)} placeholder="如 000513" maxLength={24} required /></label>
        <label className="grid gap-1">战法<select className={input} value={rule} onChange={e => setRule(e.target.value)}>{Object.entries(rules).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <label className="grid gap-1">开始日期<input className={input} type="date" value={start} max={end || latestSession} onChange={e => setStart(e.target.value)} required /></label>
        <label className="grid gap-1">结束日期<input className={input} type="date" value={end} min={start} max={latestSession} onChange={e => setEnd(e.target.value)} required /></label>
        <label className="grid gap-1">持有日 K 根数<input className={`${input} w-28`} type="number" min={1} max={60} step={1} value={hold} onChange={e => setHold(Number(e.target.value))} required /></label>
        <label className="grid gap-1">单边费率（基点）<input className={`${input} w-32`} type="number" min={0} max={100} step={0.1} value={fees} onChange={e => setFees(Number(e.target.value))} required /></label>
        <button className="btn-primary" disabled={busy || !rules[rule]}>{busy ? '回测中…' : '运行战法回测'}</button>
      </fieldset>
      <p className="text-xs text-secondary-text">信号收盘后确认，下一根日 K 开盘入场。入场算第 1 根，第 N 根收盘退出。持仓期间跳过重叠入场信号。1 基点 = 0.01%。</p>
    </form>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {result && <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="space-y-2 border-b border-border p-3">
        <h2 className="font-semibold">{result.code} · {rules[result.rule]} · {result.start} 至 {result.end}</h2>
        <dl className="grid grid-cols-2 gap-2 tabular-nums sm:grid-cols-4">
          <div><dt className="text-secondary-text">完成交易</dt><dd>{result.trade_count} 笔</dd></div>
          <div><dt className="text-secondary-text">复合收益</dt><dd>{percent(result.return_pct)}</dd></div>
          <div><dt className="text-secondary-text">胜率</dt><dd>{percent(result.win_rate)}</dd></div>
          <div><dt className="text-secondary-text">平仓净值最大回撤</dt><dd>{percent(result.closed_drawdown_pct)}</dd></div>
        </dl>
        <p className="text-xs text-secondary-text">本地日线 {result.first_available ?? '—'} 至 {result.last_available ?? '—'} · 已判定 {result.evaluated} 根 · 指标数据不足 {result.insufficient} 根 · 期末无法完成 {result.incomplete_signals} 次 · 重叠跳过 {result.overlap_signals} 次</p>
        <p className="text-xs text-secondary-text">模拟按历史 K 线价格成交，未模拟涨跌停无法成交、滑点或最低佣金。</p>
      </header>
      {result.trades.length ? <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-left tabular-nums">
          <thead className="text-secondary-text"><tr>{['信号日期', '买入日期', '开盘买入价', '卖出日期', '收盘卖出价', '净收益', '操作'].map(label => <th key={label} className="px-3 py-2 font-medium">{label}</th>)}</tr></thead>
          <tbody>{result.trades.map(trade => <tr key={trade.signal_date} className="border-t border-border">
            <td className="px-3 py-2">{trade.signal_date}</td><td className="px-3 py-2">{trade.entry_date}</td>
            <td className="px-3 py-2">{price(trade.entry_price)}</td><td className="px-3 py-2">{trade.exit_date}</td>
            <td className="px-3 py-2">{price(trade.exit_price)}</td><td className="px-3 py-2">{percent(trade.return_pct)}</td>
            <td className="px-3 py-2"><Link className="text-cyan underline" to={`/diagnose?${new URLSearchParams({ code: result.code, as_of: trade.signal_date })}`}>查看信号</Link></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="p-3 text-secondary-text">{result.last_available ? '该区间没有完成的模拟交易。' : '没有可用的本地日线，请先补充该股票的历史行情。'}</p>}
    </section>}
  </main>;
}
