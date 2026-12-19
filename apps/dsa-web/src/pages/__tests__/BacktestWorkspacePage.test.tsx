import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import Workspace from '../BacktestWorkspacePage';

vi.mock('../../api', () => ({default:{
  get: async (url:string)=>({data:url.endsWith('/runs')?[]:{
    rules:{b1:'规则B1'}, indicators:{close:'收盘价'}, pending_rules:{}, latest_session:'2026-12-18',
  }}),
}}));
vi.mock('../../components/StockAutocomplete',()=>({StockAutocomplete:()=>null}));
vi.mock('../../components/index-board/IndexChart',()=>({default:()=>null}));

it('opens the unified lab with independent and grouped entries',async()=>{
  render(<MemoryRouter initialEntries={['/backtest']}><Workspace/></MemoryRouter>);
  expect(await screen.findByText('规则B1')).toBeInTheDocument();
  expect(screen.queryByRole('link',{name:'历史回测'})).toBeNull();
  expect(screen.getByRole('link',{name:'AI 分析回测'})).toHaveAttribute('href','/backtest?mode=analysis');
  fireEvent.click(screen.getByRole('button',{name:'组合条件'}));
  fireEvent.click(screen.getByRole('button',{name:'添加条件组'}));
  expect(screen.getByText('条件组 2')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'回测记录'}));
  expect(await screen.findByText('暂无回测记录')).toBeInTheDocument();
  fireEvent.click(screen.getByText('← 返回实验室'));
  expect(screen.getByText('条件组 2')).toBeInTheDocument();
});

it('keeps legacy links pointing to saved runs',async()=>{
  render(<MemoryRouter initialEntries={['/backtest?mode=historical']}><Workspace/></MemoryRouter>);
  expect(await screen.findByText('暂无回测记录')).toBeInTheDocument();
});
