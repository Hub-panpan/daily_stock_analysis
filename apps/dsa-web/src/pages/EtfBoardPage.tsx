import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Flame, RefreshCw, Star } from 'lucide-react';
import api from '../api';
import { getParsedApiError } from '../api/error';
import { systemConfigApi } from '../api/systemConfig';
import { normalizeStockCode } from '../utils/stockCode';
import type { IndexBar, SeriesIndicator, SubIndicator } from '../api/indexBoard';
import IndexChart, { type ChartSignal } from '../components/index-board/IndexChart';
import StrategyPanel, { type DiagnosisRule } from '../components/stock-diagnosis/StrategyPanel';
import './etfBoard.css';

const ranks={fund:'资金榜',hotRank:'热度榜',t0:'T+0榜',twenty:'20%涨跌',cross:'跨境榜',commodity:'商品榜'};
type Rank=keyof typeof ranks;
type Heat={name:string;rank:number;heat:number;move:number|null;new:boolean;trend:(number|null)[];streak:number};
type Ranking={size:number;captured:string;stale:boolean;rows:Record<string,Heat>};
type Row = {
  heat?:Heat;
  theme?:string; premium?:number|null; nav?:number|null; nav_source?:string; amount_source?:string; quote_source?:string; adjusted?:boolean;
  sector?:{name:string;kind:string;code:string;signals:string[];ready:boolean};
  rotation?:{rank:number;corr20:number|null;corr60:number|null};
  code:string; name:string; category:string; close:number|null; change:number|null; amount:number|null;
  scale:number|null; flow:number|null; estimated:boolean; index:string; benchmark:string; hits:string[]};
type Board = {rankings?:Partial<Record<Rank,Ranking>>;fund_date:string|null; rows:Row[]; latest:string; date:string; total:number; rules:Record<string,string>; screened:boolean;
  failed:number|null; insufficient:number|null};
type Flow = {split?:number;date:string; shares:number|null; delta:number|null; nav:number|null; flow:number|null; scale:number|null};
type Holdings = {date?:string;source:string;items:{code:string;name:string;weight?:number|null}[]};
type Detail = {signals?:{markers:{group:string;date:string;rules:string[]}[]};bars:IndexBar[];indicators:SeriesIndicator[];rules:DiagnosisRule[];date:string};
const categories=['全部','宽基','行业/主题','债券','货币','跨境','商品','策略','增强'];
const url='/api/v1/etf';
const format=(v:number|null)=>v==null?'—':Math.abs(v)>=1e8?(v/1e8).toFixed(2)+'亿':
  Math.abs(v)>=1e4?(v/1e4).toFixed(1)+'万':v.toFixed(0);
const pct=(v:number|null)=>v==null?'—':(v>0?'+':'')+v.toFixed(2)+'%';
const tone=(v:number|null)=>!v?'':v>0?'et-up':'et-down';
const indexFamily=(key:string)=>({'399300':'000300','399905':'000905'} as Record<string,string>)[key]??key;
const tabs=['战法匹配','资金趋势','成分股','同指数对比'];
const columns={flow:'净申赎',change:'涨跌幅',scale:'规模',amount:'成交额'};
type Sort=keyof typeof columns;
const sum=(rows:Row[])=>rows.length?rows.reduce((v,r)=>v+(r.flow??0),0):null;

function Trend({day,code}:{day:string;code:string}) {
  const [data,setData]=useState<Flow[]>([]);
  const [error,setError]=useState('');
  const [hover,setHover]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    api.get<Flow[]>(url+'/'+code+'/flow',{params:{day},signal:c.signal}).then(r=>setData(r.data))
      .catch(e=>{if(!c.signal.aborted)setError(getParsedApiError(e).message);});
    return ()=>c.abort();
  },[day,code]);
  const scale=Math.max(...data.map(d=>Math.abs(d.flow??0)),1);
  if(!data.length)return <p className="p-3">{error||'正在读取份额…'}</p>;
  const active=data.find(r=>r.date===hover);
  const total=data.reduce((v,r)=>v+(r.flow??0),0);
  return <div className="overflow-auto p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-1 text-xs text-secondary-text">
      <span>近 20 个交易日 · 合计 <b className={tone(total)}>{format(total)}</b></span>
      <span className="tabular-nums">{active
        ? <>{active.date} · 净申赎 <b className={tone(active.flow)}>{format(active.flow)}</b> · 份额变化 <b className={tone(active.delta)}>{format(active.delta)}</b></>
        : '悬停柱形查看单日明细'}</span>
    </div>
    <div className="et-flows relative flex h-32 items-stretch gap-px border-y border-border" onMouseLeave={()=>setHover('')}>
      <span className="pointer-events-none absolute left-1 top-0.5 z-10 text-[10px] text-secondary-text">+{format(scale)}</span>
      <span className="pointer-events-none absolute bottom-0.5 left-1 z-10 text-[10px] text-secondary-text">-{format(scale)}</span>
      {data.map(r=><div key={r.date} className="relative h-full flex-1" onMouseEnter={()=>setHover(r.date)}>
        <div className="absolute left-0 right-0 top-1/2 border-t border-border"/>
        {r.flow==null?<span className="absolute top-1/2 w-full -translate-y-1/2 text-center text-secondary-text">—</span>:
          <div aria-hidden className={`et-flow ${tone(r.flow)}`} style={{height:Math.max(2,46*Math.abs(r.flow)/scale)+'%',
            ...(r.flow>0?{bottom:'50%'}:{top:'50%'})}}/>}
      </div>)}
    </div>
    <div className="flex justify-between py-1 text-secondary-text"><span>{data[0].date}</span>净申赎估算 · 近 20 个交易日<span>{day}</span></div>
    <table><thead><tr>{['日期','份额','份额变化','单位净值','净申赎','规模'].map(x=><th key={x}>{x}</th>)}</tr></thead>
      <tbody>{[...data].reverse().map(r=><tr key={r.date}><td>{r.date}{r.split && r.split!==1 ? <small className="block text-cyan">份额折算 ×{r.split}</small>:null}</td><td>{format(r.shares)}</td><td className={tone(r.delta)}>{format(r.delta)}</td>
        <td>{r.nav??'—'}</td><td className={tone(r.flow)}>{format(r.flow)}</td><td>{format(r.scale)}</td></tr>)}</tbody></table>
  </div>;
}

