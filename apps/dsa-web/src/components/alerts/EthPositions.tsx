import { type Monitor, stamp } from '../../api/ethAlerts';

export function EthPositions({info, price, selected, select}: {
  info: Monitor; price?: number; selected: string; select: (label: string) => void;
}) {
  const {settings,state,stats,trades} = info;
  return <div className="space-y-2 p-3 text-xs tabular-nums">
    <p className="text-secondary-text">独立模拟 · 北京时间 · 最近检查 {stamp(state.checked)}</p>
    {(!settings.enabled || !info.active || state.error) && <p className="text-amber-500">{state.error || '监测未运行'}</p>}
    {Object.entries(settings.plans).map(([id,plan]) => {
      const t = state.open?.[id];
      const until = state.pending?.[id];
      const s = stats[id];
      const fee = (t?.plan.fee ?? 0) / 100;
      const pnl = t && price ? (price / t.entry * (1-fee) / (1+fee) - 1)*100 : null;
      return <button key={id} aria-pressed={id === selected} onClick={() => select(id)}
        className="block w-full space-y-2 rounded-lg border border-border p-3 text-left aria-pressed:border-primary aria-pressed:bg-primary/5">
        <span className="flex justify-between gap-1"><b>{id} · {t?.plan.rule ?? plan.rule}</b>
          <span className="text-primary">{t ? '模拟持仓' : until ? '等待确认' : settings.enabled && plan.enabled ? '空仓' : '已停用'}</span>
        </span>
        {until && <span className="block">确认截止 {stamp(until)}</span>}
        {t && <span className="block leading-6">开仓 {stamp(t.entered)} · {t.entry.toFixed(2)}<br/>
          止损 {t.stop.toFixed(2)} · 浮盈 {pnl == null ? '—' : pnl.toFixed(2)+'%'}<br/>到期 {stamp(t.due)} · 仓位 {t.plan.size}%</span>}
        <span className="block text-secondary-text">已平仓 {s.count} · 胜率 {s.win == null ? '—' : s.win.toFixed(1)+'%'}</span>
        <span className="block text-secondary-text">收益 {s.profit.toFixed(2)}% · 回撤 {s.drawdown.toFixed(2)}%</span>
      </button>;
    })}
    <p className="text-secondary-text">收益和最大回撤按已平仓权益计算。选择策略查看日 K 标记。</p>
    <h3 className="pt-2 font-semibold">{selected} · 历史交易</h3>
    {!stats[selected].count && <p className="text-secondary-text">暂无已平仓交易</p>}
    {trades.filter(t=>t.name===selected).map(t=><p key={t.entered} className="border-t border-border py-2 leading-5">
      {stamp(t.entered)} → {stamp(t.closed)}<br/>{t.entry.toFixed(2)} → {t.exit?.toFixed(2)} · {t.reason} {t.profit?.toFixed(2)}%
    </p>)}
  </div>;
}
