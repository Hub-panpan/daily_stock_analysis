import './ruleLab.css';
import { CandidateFilter, EntrySettings, type Strategy, LabRecords, Results, type Run, type RecordData } from './LabTools';
import { timing, type Options } from './exitRules';
import { StockAutocomplete } from '../components/StockAutocomplete';
import { ExitSettings, Num } from './ExitSettings';
import { baseline, example, exitSummary, reasonLabel, replace, type Plan, type Costs } from './exitRules';
import { memo, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api';
import { getParsedApiError } from '../api/error';

import IndexChart from '../components/index-board/IndexChart';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import ResearchMatrix, { type Batch } from './ResearchMatrix';

const initialStrategy: Strategy = {
  entry: 'next_open', entry_join: 'any',
  entry_groups: [{join:'any', conditions:[{kind:'rule',key:'b1',operator:'gt',value:0}]}],
};
function isLegacy(item: RecordData): item is Run { return 'symbols' in item.result; }

export type Result = {
  grouped?: boolean;
  open_position?: {entry_date:string;remaining_pct:number;marked_return_pct:number};
  indicators?:SeriesIndicator[]; bars: IndexBar[]; signal_dates: string[];
  blocked_entries: number; blocked_exits: number;
  missing_dates?: string[] | null;
  code: string; rule: string; start: string; end: string; first_available: string | null; last_available: string | null;
  evaluated: number; insufficient: number; incomplete_signals: number; overlap_signals: number;
  trade_count: number; return_pct: number | null; win_rate: number | null; closed_drawdown_pct: number | null;
  trades: { days:number; fills: { date:string; price:number; portion:number; reason:string }[]; signal_date: string; entry_date: string; entry_price: number; exit_date: string; exit_price: number; return_pct: number }[];
};
const endpoint = '/api/v1/backtest/rules';
const input = 'rounded-md border border-border bg-card px-2 py-1.5';
const percent = (value: number | null) => value == null ? '—' : `${value.toFixed(2)}%`;
const price = (value: number) => value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 3 });

const chip = input + ' aria-pressed:border-cyan aria-pressed:text-cyan aria-pressed:bg-cyan/10 hover:bg-hover disabled:opacity-50';
const splitCodes = (text: string) => text.trim().split(/[，,、\s]+/).filter(Boolean);