function Constituents({code}:{code:string}) {
  const [data,setData]=useState<Holdings>();
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    api.get<Holdings>(url+'/'+code+'/components',{signal:c.signal}).then(r=>setData(r.data))
      .catch(e=>{if(!c.signal.aborted)setError(getParsedApiError(e).message);});
    return ()=>c.abort();
  },[code]);
  if(!data)return <p className="p-3">{error||'正在读取成分数据…'}</p>;
  return <div className="p-3">
    <div className="et-row"><strong>{data.source} · {data.date||'日期待核实'}</strong>
      <input placeholder="搜索代码或名称" value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <p className="my-2 text-secondary-text">最新披露口径，独立于历史行情日期。重仓股仅为部分持仓。</p>
    {!data.items.length && <p>暂无公开成分明细</p>}
    <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">{data.items.filter(x=>(x.code+x.name).includes(query.trim())).map((x,i)=>
      <Link className="rounded-md border border-border p-2 hover:bg-hover" key={x.code+i} to={'/diagnose?code='+encodeURIComponent(x.code)}>
        {x.name} · {x.code} {x.weight!=null && pct(x.weight)}</Link>)}</div>
  </div>;
}

function PeerComparison({row,rows,select}:{row:Row;rows:Row[];select:(code:string)=>void}){
  const [by,setBy]=useState<Sort|'premium'>('amount');
  const [asc,setAsc]=useState(false);
  if(!row.index)return <p className="p-3">暂无可核验的跟踪指数，暂不分组。</p>;
  const peers=rows.filter(r=>indexFamily(r.index)===indexFamily(row.index)).sort((a,b)=>{
    const x=a[by],y=b[by];
    return x==null?(y==null?0:1):y==null?-1:asc?x-y:y-x;
  });
  const measures={amount:'成交额',scale:'规模',flow:'净申赎',premium:'收盘折溢价',change:'涨跌幅'};
  return <div className="p-3 min-w-0">
    <div className="et-row mb-2"><strong>{row.benchmark||row.index}</strong>
      <span>有行情 {peers.length} 只</span><span className="text-secondary-text">含当前 ETF · 点击列名排序</span></div>
    <div className="overflow-auto"><table aria-label="同指数基金比较" className="et-peers"><thead><tr><th>场内 ETF</th>
      {(Object.keys(measures) as (keyof typeof measures)[]).map(k=><th key={k} aria-sort={by===k?(asc?'ascending':'descending'):'none'}>
        <button onClick={()=>{setAsc(by===k?!asc:false);setBy(k);}}>{measures[k]} {by===k?(asc?'↑':'↓'):'↕'}</button></th>)}
    </tr></thead><tbody>{peers.map(r=><tr key={r.code} className={r.code===row.code?'bg-primary/10':''}>
      <td><button onClick={()=>select(r.code)} className="text-left">{r.name}<small className="block text-secondary-text">{r.code}</small></button></td>
      <td>{format(r.amount)}</td><td>{format(r.scale)}</td><td className={tone(r.flow)}>{format(r.flow)}{r.estimated&&r.flow!=null?'*':''}</td>
      <td className={tone(r.premium??null)}>{pct(r.premium??null)}</td><td className={tone(r.change)}>{pct(r.change)}</td>
    </tr>)}</tbody></table></div>
  </div>;
}

