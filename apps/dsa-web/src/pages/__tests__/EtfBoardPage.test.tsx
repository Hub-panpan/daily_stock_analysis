import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import EtfBoardPage from '../EtfBoardPage';

vi.mock('../../api/systemConfig',()=>({systemConfigApi:{getWatchlist:async()=>['159915.SZ']}}));
vi.mock('../../components/index-board/IndexChart',()=>({default:({initialWindowMonths}:{initialWindowMonths:number})=><div data-testid="chart" data-months={initialWindowMonths}/>}));
vi.mock('../../components/stock-diagnosis/StrategyPanel',()=>({default:()=>null}));
vi.mock('../../api',()=>({default:{get:async (path:string)=>({data:path==='/api/v1/etf'?{
  total:3,screened:true,date:'2026-12-18',latest:'2026-12-18',rules:{b1:'低吸',b2:'突破'},
  rows:[200,-100,null].map((flow,i)=>({code:['510300','159915','510500'][i],name:'ETF'+i,
    flow,category:'宽基',hits:['b1','b2'],close:1,change:1,scale:1e9,amount:100,index:'000300',benchmark:'沪深300'})),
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
  expect(await screen.findByTestId('chart')).toHaveAttribute("data-months","12");
  const list=within(screen.getByLabelText('ETF 排行列表'));
  for(const code of ['159915','510500','510300','159915']){
    fireEvent.click(list.getByText(code));
    expect(await screen.findByTestId('chart')).toHaveAttribute("data-months","12");
    expect(screen.getAllByTestId('chart')).toHaveLength(1);
  }
});