export default function RuleBacktestPage() {
  const [params,setParams] = useSearchParams();
  const records = params.get('view')==='records';
  function viewRecords(value:boolean) {
    const next = new URLSearchParams(params);
    if (value) next.set('view','records'); else next.delete('view');
    setParams(next,{replace:true});
  }
  const [legacy,setLegacy] = useState<Run>();
  const [options,setOptions] = useState<Options>();
  const [combined,setCombined] = useState(false);
  const [conditions,setConditions] = useState(initialStrategy);
  const [unlimited,setUnlimited] = useState(false);
  const strategy = {...conditions,unlimited,entry_groups:combined ? conditions.entry_groups : []};
  const [filterDate,setFilterDate] = useState('');
  const [previewBatch,setPreviewBatch] = useState(false);
  const [preview,setPreview] = useState<Result>();
  const [snapshot,setSnapshot] = useState(false);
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
  const [scope, setScope] = useState(code ? 'single' : 'watchlist');
  const [symbols,setSymbols] = useState<string[]>([]);
  const codes = [...new Set([...symbols,...splitCodes(code)])];
  function addCode(value:string) {
    if (scope === 'single') { setCode(value.trim()); return; }
    setSymbols([...new Set([...symbols,...splitCodes(value)])]);
    setCode('');
  }
  const [selected, setSelected] = useState(['b1']);
  const [periods, setPeriods] = useState([3, 5, 10, 20]);
  const [market, setMarket] = useState('any');
  const [batch, setBatch] = useState<Batch>();
  const [progress, setProgress] = useState('');
  const [taskId, setTaskId] = useState('');
  const [plans, setPlans] = useState<Plan[]>([baseline]);
  const [active, setActive] = useState(0);
  const plan = plans[active];
  const patch = (value: Partial<Plan>) => {
    const renamed = plan.name === baseline.name && !('name' in value) ? {name:'自定义卖出'} : {};
    setPlans(replace(plans,active,{...plan,...renamed,...value}));
  };
  const [costs,setCosts] = useState<Costs>({conservative:true,force_close:false,sell_bps:null,tax_bps:0,slip_bps:0});
  const [summary,setSummary] = useState('');
  const [show,setShow] = useState(false);
  const single = scope === 'single';
  const [result, setResult] = useState<Result>();

  useEffect(() => {
    const controller = new AbortController();
    api.get<Options>('/api/v1/backtest/historical/options', { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setOptions(data); setRules(data.rules);
        setLatestSession(data.latest_session);
        setEnd(data.latest_session);
        const first = new Date(data.latest_session);
        first.setUTCFullYear(first.getUTCFullYear() - 1);
        setStart(first.toISOString().slice(0, 10));
      }).catch(() => { if (!controller.signal.aborted) setError('回测配置读取失败。'); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!taskId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { data } = await api.get<{
          status: string; progress: number; message: string; result?: Batch; error?: string;
        }>(endpoint + '/tasks/' + taskId, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data.status === 'completed') {
          setBatch(data.result && { ...data.result, id: taskId }); setShow(true);
        }
        else if (['failed', 'cancelled'].includes(data.status)) setError(data.error || '任务中止');
        else {
          setProgress(data.progress + '% · ' + data.message);
          timer = setTimeout(poll, 1500);
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(getParsedApiError(err).message || '任务查询失败');
      }
      setTaskId('');
      setBusy(false);
      setProgress('');
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [taskId]);

  function openRecord(item:RecordData,reuse:boolean) {
    setRule('b1'); setSelected(['b1']); setError(''); setProgress(''); setSummary(''); setPreview(undefined);
    setPreviewBatch(false); setFilterDate(''); setActive(0); setCode(''); setSymbols([]);
    setBatch(undefined); setResult(undefined); setLegacy(undefined);
    const c=item.config;
    setStart(c.start); setEnd(c.end); setFees(c.fee_bps); setMarket(c.market);
    if (isLegacy(item)) {
      const old=item.config;
      setLegacy(item); setScope(old.codes.length===1?'single':'custom');
      if (old.codes.length===1) setCode(old.codes[0]); else setSymbols(old.codes);
      setCombined(true); setConditions({entry:old.entry, entry_join:old.entry_join,entry_groups:old.entry_groups});
      setPlans([{...baseline,...old,name:'历史卖出方案'}]);
      setUnlimited(old.max_hold==null); setHold(old.max_hold ?? 5); setPeriods([old.max_hold ?? 5]);
      setCosts({conservative:true,force_close:old.force_close,sell_bps:null,tax_bps:0,slip_bps:0});
      setSummary('复用时按实验室成交规则重新计算，原记录保持不变。');
    } else {
      const saved=item.config;
      setUnlimited(!!saved.strategy?.unlimited);
      setCombined(!!saved.strategy?.entry_groups.length);
      setConditions(saved.strategy?.entry_groups.length ? saved.strategy : {...initialStrategy,entry:saved.strategy?.entry ?? 'next_open'});
      setPlans(saved.plans ?? [saved.plan ?? baseline]); setCosts(saved.costs ?? {conservative:true,force_close:false,sell_bps:null,tax_bps:0,slip_bps:0});
      setSelected(saved.rules ?? [saved.rule ?? 'b1']); setRule(saved.rule ?? saved.rules?.[0] ?? 'b1');
      setHold(saved.hold_days ?? saved.periods?.[0] ?? 5); setPeriods(saved.periods ?? [saved.hold_days ?? 5]);
      if ('rows' in item.result) {
        setScope(saved.scope==='watchlist'?'custom':saved.scope ?? 'custom');
        setSymbols(saved.codes ?? []); setBatch({...item.result,id:'saved-'+item.id});
      } else {
        setScope('single'); setCode(item.result.code); setResult(item.result);
      }
    }
    viewRecords(false); setShow(!reuse); setSnapshot(true);
  }
  const currentRule=combined?'b1':single?rule:selected[0];
  const singleRequest = {code:code.trim(),plan,costs,market,rule:currentRule,start,end,hold_days:hold,fee_bps:fees,strategy};
  async function previewSignals() {
    setBusy(true); setError(''); setPreview(undefined);
    try {
      const {data}=await api.post<Result>(endpoint+'/run',singleRequest,{timeout:120000});
      setPreview(data);
    } catch(e) { setError(getParsedApiError(e).message); }
    finally { setBusy(false); }
  }

  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (show) { setShow(false); return; }
    const previewOnly = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview';

    if (scope==='custom' && filterDate && start<filterDate) {
      setError('回测开始日不能早于候选筛选日期，请清空后重新筛选。'); return;
    }
    if ((single && !code.trim()) || (scope === 'custom' && !codes.length)) {
      setError('请先添加标的'); return;
    }
    if (plans.some(p => p.stop_loss != null && (p.stop_loss <= 0 || p.stop_loss >= 100))) {
      setError('固定止损请填写 -99.9 到 -0.1 之间的百分比'); return;
    }
    if (plans.some(p => !p.name.trim() || p.take_profit.some((t,i) => t.gain <= (p.take_profit[i-1]?.gain ?? 0) || t.portion <= 0)
        || p.take_profit.reduce((sum,t) => sum+t.portion,0) > 100.000000001)) {
      setError('请检查方案名称、止盈档位和比例。涨幅须递增，合计最多 100%。'); return;
    }
    setError('');
    setPreviewBatch(previewOnly); setResult(undefined); setSnapshot(false); setLegacy(undefined); setSummary('');
    setBatch(undefined);
    if (!single || plans.length > 1) {
      setBusy(true);
      try {
        const { data } = await api.post<{ task_id: string }>(endpoint + '/tasks', {
          strategy, save_run:!previewOnly, scope: single ? 'custom' : scope, plans, costs, codes: single ? [code.trim()] : scope === 'custom' ? codes : [],
          start, end, market, rules: single || combined ? [currentRule] : selected, periods: unlimited ? [hold] : single ? [hold] : periods, fee_bps: fees,
        });
        setTaskId(data.task_id);
      } catch (err) {
        setBusy(false);
        setError(getParsedApiError(err).message || '批量任务提交失败');
      }
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.post<Result>(
        `${endpoint}/run`, { ...singleRequest,include_bars:true,save_run:true },
        { timeout: 120000 },
      );
      setSummary([plan.name, exitSummary(plan), unlimited?'不限持有期':'最长 '+hold+' 日', costs.conservative ? '保守成交' : '宽松模拟',
        costs.force_close ? '期末强平' : '仅已平仓', '买 '+fees+' / 卖 '+(costs.sell_bps ?? fees)+' / 税 '+costs.tax_bps+' / 滑点 '+costs.slip_bps+' 基点'].join(' · '));
      setResult(data); setShow(true);
    } catch (error) {
      setError(getParsedApiError(error).message || '战法回测失败。');
    } finally {
      setBusy(false);
    }
  }

  if (records) return <main className="space-y-3 px-2 pb-6 text-sm">
    <div className="flex items-center gap-3"><button className={chip} onClick={()=>viewRecords(false)}>← 返回实验室</button><h2>回测记录</h2></div>
    {options ? <LabRecords open={openRecord}/> : <p>{error || '正在加载配置…'}</p>}
  </main>;
  return <main className="space-y-3 px-2 pb-6 text-sm">
    <form onChange={()=>setPreview(undefined)} onClick={e=>{if ((e.target as HTMLElement).closest('button')) setPreview(undefined);}} onSubmit={run} className="rule-lab">
      <div className="lab-top">
        <button type="button" className={chip} aria-pressed={!show} onClick={() => setShow(false)}>回测配置</button>
        <button type="button" className={chip} disabled={!batch && !result && !legacy} aria-pressed={show} onClick={() => setShow(true)}>回测结果</button>
        <button type="button" className={chip + ' ml-auto'} disabled={busy} aria-pressed={plans.length > 1} onClick={() => {
          setShow(false);
          if (plans.length === 1) { setPlans([...plans, example]); setActive(1); }
        }}>多方案对比{plans.length > 1 && ' · ' + plans.length}</button>
        <button type="button" className={chip} disabled={busy} onClick={()=>viewRecords(true)}>回测记录</button>
        {!single && !show && <button type="submit" value="preview" className={chip} disabled={busy || !options || (!unlimited && !periods.length) || (!combined && !selected.length)}>信号预览</button>}
        <button className="btn-primary" disabled={!show && (busy || !rules[rule] || (!single && ((!combined && !selected.length) || (!unlimited && !periods.length))))}>
          {busy ? '回测中…' : show ? '调整参数' : '开始回测'}</button>
      </div>
      {snapshot && summary && <p className="mb-2 text-xs text-secondary-text">{summary}</p>}
      {snapshot && show && <button type="button" className={chip} onClick={()=>setShow(false)}>复用配置</button>}
      <fieldset disabled={busy || show} hidden={show} className="min-w-0 space-y-3">
        <div className="lab-grid">
          <div>
            <section>
              <h2>回测范围</h2>
              <div className="lab-scopes">{Object.entries({stock:'全市场',watchlist:'自选池',custom:'指定列表',single:'单只',etf:'ETF'}).map(([k,v]) =>
                <button type="button" key={k} aria-pressed={scope===k} onClick={() => setScope(k)}>{v}</button>)}</div>
              {scope === 'stock' || scope === 'etf' ? <p className="py-2 text-secondary-text">使用全部本地{scope === 'stock' ? ' A 股' : ' ETF'}日线</p> : <>
                <div className="lab-source">
                  <button type="button" aria-pressed={scope !== 'watchlist'} onClick={() => setScope(single ? 'single':'custom')}>指定标的</button>
                  <button type="button" aria-pressed={scope === 'watchlist'} onClick={() => setScope('watchlist')}>从自选导入</button>
                </div>
                {scope === 'watchlist' ? <p className="py-2 text-secondary-text">运行时使用自选观察池中的全部标的</p> :
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1"><StockAutocomplete value={code} onChange={setCode} ariaLabel="证券代码"
                      placeholder={single ? '输入代码或名称' : '输入代码、名称或粘贴多个代码'} disabled={busy} onSubmit={addCode} /></div>
                    {!single && <button type="button" className={input} disabled={!code.trim()} onClick={() => addCode(code)}>添加</button>}
                  </div>}
                {scope === 'custom' && <div className="lab-row">
                  <strong>已选标的 · {symbols.length}</strong>
                  {!!symbols.length && <button className="ml-auto" type="button" onClick={() => {setSymbols([]);setFilterDate('');}}>清空</button>}
                  <div className="flex max-h-28 w-full flex-wrap gap-1 overflow-auto">{symbols.map(c =>
                    <button type="button" key={c} className={input} onClick={() => setSymbols(symbols.filter(v => v!==c))}>{c} ×</button>)}</div>
                </div>}
                {scope==='custom' && start && <details className="mt-2">
                  <summary>按条件筛选 A 股</summary>
                  <p className="my-1 text-secondary-text">仅使用开始日及以前的数据，收盘成交请注意前视偏差。</p>
                  <CandidateFilter key={start} latest={start} selected={codes} add={(symbol,date)=>{
                    addCode(symbol);setFilterDate(prev=>prev>date?prev:date);
                  }}/>
                </details>}
              </>}
            </section>
            <section className="mt-3">
              <h2>回测区间</h2>
              <div className="lab-dates">
                <input className={input} aria-label="开始日期" type="date" value={start} max={end} required onChange={e => setStart(e.target.value)} />
                至<input className={input} aria-label="结束日期" type="date" value={end} max={latestSession} min={start} required onChange={e => setEnd(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-1">{[1,2,3,5].map(n => <button type="button" key={n} className={input} disabled={!end} onClick={() => {
                const first = new Date(end);
                first.setUTCFullYear(first.getUTCFullYear()-n);
                setStart(first.toISOString().slice(0,10));
              }}>近{n}年</button>)}</div>
            </section>
          </div>
          <section>
            <h2>买入规则</h2>
            <div className="lab-scopes mb-2">
              <button type="button" aria-pressed={!combined} onClick={()=>setCombined(false)}>内置战法</button>
              <button type="button" aria-pressed={combined} onClick={()=>setCombined(true)}>组合条件</button>
            </div>
            {combined && options ? <EntrySettings options={options} config={conditions} update={patch=>setConditions({...conditions,...patch})}/> : <>
            <div className="lab-row"><strong>内置战法 · {single ? 1 : selected.length}</strong>
              {!single && <button type="button" className="ml-auto text-cyan" onClick={() => setSelected(selected.length===Object.keys(rules).length ? [] : Object.keys(rules))}>
                {selected.length===Object.keys(rules).length ? '清空' : '全选'}</button>}
            </div>
            <div className="lab-rules">{Object.entries(rules).map(([key,name]) =>
              <label key={key}><input type={single ? 'radio' : 'checkbox'} checked={single ? key===rule : selected.includes(key)}
                onChange={e => single ? setRule(key) : setSelected(e.target.checked ? [...selected,key] : selected.filter(v => v !== key))} />{name}</label>)}</div>
            <div className="lab-row"><strong>买入时机</strong><select aria-label="买入时机" value={conditions.entry}
              onChange={e=>setConditions({...conditions,entry:e.target.value as keyof typeof timing})}>
              <option value="next_open">次日开盘</option><option value="close">信号日收盘</option></select></div>
            </>}
            <div className="lab-row border-t border-border"><strong>活跃市值</strong>
              <select className={input} aria-label="活跃市值" value={market} onChange={e => setMarket(e.target.value)}>
                <option value="any">全部环境</option><option value="bull">牛市</option><option value="bear">熊市</option></select>
            </div>
            <p className="text-xs text-secondary-text">{conditions.entry==='close'?'使用完整日线并按同日收盘价模拟，可能高估可成交性。':'收盘确认信号，持仓期间跳过重叠入场。'}</p>
            {single && <button type="button" className={chip+' mt-3'} disabled={!code.trim() || !start || !end} onClick={previewSignals}>信号预览 · 当前方案</button>}
            {preview && <div className="mt-2 max-h-44 overflow-auto rounded-lg bg-surface p-2">
              <p>{preview.code} · 信号 {preview.signal_dates.length} 次 · 平仓 {preview.trade_count} 笔 · 指标不足 {preview.insufficient} 日</p>
              <p>缺失交易日 {preview.missing_dates?.length ?? '未核对'} · 买入受阻 {preview.blocked_entries} 次</p>
              <details><summary>信号日期</summary>{preview.signal_dates.join('、')}</details>
              {preview.trades.map(t=><p key={t.signal_date}>{t.entry_date} 买 → {t.fills.map(f=>f.date).join('、')} 卖</p>)}
            </div>}
          </section>
          <section>
            <h2>卖出规则</h2>
          {plans.length > 1 && <div className="space-y-1 border-b border-border py-2">
          <div className="flex flex-wrap items-center gap-2">
            {plans.map((p,i) => <button key={i} type="button" className={chip} aria-pressed={i === active}
              onClick={() => setActive(i)}>{i+1} · {p.name}</button>)}
            <button type="button" className="text-cyan" disabled={plans.length >= 6} onClick={() => {
              setPlans([...plans,{ ...plan,name:'方案 ' + (plans.length+1) }]); setActive(plans.length);
            }}>＋ 复制方案</button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input className={input + ' w-40'} aria-label="方案名称" value={plan.name} maxLength={40} required onChange={e => patch({name:e.target.value})} />
            <button type="button" className="text-cyan" onClick={() => setPlans(replace(plans,active,baseline))}>恢复固定持有</button>
            {plans.length > 1 && <button type="button" className="text-danger" onClick={() => {setPlans(plans.filter((_,i) => i !== active)); setActive(0);}}>删除此方案</button>}
          </div>
          </div>}
          <ExitSettings config={plan} update={patch} />
          <header className="lab-row border-t border-border">
            持有上限 <label><input type="checkbox" checked={unlimited} onChange={e=>setUnlimited(e.target.checked)} /> 不限</label>
            {unlimited ? null : single ? <Num label="日 K 根数" value={hold} min={1} max={1300} increment={1} change={v => setHold(v ?? 5)} /> :
              [...new Set([3,5,10,20,30,60,...periods])].map(n => <label key={n}><input type="checkbox" checked={periods.includes(n)} onChange={e =>
                setPeriods(e.target.checked ? [...periods,n] : periods.filter(v => v !== n))} /> {n} 日</label>)}
          </header>
          <details className="border-t border-border py-2">
            <summary className="cursor-pointer">成交与费用 · {plan.trigger==='touch'?'盘中触及':'收盘判定'} · {costs.conservative ? '保守成交' : '宽松模拟'} · 买 {fees} / 卖 {costs.sell_bps ?? fees} 基点 · {costs.force_close ? '期末强平' : '仅统计已平仓'}</summary>
            <div className="my-3 flex flex-wrap items-center gap-3">
              <select aria-label="触发模式" className={input} value={plan.trigger} onChange={e => patch({trigger:e.target.value as Plan['trigger']})}>
                <option value="touch">盘中触及</option><option value="close">收盘判定</option></select>
              <label><input type="checkbox" checked={costs.conservative} onChange={e => setCosts({...costs,conservative:e.target.checked})} /> 保守成交</label>
              <label><input type="checkbox" checked={costs.force_close} onChange={e => setCosts({...costs,force_close:e.target.checked})} /> 期末强平</label>
              <Num label="买入费率" value={fees} change={v => setFees(v ?? 0)} />
              <Num label="卖出费率（空同买）" value={costs.sell_bps} change={v => setCosts({...costs,sell_bps:v})} />
              <Num label="卖出税费（ETF 免）" value={costs.tax_bps} change={v => setCosts({...costs,tax_bps:v ?? 0})} />
              <Num label="单边滑点" value={costs.slip_bps} change={v => setCosts({...costs,slip_bps:v ?? 0})} />
            </div>
            <p className="text-xs text-secondary-text">费用单位为基点，1 基点 = 0.01%。保守模式执行 T+1，零成交量及不利方向的一价日按无法成交估算。收盘判定按当日收盘价模拟，未计最低佣金。</p>
          </details>
          <details className="border-t border-border py-2"><summary className="cursor-pointer">卖出规则摘要 · {plans.length} 个方案</summary>
            <p className="mt-2">同日顺序为止损、减仓与清仓、分批止盈、止盈后退出、持有上限、期末强平。滴滴、S1、砖色和盈转亏按收盘确认。</p>
            {plans.map((p,i) => <p className="mt-2" key={i}>{i+1} · {p.name} · {exitSummary(p)} · {unlimited?'不限持有期':'最长 '+(single ? hold : periods.join('/'))+' 日'}</p>)}
          </details>
          </section>
        </div>
      </fieldset>
    </form>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {progress && <p role="status">{progress}</p>}
    <div hidden={!show}>
    {legacy && options && <Results run={legacy} options={options}/>}
    {batch && previewBatch && <p className="mb-2 text-cyan">预览 · 未保存，按当前设置模拟全部标的</p>}
    {batch && <ResearchMatrix key={batch.id} batch={batch} rules={rules} renderReplay={data =>
      <Replay key={data.code} result={data} rules={batch.params.strategy?.entry_groups.length ? {...rules,b1:'组合条件'} : rules} />} />}
    {result && <><p className="mb-2 text-xs text-secondary-text">{summary}</p><Replay key={result.code+result.start} result={result} rules={rules} /></>}
    </div>
  </main>;
}

