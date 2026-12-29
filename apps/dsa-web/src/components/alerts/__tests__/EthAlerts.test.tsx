import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ethAlerts, type Monitor, type Plan } from '../../../api/ethAlerts';
import EthAlerts from '../EthAlerts';
import { EthPositions } from '../EthPositions';

const plan: Plan = { enabled:true, rule:'规则B1', confirm:'direct', hours:24, stop:5, target:0, days:30, size:50, fee:.15, trail:0, activate:0 };
const info: Monitor = {
  active:true, feishu:true, state:{checked:123}, trades:[], rules:['规则B1'],
  settings:{enabled:true, brief:true,time:'08:05',signals:true,trades:true,watch:['规则B1'],plans:{A:plan}},
  stats:{A:{count:0,win:null,profit:0,drawdown:0}},
};
it('previews changes without saving and persists only on submit', async () => {
  vi.spyOn(ethAlerts,'read').mockResolvedValue(info);
  const preview = vi.spyOn(ethAlerts,'preview').mockResolvedValue('模拟预览');
  const save = vi.spyOn(ethAlerts,'save').mockResolvedValue(info);
  render(<EthAlerts/>);
  fireEvent.change(await screen.findByLabelText('简报时间'), {target:{value:'09:10'}});
  fireEvent.click(screen.getByText('测试规则'));
  expect(await screen.findByText(/模拟预览/)).toBeInTheDocument();
  expect(preview).toHaveBeenCalledWith({...info.settings,time:'09:10'});
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('保存配置'));
  expect(await screen.findByText('设置已保存')).toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({...info.settings,time:'09:10'});
});
it('shows open positions and net performance with costs', () => {
  const trade = {name:'A', entry:100, stop:95, entered:123, due:456, plan};
  render(<EthPositions info={{...info,state:{open:{A:trade}}}} selected="A" select={vi.fn()} price={110}/>);
  expect(screen.getByText('模拟持仓')).toBeInTheDocument();
  expect(screen.getByText(/浮盈 9.67%/)).toBeInTheDocument();
});
