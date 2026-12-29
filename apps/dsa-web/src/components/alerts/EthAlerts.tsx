import { useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, Radio } from 'lucide-react';
import { confirmation, ethAlerts, stamp, type Monitor, type Plan, type Settings } from '../../api/ethAlerts';

const box = 'rounded-xl border border-border bg-card p-4';
const field = 'mt-1 block w-full min-w-0 rounded-lg border border-border bg-background px-2 py-2 text-sm text-foreground';
const muted = 'text-xs text-secondary-text';
const numeric = {
  size: '仓位 %', stop: '止损 %', days: '最长持有天数', fee: '单边成本 %',
  target: '固定止盈 %', activate: '移动止盈启动 %', trail: '回撤退出 %',
} as const;

function PlanEditor({ id, plan, rules, update }: {
  id: string; plan: Plan; rules: string[]; update: (p: Partial<Plan>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return <div className="border-t border-border py-2">
    <div className="flex items-center gap-3">
      <input type="checkbox" aria-label={'启用模拟策略 ' + id} checked={plan.enabled} onChange={e => update({enabled: e.target.checked})} />
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="grid min-w-0 flex-1 grid-cols-[2rem_1fr_auto] items-center gap-2 py-1 text-left md:grid-cols-[2rem_1fr_1.4fr_1fr_auto]">
        <b className="rounded-md bg-primary/10 py-1 text-center text-primary">{id}</b>
        <strong>{plan.rule}</strong>
        <span className="hidden md:block">{confirmation[plan.confirm as keyof typeof confirmation]} {plan.confirm !== 'direct' && plan.hours + 'h'}</span>
        <span className="hidden text-secondary-text md:block">{plan.days} 天 · 止损 {plan.stop}%</span>
        <ChevronDown size={16} className={expanded ? 'rotate-180' : ''}/>
      </button>
    </div>
    {expanded && <div className="grid grid-cols-2 gap-3 py-3 sm:grid-cols-3 xl:grid-cols-5">
      <label className={muted}>日线战法<select className={field} value={plan.rule} onChange={e => update({rule: e.target.value})}>
        {rules.map(r => <option key={r}>{r}</option>)}
      </select></label>
      <label className={muted}>入场确认<select className={field} value={plan.confirm} onChange={e => update({confirm: e.target.value})}>
        {Object.entries(confirmation).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></label>
      {plan.confirm !== 'direct' && <label className={muted}>等待小时<select className={field} value={plan.hours} onChange={e => update({hours:Number(e.target.value)})}>
        {[12,24,48,72].map(n => <option key={n}>{n}</option>)}
      </select></label>}
      {(Object.keys(numeric) as (keyof typeof numeric)[]).map(k => <label className={muted} key={k}>{numeric[k]}
        <input className={field} type="number" required min={['size','stop'].includes(k) ? 0.01 : k==='days' ? 1 : 0}
          step={k==='days' ? 1 : 0.01} max={k==='days' ? 90 : k==='fee' ? 5 : k==='size' ? 100 : ['stop','trail'].includes(k) ? 99.99 : 1000}
          value={plan[k]} onChange={e => update({[k]: Number(e.target.value)})}/>
      </label>)}
    </div>}
  </div>;
}

export default function EthAlerts() {
  const [info, setInfo] = useState<Monitor>();
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => ethAlerts.read(controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setInfo(data);
        setSettings(old => old ?? data.settings);
        setFailed(false);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    void load();
    const timer = window.setInterval(load, 30000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  if (!settings || !info) return <p role="status">{failed ? '监测配置加载失败，请刷新页面重试。' : '读取 ETH 监测配置…'}</p>;
  const change = (patch: Partial<Settings>) => { setSettings({...settings, ...patch}); setMessage(''); };
  const submit = async (preview: boolean) => {
    if (Object.values(settings.plans).some(p => Boolean(p.trail) !== Boolean(p.activate))) {
      setMessage('移动止盈的启动与回撤需要同时设置。'); return;
    }
    setBusy(true);
    try {
      if (preview) setMessage('仅预览 · 不发送、不建仓\n' + await ethAlerts.preview(settings));
      else {
        const updated = await ethAlerts.save(settings);
        setInfo(updated); setSettings(updated.settings); setMessage('设置已保存');
      }
    } catch {
      setMessage(preview ? '行情暂不可用，请稍后测试。' : '保存失败，请检查参数或连接。');
    } finally { setBusy(false); }
  };
  const s = info.state;
  const enabled = info.settings.enabled;
  const problem = failed || s.error || !info.active || !info.feishu;
  const open = Object.keys(s.open ?? {}).length;
  return <form className="space-y-3 text-sm" onSubmit={e => {e.preventDefault(); void submit(false);}}>
    <div className={box}>
      <div className="flex flex-wrap items-center gap-3">
        <Radio className="text-primary" size={18}/><strong className="text-base">ETH/USDT</strong>
        <span className="tabular-nums">{s.price?.toFixed(2)}</span>
        <span className={problem ? 'text-amber-500' : enabled ? 'text-emerald-500' : muted}>
          {failed ? '状态更新失败' : !info.active ? '后台调度未启动' : !info.feishu ? '飞书未配置' :
          !enabled ? '已关闭' : s.error || (s.checked ? '监测中' : '等待首次检查')}
        </span>
        <span className={muted}>上次检查 {stamp(s.checked)} · 模拟持仓 {open}</span>
        <a className="ml-auto flex items-center gap-1 text-primary" href="/eth">查看行情 <ExternalLink size={13}/></a>
      </div>
      <div className="my-4 flex flex-wrap items-center gap-4">
        {([['enabled','启用监测'],['brief','每日简报'],['signals','战法提醒'],['trades','模拟开平仓提醒']] as const).map(([k,label]) =>
          <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={settings[k]} disabled={k==='enabled' && open>0}
            onChange={e => change({[k]:e.target.checked})}/>{label}</label>)}
        <label className="flex items-center gap-2">北京时间 <input aria-label="简报时间" type="time" className="rounded border border-border bg-background p-1"
          required value={settings.time} onChange={e => change({time:e.target.value})}/></label>
      </div>
      <p className={muted}>币安现货 · 每 5 分钟检查 · 飞书应用机器人
        {s.delivery && ' · 上次发送 ' + stamp(s.delivery.at) + (s.delivery.success ? ' 成功' : s.delivery.retry ? ' 失败，等待重试' : ' 失败')}</p>
    </div>
    <section className={box}><h2 className="font-semibold">收盘信号</h2>
      <div className="my-3 flex flex-wrap gap-2">{info.rules.map(rule => {
        const on = settings.watch.includes(rule);
        return <button type="button" key={rule} aria-pressed={on}
          className="rounded-lg border border-border px-3 py-1.5 text-xs aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => change({watch:on ? settings.watch.filter(v => v!==rule) : [...settings.watch,rule]})}>{rule}</button>;
      })}</div>
      <p className={muted}>仅影响信号提醒和简报。周线每周一确认，4H 每四小时确认，其余按日线计算。</p>
    </section>
    <section className={box}>
      <h2 className="mb-2 font-semibold">模拟策略</h2>
      <p className={'mb-3 '+muted}>各策略独立模拟，不提交订单。展开修改参数，止盈填 0 表示关闭。停用策略只停止新开仓，已有持仓按原参数退出。</p>
      {Object.entries(settings.plans).map(([id, plan]) => <PlanEditor key={id} id={id} plan={plan} rules={info.rules.slice(0,7)}
        update={patch => change({plans:{...settings.plans,[id]:{...plan,...patch}}})}/>)}
      {open>0 && <p className={muted}>全部持仓结束后可关闭监测。调整策略参数将取消该策略等待中的确认。</p>}
    </section>
    <div className="flex flex-wrap items-center gap-3">
      <button disabled={busy} type="button" className="rounded-lg border border-border px-4 py-2" onClick={() => void submit(true)}>测试规则</button>
      <button disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-white">保存配置</button>
      <span className={muted}>开启后发送至现有飞书会话</span>
    </div>
    {message && <pre role="status" className={box+' whitespace-pre-wrap text-xs leading-6'}>{message}</pre>}
  </form>;
}