function EquityCurve({ trades }: { trades: Result['trades'] }) {
  const points = [1];
  const reasons = new Map<string,number>();
  let wins=0, losses=0, gain=0, loss=0, days=0;
  for (const trade of trades) {
    const value=trade.return_pct;
    points.push(points[points.length-1]*(1+value/100));
    if (value>0) { wins++; gain+=value; }
    if (value<0) { losses++; loss-=value; }
    days+=trade.days;
    for (const fill of trade.fills) {
      const label=reasonLabel(fill.reason);
      reasons.set(label,(reasons.get(label) ?? 0)+1);
    }
  }
  const low=Math.min(...points), high=Math.max(...points);
  const y=(v:number)=>high===low?36:68-64*(v-low)/(high-low);
  const line=points.map((v,i)=>[i*600/trades.length,y(v)].join(',')).join(' ');
  return <section className="border-y border-border px-3 py-2 text-xs">
    <div className="lab-row">
      <strong>平仓净值 · 按成交顺序</strong>
      <span>平均收益 {percent((gain-loss)/trades.length)}</span>
      <span>盈亏比 {wins && losses?(gain/wins/(loss/losses)).toFixed(2):'—'}</span>
      <span>平均持有 {(days/trades.length).toFixed(1)} 日</span>
    </div>
    <svg role="img" aria-label="单只证券平仓净值曲线" className="h-20 w-full text-cyan" viewBox="0 0 600 72" preserveAspectRatio="none">
      <path d={'M0 '+y(1)+' H600'} stroke="currentColor" opacity=".35" strokeDasharray="4 4"/>
      <polyline points={line} stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>
    </svg>
    <p className="text-secondary-text">退出成交 · {Array.from(reasons,([label,count])=>label+' '+count+' 次').join(' · ')}</p>
  </section>;
}