function DetailPane({row,next,board,select,watch,toggle,changing}:{row:Row;next?:string;board:Board;select:(code:string)=>void;
  watch:boolean;toggle:()=>void;changing:boolean}) {
  const [tab,setTab]=useState(tabs[0]);
  const tabsRef=useRef<HTMLDivElement>(null);
  const [period,setPeriod]=useState('daily');
  const [markers,setMarkers]=useState(true);
  const [cache,setCache]=useState(()=>new Map<string,Detail>());
  const [trend,setTrend]=useState(true);
  const [subs,setSubs]=useState<SubIndicator[]>(['kdj','brick']);
  const [detail,setDetail]=useState<{id:string;data?:Detail;error?:string}>();
  const id=row.code+board.date+period;
  const cached=cache.get(id);
  useEffect(()=>{
    const c=new AbortController();
    if(cached)return;
    const timer=setTimeout(()=>api.get<Detail>('/api/v1/stocks/diagnosis/'+row.code,{params:{period,as_of:board.date},signal:c.signal})
      .then(r=>{if(!c.signal.aborted)setDetail({id,data:r.data});})
      .catch(e=>{if(!c.signal.aborted)setDetail({id,error:getParsedApiError(e).message});}),100);
    return ()=>{clearTimeout(timer);c.abort();};
  },[id,row.code,board.date,period,cached]);
  const data=cached??(detail?.id===id?detail.data:undefined);
  const signals=useMemo<ChartSignal[]>(()=>markers?(data?.signals?.markers??[]).map(m=>({
    date:m.date,label:m.group,detail:m.rules.join('、'),placement:m.group==='S1'?'above':'below',
  })):[],[markers,data]);
  useEffect(()=>{
    if(!data||!next)return;
    const nextId=next+board.date+period;
    if(cache.has(nextId))return;
    const c=new AbortController();
    const timer=setTimeout(()=>api.get<Detail>('/api/v1/stocks/diagnosis/'+next,
      {params:{period,as_of:board.date},signal:c.signal}).then(r=>{
        if(!c.signal.aborted){
          const store=new Map(cache);
          if(store.size>=5)store.delete(store.keys().next().value!);
          store.set(nextId,r.data);
          setCache(store);
        }
      }).catch(()=>{ /* Selecting the symbol retries through the regular request. */ }),280);
    return ()=>{clearTimeout(timer);c.abort();};
  },[data,next,period,board.date,cache]);
  const peers = row.index ? board.rows.filter(r=>indexFamily(r.index)===indexFamily(row.index)) : [];
  const rank = (k:'scale'|'amount') => {
    const value=row[k];
    const valid=peers.filter(r=>r[k]!=null);
    if(value==null || valid.length<2)return '';
    return ' · 第 '+(1+valid.filter(r=>r[k]! > value).length)+'/'+valid.length;
  };
  return <section className="et-panel min-w-0 overflow-hidden">
    <header className="space-y-2 p-3">
      <div className="et-row">
        <strong className="text-[16px]">{row.name}</strong><span className="text-secondary-text">{row.code}</span>
        <strong className={'text-[16px] '+tone(row.change)}>{row.close?.toFixed(3)??'—'}{' · '}{pct(row.change)}</strong>
        <button className="ml-auto" disabled={changing} onClick={toggle} aria-pressed={watch}><Star size={14} fill={watch?'currentColor':'none'}/>{watch?'移出自选':'加入自选'}</button>
        <Link className="text-cyan" to={'/backtest?mode=rules&code='+row.code}>战法回测 ↗</Link>
      </div>
      <div className="et-row text-secondary-text"><span>{row.benchmark||'跟踪指数'} {row.index||'待补充'}</span>
        <span title={'成交额来源 '+(row.amount_source??'—')}>成交 {format(row.amount)}{rank('amount')}</span><span>规模 {format(row.scale)}{rank('scale')}</span>
        <span>净申赎 <b className={tone(row.flow)}>{format(row.flow)}{row.estimated&&row.flow!=null?'*':''}</b></span></div>
      <div className="et-row et-context">
        <span title={row.nav_source}>单位净值 <b>{row.nav?.toFixed(4)??'—'}</b></span>
        <span title="同日收盘价与单位净值之比减一，非盘中 IOPV">收盘折溢价 <b className={tone(row.premium??null)}>{pct(row.premium??null)}</b></span>
        {row.index&&<button onClick={()=>{
          setTab(tabs[3]);
          requestAnimationFrame(()=>tabsRef.current?.scrollIntoView?.({block:'start'}));
        }}>同指数 {peers.length} 只 ↘</button>}
        {row.sector?<Link className="text-cyan" title="按主题推断，查看相关板块最新快照" to={'/sectors?kind='+row.sector.kind+'&code='+row.sector.code}>
          相关板块 · {row.sector.name} {row.sector.ready?row.sector.signals.join('/')||'无信号':'样本不足'} ↗</Link>:row.theme&&<span>主题 · {row.theme}</span>}
        {row.rotation&&<Link className="text-cyan" to="/rotation">轮动 #{row.rotation.rank} · 20日 {row.rotation.corr20?.toFixed(3)??'—'} / 60日 {row.rotation.corr60?.toFixed(3)??'—'} ↗</Link>}
        {row.heat&&row.heat.trend.some((v,i)=>i<4&&v!=null)&&<span>近5日热度 {row.heat.trend.map(x=>x==null?'—':format(x)).join(' → ')}</span>}
        {row.adjusted&&<span>区间已复权</span>}
        {row.amount_source&&row.amount_source!==row.quote_source&&<span>{row.amount_source}补成交额</span>}
      </div>
      <div className="et-row">{Object.entries({daily:'日K',weekly:'周K',monthly:'月K'}).map(([k,v])=>
        <button key={k} aria-pressed={period===k} onClick={()=>setPeriod(k)}>{v}</button>)}
        <button aria-pressed={trend} onClick={()=>setTrend(!trend)}>多空线</button>
        {period==='daily'&&<button aria-pressed={markers} onClick={()=>setMarkers(!markers)}>战法标记</button>}
        <div role="group" aria-label="副图指标" className="et-row">
          {(['kdj','brick','volume','macd'] as const).map(key=>
            <button key={key} aria-pressed={subs.includes(key)}
              onClick={()=>setSubs(prev=>prev.includes(key)?prev.filter(x=>x!==key):[...prev,key])}>
              {{kdj:'KDJ',brick:'砖形图',volume:'成交量',macd:'MACD'}[key]}
            </button>)}
        </div>
      </div>
    </header>
    {data?.bars.length?<IndexChart key={'chart-'+id} replayMode initialWindowMonths={6} rightOffset={15} signals={signals} bars={data.bars} indicators={data.indicators} ma={false} trend={trend} subs={subs} unit="" regimes={false} brickVersion="original"/>:
      <div className="grid h-72 place-items-center">{detail?.id===id?detail.error||'暂无日线':'正在加载行情…'}</div>}
    <div ref={tabsRef} className="et-row border-y border-border p-2 scroll-mt-16">{tabs.map(x=><button key={x} aria-pressed={x===tab} onClick={()=>setTab(x)}>{x}</button>)}</div>
    {tab===tabs[0] && <StrategyPanel key={'diagnosis-'+id} embedded rules={data?.rules} date={data?.date} error={detail?.id===id?detail.error??'':''}/>}
    {tab===tabs[1] && (board.fund_date
      ? <Trend key={'flow-'+id+'-'+board.fund_date+'-'+row.flow} day={board.fund_date} code={row.code}/>
      : <p className="p-3">暂无完整资金区间</p>)}
    {tab===tabs[2] && <Constituents key={'holdings-'+row.code} code={row.code}/>}
    {tab===tabs[3] && <PeerComparison row={row} rows={board.rows} select={select}/>}
  </section>;
}

export default function EtfBoardPage(){
  const [board,setBoard]=useState<Board>();
  const [day,setDay]=useState('');
  const [period,setPeriod]=useState(1);
  const [revision,reload]=useState(0);
  const [rank,setRank]=useState<Rank>('fund');
  const [expanded,setExpanded]=useState(false);
  const [rankOrder,setRankOrder]=useState(true);
  const [theme,setTheme]=useState('');
  const [category,setCategory]=useState('全部');
  const [query,setQuery]=useState('');
  const [related,setRelated]=useState<{q:string;codes:string[];coverage:number}>();
  const [direction,setDirection]=useState('全部流向');
  const [minimum,setMinimum]=useState(0);
  const [rule,setRule]=useState('');
  const [quick,setQuick]=useState('');
  const [mine,setMine]=useState(false);
  const [watch,setWatch]=useState<string[]>([]);
  const [code,setCode]=useState('');
  const [sort,setSort]=useState<Sort>('flow');
  const [asc,setAsc]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [changing,setChanging]=useState(false);
  const [task,setTask]=useState(()=>sessionStorage.getItem('etf-scan')??'');
  const [message,setMessage]=useState('');
  const [page,setPage]=useState(0);
  const [width,setWidth]=useState(100 / 3);
  const term=query.trim().toUpperCase();
  const params=useMemo(()=>({day:day||undefined,period}),[day,period]);
  useEffect(()=>{
    const c=new AbortController();
    let loading=false;
    let pending=false;
    const load=(background=false)=>{
      if(loading)return;
      loading=true;
      api.get<Board>(url,{params,signal:c.signal}).then(r=>{
        pending=r.data.fund_date!==r.data.date;
        if(c.signal.aborted)return;
        setBoard(old=>background && old?.date===r.data.date && old?.fund_date===r.data.fund_date ? old : r.data);
        setError('');
      }).catch(e=>{
        if(!c.signal.aborted && !background){setBoard(undefined);setError(getParsedApiError(e).message);}
      }).finally(()=>{loading=false;});
    };
    load();
    const check=()=>{if(pending && !document.hidden)load(true);};
    const timer=setInterval(check,60000);
    document.addEventListener('visibilitychange',check);
    return ()=>{c.abort();clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[params,revision]);
  useEffect(()=>{
    systemConfigApi.getWatchlist().then(setWatch).catch(()=>setMessage('读取自选失败'));
  },[]);
  useEffect(()=>{
    if(term.length<2||term.length>32)return;
    const c=new AbortController();
    const timer=setTimeout(()=>api.get<{codes:string[];coverage:number}>(url+'/components/search',{params:{q:term},signal:c.signal})
      .then(r=>setRelated({...r.data,q:term})).catch(()=>{if(!c.signal.aborted)setMessage('成分股检索不可用');}),300);
    return ()=>{c.abort();clearTimeout(timer);};
  },[term]);
  useEffect(()=>{
    if(!task)return;
    const c=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const {data}=await api.get('/api/v1/screening/rules/tasks/'+task,{signal:c.signal});
        if(c.signal.aborted)return;
        if(['pending','processing','cancel_requested'].includes(data.status)){
          setMessage(data.message||'正在计算战法…');timer=setTimeout(poll,1800);return;
        }
        setMessage(data.status==='completed'?'战法已更新':data.error||'计算未完成');
        reload(n=>n+1);sessionStorage.removeItem('etf-scan');setTask('');
      }catch(e){if(!c.signal.aborted){setMessage(getParsedApiError(e).message);sessionStorage.removeItem('etf-scan');setTask('');}}
    }
    void poll();
    return ()=>{c.abort();clearTimeout(timer);};
  },[task]);
  async function update(scan:boolean){
    if(!board)return;
    setBusy(true);setMessage(scan?'提交战法计算…':'正在刷新 ETF 数据和热榜…');
    try{
      if(scan){
        const {data}=await api.post('/api/v1/screening/rules/tasks',{as_of:board.date,scope:'local_etf',match:'any',rules:Object.keys(board.rules)});
        sessionStorage.setItem('etf-scan',data.task_id);setTask(data.task_id);
      }else{
        const {data}=await api.post(url+'/refresh',null,{params,timeout:180000});
        const failed:Rank[]=data.heat_failed??[];
        const status=data.errors.length>failed.length?'部分 ETF 数据未更新':'ETF 数据已刷新';
        const heat=failed.length?failed.map(k=>ranks[k]).join('、')+'未更新':day?'已采集最新热榜，历史视图不变':'五个热榜已更新';
        setMessage(status+' · '+heat);
        reload(n=>n+1);
      }
    }catch(e){setMessage(getParsedApiError(e).message);}
    finally{setBusy(false);}
  }
  const watched=new Set(watch.map(normalizeStockCode));
  async function toggle(id:string){
    const previous=watch.find(x=>normalizeStockCode(x)===id);
    if(previous && !window.confirm('从自选观察池移除 '+id+'？'))return;
    setChanging(true);
    try{setWatch(await(previous?systemConfigApi.removeFromWatchlist(previous):systemConfigApi.addToWatchlist(id)));}
    catch(e){setMessage(getParsedApiError(e).message);}
    finally{setChanging(false);}
  }
  const rows=board?.rows??[];
  const ranked=rank!=='fund';
  const snapshot=board?.rankings?.[rank];
  const entries=useMemo<Row[]>(()=>{
    if(!ranked)return board?.rows??[];
    const local=new Map(board?.rows.map(r=>[r.code,r]));
    return Object.entries(snapshot?.rows??{}).sort((a,b)=>a[1].rank-b[1].rank).map(([id,heat])=>{
      const row=local.get(id);
      return row?{...row,heat}:{code:id,name:heat.name,heat,category:'',close:null,change:null,amount:null,scale:null,flow:null,
        estimated:false,index:'',benchmark:'',hits:[]};
    });
  },[board,ranked,snapshot]);
  const scope=entries.filter(r=>(!theme||r.theme===theme) && (!mine||watched.has(r.code)) && (!minimum||(r.scale??0)>=minimum*1e8)
    && (!term||(r.name+r.code+r.index+indexFamily(r.index)+r.benchmark+(r.theme??'')).toUpperCase().includes(term)||(related?.q===term && related.codes.includes(r.code)))
    && (!rule||r.hits.includes(rule)) && (direction==='全部流向'||(direction==='净流入'?(r.flow??0)>0:(r.flow??0)<0)));
  const pool=scope.filter(r=>category==='全部'||r.category===category);
  const inflows=pool.filter(r=>(r.flow??0)>0);
  const outflows=pool.filter(r=>(r.flow??0)<0);
  const hits=pool.filter(r=>r.hits.length);
  const groups:Record<string,Row[]>={'候选':pool,'流入':inflows,'战法':hits,'双确认':inflows.filter(r=>r.hits.length),'背离':outflows.filter(r=>r.hits.length)};
  const shortcuts:Record<string,Row[]>=ranked?{
    '排名上升':pool.filter(r=>(r.heat?.move??0)>0),
    '热度＋资金':inflows,
    '热度＋战法':pool.filter(r=>r.hits.some(h=>h==='b1'||h==='b2')),
    '热度背离':pool.filter(r=>r.heat?.move!=null&&r.heat.move>0&&(r.flow??0)<0),
  }:{};
  const list=[...(shortcuts[quick]??groups[quick]??pool)].sort((a,b)=>{
    if(ranked&&rankOrder)return (a.heat?.rank??0)-(b.heat?.rank??0);
    const x=a[sort],y=b[sort];
    return x==null?(y==null?0:1):y==null?-1:asc?x-y:y-x;
  });
  const size=60;
  const offset=Math.min(page,Math.max(0,Math.ceil(list.length/size)-1))*size;
  const visible=list.slice(offset,offset+size);
  const selected=visible.find(r=>r.code===code)??visible[0];
  useEffect(()=>{
    if(!selected)return;
    const el=document.getElementById('et-'+selected.code);
    const list=el?.closest('.et-list');
    if(el && list){
      const pos=el.getBoundingClientRect(),box=list.getBoundingClientRect();
      if(pos.bottom>box.bottom) list.scrollTop+=pos.bottom-box.bottom;
      else if(pos.top<box.top+42)list.scrollTop+=pos.top-box.top-42;
    }
  },[selected]);
  function choose(id:string){
    const index=list.findIndex(r=>r.code===id);
    if(index>=0)setPage(Math.floor(index/size));
    else {reset();setRank('fund');setSort('flow');setAsc(false);
      const pos=[...rows].sort((a,b)=>(b.flow??-Infinity)-(a.flow??-Infinity)).findIndex(r=>r.code===id);
      setPage(Math.max(0,Math.floor(pos/size)));
    }
    setCode(id);
  }
  function reset(){
    setPage(0);setQuick('');setCategory('全部');setTheme('');setQuery('');setMine(false);setMinimum(0);setRule('');setDirection('全部流向');setCode('');
  }
  function filter(key:string){setQuick(quick===key||key==='候选'?'':key);setPage(0);setCode('');}
  const known=pool.filter(x=>x.flow!=null);
  const active=!!board?.screened;
  const lock=busy||!!task;
  const comparable=entries.some(r=>r.heat?.move!=null||r.heat?.new);
  return <main className={'et-board'+(ranked?' et-ranked':'')+(expanded?'':' et-compact')}>
    <header className="et-row">
      <h1>ETF 专区</h1><span>行情日期 {board?.date??'—'}</span>
      <span title="净申赎和规模按资金日期计算">资金日期 {board?.fund_date??'—'}</span>
      {board && board.fund_date!==board.date && <span className="text-amber-400">份额待更新</span>}<span>名单 {board?.total??'—'}</span>
      <span>有行情 {rows.length}</span><span>可估算 {rows.filter(r=>r.flow!=null).length}</span>
      <span className="ml-auto text-cyan" role="status">{message}</span>
      <button disabled={lock||!board} onClick={()=>update(true)}>计算战法</button>
      <button disabled={lock||!board} onClick={()=>update(false)}><RefreshCw size={13}/>刷新数据</button>
    </header>
    <div className="et-ranking et-panel">
      <nav aria-label="ETF 榜单">
        {(Object.keys(ranks) as Rank[]).map(k=><button key={k} aria-pressed={rank===k} onClick={()=>{
          setRank(k);setExpanded(false);setRankOrder(true);setSort('flow');setAsc(false);reset();
        }}>{k==='hotRank'&&<Flame size={15} aria-hidden/>}{ranks[k]}</button>)}
      </nav>
      {ranked&&snapshot&&<span className={snapshot.stale?'text-amber-500':'text-secondary-text'}>
        同花顺 · 24h 热度 · {entries.length}/{snapshot.size} 只 · {snapshot.captured.slice(0,16).replace('T',' ')} {snapshot.stale?'历史缓存':'采集'}
      </span>}
    </div>
    <div className="et-row et-panel p-2 et-filters">
      <input maxLength={32} className="min-w-40 flex-1" placeholder="搜 ETF、指数或已缓存成分股" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      {ranked&&<button className="et-expand" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起':'筛选'} {expanded?'−':'＋'}</button>}
      {ranked&&day&&<button className="et-latest" onClick={()=>{setDay('');setBoard(undefined);setPage(0);}}>最新榜单</button>}
      <input aria-label="交易日" type="date" max={board?.latest} value={day||board?.date||''} disabled={lock}
        onChange={e=>{setDay(e.target.value);setBoard(undefined);setPage(0);setMessage('');setQuick('');setRule('');reload(n=>n+1);}}/>
      <select aria-label="统计区间" value={period} disabled={lock} onChange={e=>{setPeriod(Number(e.target.value));setBoard(undefined);setPage(0);}}>
        {[1,3,5,10,20].map(n=><option key={n} value={n}>近 {n} 日</option>)}</select>
      <select aria-label="细分主题" value={theme} onChange={e=>{setTheme(e.target.value);setCategory('全部');setQuick('');setPage(0);setCode('');}}>
        <option value="">全部主题</option>{[...new Set(rows.map(r=>r.theme).filter(Boolean))].sort().map(t=><option key={t} value={t}>{t}</option>)}
      </select>
      <select aria-label="资金方向" value={direction} onChange={e=>{setDirection(e.target.value);setPage(0);setQuick('');}}>
        {['全部流向','净流入','净流出'].map(x=><option key={x}>{x}</option>)}</select>
      <select aria-label="基金规模" value={minimum} onChange={e=>{setMinimum(Number(e.target.value));setPage(0);}}>
        {[0,1,5,10,20,50,100].map(n=><option value={n} key={n}>{n?n+' 亿以上':'不限规模'}</option>)}</select>
      <select aria-label="战法" value={rule} disabled={!active} onChange={e=>{setRule(e.target.value);setPage(0);}}>
        <option value="">全部战法</option>{Object.entries(board?.rules??{}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
      <button disabled={!active} aria-pressed={quick==='双确认'} onClick={()=>filter('双确认')}>★ 双确认 {active?groups.双确认.length:'—'}</button>
      <button disabled={!active} aria-pressed={quick==='战法'} onClick={()=>filter('战法')}>仅战法命中</button>
      <button aria-pressed={mine} onClick={()=>{setMine(!mine);setPage(0);}}>我的关注</button>
      <button onClick={reset}>清空</button>
    </div>
    {term && related?.q===term && <p>成分检索覆盖已缓存的 {related.coverage} 只 ETF，采用最新清单或披露重仓股。</p>}
    {error?<p role="alert">{error} <button onClick={()=>{setDay('');setError('');setQuick('');setRule('');reload(n=>n+1);}}>回到最新交易日</button></p>:!board?<p>读取本地行情…</p>:<>
      <div className="et-overview grid gap-2 lg:grid-cols-[2fr_3fr]">
        <section className="et-panel et-row px-3 py-2">
          <div className="mr-auto"><strong>净申赎估算</strong><p className="text-secondary-text">近 {period} 日 · {known.length}/{pool.length} 只</p></div>
          <div>净额<b className={tone(sum(known))}>{format(sum(known))}</b></div>
          <div>净申购<b className="et-up">{format(known.length?sum(inflows)??0:null)}</b></div>
          <div>净赎回<b className="et-down">{format(known.length?sum(outflows)??0:null)}</b></div>
        </section>
        <section className="et-panel et-row px-3 py-2">
          <div className="mr-auto"><strong>资金 × 战法</strong><p className="text-secondary-text">{active?'指标不足 '+board.insufficient+' · 失败 '+board.failed:'请先计算当日战法'}</p></div>
          {Object.entries(groups).map(([k,items],i)=><button key={k} disabled={!active&&i>=2} aria-pressed={quick===k}
            title={k==='背离'?'战法命中且净流出':k==='双确认'?'战法命中且净流入':k}
            onClick={()=>filter(k)}>{k} <strong>{!active&&i>=2?'—':items.length}</strong></button>)}
        </section>
      </div>
      {ranked&&snapshot&&<div className="et-row et-shortcuts">
        {Object.entries(shortcuts).map(([key,items])=><button key={key} aria-pressed={quick===key} onClick={()=>filter(key)}
          disabled={key==='热度＋战法'?!active:!comparable&&['排名上升','热度背离'].includes(key)} title={({排名上升:'较昨日同榜名次上升','热度＋资金':'上榜且区间净申购为正','热度＋战法':'上榜且本地日线 B1 或 B2 命中',热度背离:'较昨日排名上升且区间净赎回'})[key]}>
          {key} <b>{(key==='热度＋战法'?!active:!comparable&&['排名上升','热度背离'].includes(key))?'—':items.length}</b></button>)}
        <span className="text-secondary-text">{comparable?'名次变化对比昨日同榜 · 近5日热度':'暂无昨日可比排名'} · 本地行情 {entries.filter(r=>r.close!=null).length}/{entries.length}</span>
      </div>}
      <div className="et-row et-categories">{categories.map(x=><button key={x} aria-pressed={category===x}
        onClick={()=>{setCategory(x);setPage(0);setCode('');}}>{x} {x==='全部'?scope.length:scope.filter(r=>r.category===x).length}</button>)}
        <input type="range" className="ml-auto hidden w-20 min-[1101px]:block" min={25} max={58} step="any" aria-label="列表宽度" value={width} onChange={e=>setWidth(Number(e.target.value))}/>
      </div>
      {known.length===0 && pool.length>0 && <p className="text-secondary-text">{board.fund_date?'所选 ETF 暂无完整区间数据。':'暂无连续的沪深份额数据，更新后将自动显示。'}</p>}
      <div className="et-grid" style={{'--et-width':width+'fr', '--et-chart-width':(100-width)+'fr'} as React.CSSProperties}>
        <section className="et-panel min-w-0 self-start xl:sticky xl:top-2">
          <div className="et-row p-2"><strong>{ranks[rank]} · {list.length}</strong>{ranked&&!rankOrder&&<button onClick={()=>setRankOrder(true)}>恢复热度排序</button>}
            <button className="ml-auto" disabled={!offset} onClick={()=>setPage(offset/size-1)}>上一页</button>
            {offset/size+1}/{Math.max(1,Math.ceil(list.length/size))}
            <button disabled={offset+size>=list.length} onClick={()=>setPage(offset/size+1)}>下一页</button></div>
          <div className="et-list" tabIndex={0} aria-label="ETF 排行列表" onKeyDown={e=>{
            if(!selected||!['ArrowDown','ArrowUp'].includes(e.key))return;
            e.preventDefault();const next=list[list.indexOf(selected)+(e.key==='ArrowDown'?1:-1)];
            if(next)choose(next.code);
          }}>
            <table className={ranked?'et-heat':''}><thead><tr><th>名称 / 战法</th>
              {ranked&&<th><button onClick={()=>setRankOrder(true)}>热度 {rankOrder?'↓':''}</button></th>}
              {Object.entries(columns).filter(([k])=>!ranked||k==='flow'||k==='change').map(([k,v])=><th key={k}>
              <button onClick={()=>{setAsc((!ranked||!rankOrder)&&sort===k?!asc:false);setRankOrder(false);setSort(k as Sort);setPage(0);setCode('');}}>{v}{(!ranked||!rankOrder)&&sort===k&&(asc?<ArrowUp size={11}/>:<ArrowDown size={11}/>)}</button></th>)}</tr></thead>
              <tbody>{visible.map(r=><tr key={r.code} id={'et-'+r.code} aria-selected={selected?.code===r.code} onClick={()=>setCode(r.code)}>
                <td>{r.heat&&<span className={'et-position '+(r.heat.rank<=3?'et-medal':'')}>{r.heat.rank}</span>}<button onClick={()=>setCode(r.code)} className="block max-w-full truncate text-left" title={r.name}>{watched.has(r.code)&&'★ '}{r.name}</button>
                  <div className="text-secondary-text">{r.code} {r.close==null?'· 暂无行情':''}
                    {r.heat?.new?' · 新上榜':r.heat?.move?<span className={tone(r.heat.move)}>{r.heat.move>0?' ↑':' ↓'}{Math.abs(r.heat.move)}</span>:null}
                    {r.heat&&r.heat.streak>1?' · 连续'+r.heat.streak+(r.heat.streak===5?'+':'')+'天':''}</div>
                  {r.hits.length>0&&<div className="max-w-44 whitespace-normal text-cyan">
                    {r.hits.map(key=>board.rules[key]||key).join('、')}
                  </div>}</td>
                {r.heat&&<td className="et-value" title={'近5日热度 '+r.heat.trend.map(x=>x==null?'—':format(x)).join(' / ')}>
                  <b>{format(r.heat.heat)}</b>
                  <div className="et-meter"><i style={{width:100*r.heat.heat/Math.max(1,entries[0].heat!.heat)+'%'}}/></div>
                </td>}
                <td className={tone(r.flow)}>{format(r.flow)}{r.estimated&&r.flow!=null?'*':''}</td><td className={tone(r.change)}>{pct(r.change)}</td>
                {!ranked&&<><td>{format(r.scale)}</td><td>{format(r.amount)}</td></>}
              </tr>)}</tbody></table>
            {!list.length&&<p className="p-6 text-center">{ranked&&!snapshot?(day?'该日没有热榜快照，请清空日期查看最新榜单':'暂无榜单，请点击刷新数据'):'暂无符合条件的 ETF'}</p>}
          </div>
        </section>
        {selected&&selected.close==null?<div className="et-panel p-5">{selected.name} · {selected.code} · 当前交易日暂无本地行情</div>:selected?<DetailPane key={revision} next={list[list.indexOf(selected)+1]?.code} board={board} row={selected} select={choose} watch={watched.has(selected.code)} changing={changing} toggle={()=>toggle(selected.code)}/>:
          <div className="et-panel grid min-h-44 place-items-center">请选择 ETF</div>}
      </div>
      <footer className="text-secondary-text">{ranked&&"同花顺热度反映用户关注，名次保留原榜顺序。涨跌幅、资金与战法取本地所选区间，热度不参与轮动。"}逐日份额变化 × 单位净值，* 表示区间内使用过收盘价估算。缺份额时显示 —。已剔除已知份额折算影响。收盘折溢价仅用同日净值。成交及规模名次按同指数有效数据计算。主题与相关板块按当前指数及基金名称推断。</footer>
    </>}
  </main>;
}
