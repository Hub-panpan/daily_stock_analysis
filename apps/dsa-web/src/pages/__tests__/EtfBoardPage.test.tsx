import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import EtfBoardPage from '../EtfBoardPage';

const funds=vi.hoisted(()=>({date:'2026-12-18'}));
vi.mock('../../api/systemConfig',()=>({systemConfigApi:{getWatchlist:async()=>['159915.SZ']}}));
vi.mock('../../components/index-board/IndexChart',()=>({default:({initialWindowMonths}:{initialWindowMonths:number})=><div data-testid="chart" data-months={initialWindowMonths}/>}));
vi.mock('../../components/stock-diagnosis/StrategyPanel',()=>({default:()=>null}));
vi.mock('../../api',()=>({default:{get:async (path:string)=>({data:path==='/api/v1/etf'?{
  rankings:{hotRank:{size:3,captured:'2026-12-18T18:00',rows:{
    '159915':{rank:1,heat:99,trend:[null,null,null,null,99]},
    '510300':{rank:2,heat:80,trend:[null,null,null,null,80]},
    '588000':{rank:3,heat:75,trend:[null,null,null,null,75],name:'科创50ETF'},
  }}},
  total:3,fund_date:funds.date,screened:true,date:'2026-12-18',latest:'2026-12-18',rules:{b1:'低吸',b2:'突破'},
  rows:[200,-100,null].map((flow,i)=>({code:['510300','159915','510500'][i],name:'ETF'+i,
    flow,premium:[0.2,-0.1,null][i],theme:i===0?'机器人':'',category:'宽基',hits:['b1','b2'],close:1,change:1,scale:1e9,amount:100,index:'000300',benchmark:'沪深300'})),
 }:{bars:[{close:1}]}})}}));

it('separates dual confirmation, divergence and missing flow, and respects watchlist aliases',async()=>{
  render(<MemoryRouter><EtfBoardPage/></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button',{name:/★ 双确认 1/}));
  expect(screen.getByRole('button',{name:'战法标记'})).toHaveAttribute('aria-pressed','true');
  expect(screen.queryByRole('button',{name:'均线'})).toBeNull();
  for(const name of ['KDJ','砖形图']) expect(screen.getByRole('button',{name})).toHaveAttribute('aria-pressed','true');
  fireEvent.click(screen.getByRole('button',{name:'砖形图'}));
  expect(screen.getByRole('button',{name:'砖形图'})).toHaveAttribute('aria-pressed','false');
  expect(screen.getByRole('button',{name:'KDJ'})).toHaveAttribute('aria-pressed','true');
  expect(Number((screen.getByLabelText('列表宽度') as HTMLInputElement).value)).toBeCloseTo(100 / 3);
  const list=within(screen.getByLabelText('ETF 排行列表'));
  expect(list.getByText('低吸、突破')).toBeInTheDocument();
  expect(list.queryByText(/命中\s*2/)).toBeNull();
  expect(list.getByText('510300')).toBeInTheDocument();
  expect(list.queryByText('510500')).toBeNull();
  fireEvent.click(screen.getByTitle('战法命中且净流出'));
  expect(list.getByText('159915')).toBeInTheDocument();
  fireEvent.click(screen.getByText('清空'));
  fireEvent.click(screen.getByText('我的关注'));
  expect(list.queryByText('510300')).toBeNull();
  expect(list.getByText('159915')).toBeInTheDocument();
});

it('keeps a single chart when switching between prefetched ETFs',async()=>{
  render(<MemoryRouter><EtfBoardPage/></MemoryRouter>);
  expect(await screen.findByTestId('chart')).toHaveAttribute("data-months","6");
  const list=within(screen.getByLabelText('ETF 排行列表'));
  for(const code of ['159915','510500','510300','159915']){
    fireEvent.click(list.getByText(code));
    expect(await screen.findByTestId('chart')).toHaveAttribute("data-months","6");
    expect(screen.getAllByTestId('chart')).toHaveLength(1);
  }
});

it('updates pending funds on return while retaining the quote date',async()=>{
  funds.date='2026-12-17';
  render(<MemoryRouter><EtfBoardPage/></MemoryRouter>);
  expect(await screen.findByText('资金日期 2026-12-17')).toBeInTheDocument();
  expect(screen.getByText('份额待更新')).toBeInTheDocument();
  funds.date='2026-12-18';
  fireEvent(document,new Event('visibilitychange'));
  expect(await screen.findByText('资金日期 2026-12-18')).toBeInTheDocument();
  expect(screen.getByText('行情日期 2026-12-18')).toBeInTheDocument();
  expect(screen.queryByText('份额待更新')).toBeNull();
});

it('filters themes and keeps all same-index funds with missing premiums last',async()=>{
  render(<MemoryRouter><EtfBoardPage/></MemoryRouter>);
  await screen.findByRole('option',{name:'机器人'});
  fireEvent.change(screen.getByLabelText('细分主题'),{target:{value:'机器人'}});
  expect(within(screen.getByLabelText('ETF 排行列表')).queryByText('159915')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/同指数 3 只/}));
  const table=within(screen.getByRole('table',{name:'同指数基金比较'}));
  const sort=table.getByRole('button',{name:/收盘折溢价/});
  fireEvent.click(sort);
  fireEvent.click(sort);
  expect(table.getAllByRole('row')[1]).toHaveTextContent('159915');
  expect(table.getAllByRole('row')[3]).toHaveTextContent('510500');
});

it('preserves THS rank under filtering and shows missing local quotes separately',async()=>{
  render(<MemoryRouter><EtfBoardPage/></MemoryRouter>);
  await screen.findByTestId('chart');
  fireEvent.click(screen.getByRole('button',{name:'热度榜'}));
  const list=within(screen.getByLabelText('ETF 排行列表'));
  expect(list.getAllByRole('row')[1]).toHaveTextContent('159915');
  expect(list.getByText(/暂无行情/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:/热度＋资金/}));
  expect(list.getByText('2')).toBeInTheDocument();
  expect(list.queryByText('159915')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'资金榜'}));
  expect(list.getByText('159915')).toBeInTheDocument();
});