const Replay = memo(function Replay({ result, rules }: { result: Result; rules: Record<string, string> }) {
  const [sub,setSub] = useState<SubIndicator | 'none'>('none');
  const [trend,setTrend] = useState(false);
  const [trade, selectTrade] = useState(result.trades.at(-1));
  return <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="space-y-2 border-b border-border p-3">
        <h2 className="font-semibold">{result.code} · {result.grouped?'组合条件':rules[result.rule]} · {result.start} 至 {result.end}</h2>
        <dl className="grid grid-cols-2 gap-2 tabular-nums sm:grid-cols-4">
          <div><dt className="text-secondary-text">完成交易</dt><dd>{result.trade_count} 笔</dd></div>
          <div><dt className="text-secondary-text">复合收益</dt><dd>{percent(result.return_pct)}</dd></div>
          <div><dt className="text-secondary-text">胜率</dt><dd>{percent(result.win_rate)}</dd></div>
          <div><dt className="text-secondary-text">平仓净值最大回撤</dt><dd>{percent(result.closed_drawdown_pct)}</dd></div>
        </dl>
        <p className="text-xs text-secondary-text">本地日线 {result.first_available ?? '—'} 至 {result.last_available ?? '—'} · 已判定 {result.evaluated} 根 · 指标数据不足 {result.insufficient} 根 · 期末无法完成 {result.incomplete_signals} 次 · 重叠跳过 {result.overlap_signals} 次</p>
        {result.missing_dates == null ? (
          <p className="text-xs text-secondary-text">交易日历不可用，无法核对区间日线覆盖。</p>
        ) : result.missing_dates.length > 0 && (
          <details className="text-xs text-secondary-text">
            <summary className="cursor-pointer">区间内有 {result.missing_dates.length} 个交易日无日线，展开核对日期</summary>
            <p className="my-1">请核实上市时间、停牌和收盘状态。回测按已有日线计算，持仓跨度可能延长。</p>
            <p className="max-h-32 overflow-auto">{result.missing_dates.join('、')}</p>
          </details>
        )}
        <p className="text-xs text-secondary-text">受阻买入 {result.blocked_entries} 次 · 持仓不可卖 {result.blocked_exits} 日 · 分批卖出按原始仓位加权</p>
      </header>
      {!!result.trades.length && <EquityCurve trades={result.trades}/> }
      {result.open_position && <p className="px-3 py-2 text-xs">期末持仓 · {result.open_position.entry_date} 买入 · 剩余 {percent(result.open_position.remaining_pct)} · 估值净收益 {percent(result.open_position.marked_return_pct)}（未计入平仓统计）</p>}
      {!!result.trades.length && <div className="flex flex-wrap items-center gap-3 px-3 py-1 text-xs">
        <select aria-label="副图指标" value={sub} className={input} onChange={e=>setSub(e.target.value as typeof sub)}>
          <option value="none">无副图</option><option value="volume">成交量</option><option value="macd">MACD</option>
          <option value="kdj">KDJ</option><option value="brick">砖形图</option>
        </select>
        <label><input type="checkbox" checked={trend} onChange={e=>setTrend(e.target.checked)}/> 白线与黄线</label>
      </div>}
      {trade && result.bars?.length > 0 && <IndexChart key={trade.signal_date} replayMode bars={result.bars}
        ma subs={sub==='none'?[]:[sub]} indicators={result.indicators ?? []} trend={trend} regimes={false} brickVersion="original" unit=""
        focusSignal={{ date: trade.signal_date, label: '信号' }}
        signals={[
          { date: trade.entry_date, label: '买', color: '#ef4444', detail: '买入 ' + price(trade.entry_price) },
          ...trade.fills.map((f,i) => ({date:f.date, label:'卖',placement:'above' as const,color:'#16a085',
            detail:(i+1)+' · '+reasonLabel(f.reason)+' '+price(f.price)})),
        ]} />}
      {trade && <div className="flex flex-wrap gap-3 border-y border-border p-3 text-xs">
        {trade.fills.map((f,i) => <span key={i}>{f.date} · {reasonLabel(f.reason)} · 卖 {price(f.portion)}% @ {price(f.price)}</span>)}
      </div>}
      {result.trades.length ? <div className="max-h-80 overflow-auto">
        <table className="w-full whitespace-nowrap text-left tabular-nums">
          <thead className="text-secondary-text"><tr>{['信号日期', '买入日期', '开盘买入价', '清仓日期', '卖出均价', '净收益', '操作'].map(label => <th key={label} className="px-3 py-2 font-medium">{label}</th>)}</tr></thead>
          <tbody>{[...result.trades].reverse().map(item => <tr key={item.signal_date}
            onClick={() => selectTrade(item)} className={`cursor-pointer border-t border-border hover:bg-hover ${item === trade ? 'bg-cyan/10' : ''}`}>
            <td className="px-3 py-2"><button aria-pressed={item === trade} className="text-cyan">{item.signal_date}</button></td><td className="px-3 py-2">{item.entry_date}</td>
            <td className="px-3 py-2">{price(item.entry_price)}</td><td className="px-3 py-2">{item.exit_date}</td>
            <td className="px-3 py-2">{price(item.exit_price)}</td><td className="px-3 py-2">{percent(item.return_pct)}</td>
            <td className="px-3 py-2"><Link className="text-cyan underline" to={`/diagnose?${new URLSearchParams({ code: result.code, as_of: item.signal_date })}`}>查看信号</Link></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="p-3 text-secondary-text">{result.last_available ? '该区间没有完成的模拟交易。' : '没有可用的本地日线，请先补充该股票的历史行情。'}</p>}
    </section>;
});
