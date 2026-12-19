import { type ExitConfig, fields, secondary, joins, triggers, lines, reductions, type SellGroup, type GroupJoins, sellGroupOptions, pct, replace, remove } from './exitRules';

export function Choice<T extends string>({ value, items, change, label }: { value: T; items: Record<T, string>; change: (value: T) => void; label: string }) {
  return <label className="grid gap-1">{label}<select aria-label={label} className={fields} value={value} onChange={e => change(e.target.value as T)}>
    {(Object.keys(items) as T[]).map(key => <option key={key} value={key}>{items[key]}</option>)}
  </select></label>;
}
export function Num({ value, label, change, min = 0, max = 100, increment = 0.1 }: {
  value: number | null; label: string; change: (value: number | null) => void; min?: number; max?: number; increment?: number;
}) {
  return <label className="grid gap-1">{label}<input aria-label={label} className={`${fields} w-32`} type="number" min={min} max={max} step={increment} value={value ?? ''} onChange={e => change(e.target.value === '' ? null : e.target.valueAsNumber)} /></label>;
}

function SellGroupSettings({ group, change }: { group?: number; change: (group: number) => void }) {
  return <Choice label="所属条件组" items={sellGroupOptions} value={String(group ?? 0) as SellGroup}
    change={value => change(Number(value))} />;
}

function SellGroupJoins({ used, joinsByGroup, change }: { used: (number | undefined)[]; joinsByGroup?: GroupJoins; change: (joins: GroupJoins) => void }) {
  const groups = [...new Set(used.filter(group => group))].sort();
  if (!groups.length) return null;
  return <div className="flex flex-wrap gap-2">{groups.map(group => {
    const key = String(group) as SellGroup;
    return <Choice key={key} label={`${sellGroupOptions[key]}组内关系`} value={joinsByGroup?.[key] ?? 'all'}
      items={joins} change={join => change({ ...joinsByGroup, [key]: join })} />;
  })}</div>;
}

export function ExitSettings({ config, update, execution }: {
  config: ExitConfig; update: (patch: Partial<ExitConfig>) => void; execution?: React.ReactNode;
}) {
  const groupStops = !!execution || config.stop_lines.length + Number(config.stop_loss != null) > 1;
  const groupSales = !!execution || config.reductions.length > 1;
  return <div className={execution ? "space-y-3" : "lab-sales"}>
    {execution && <div className="flex flex-wrap gap-3">
      <Choice label="触发模式" value={config.trigger} items={triggers} change={trigger => update({ trigger })} />
      {execution}
    </div>}
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      {execution && <legend className="px-1 font-medium">止损</legend>}
      <div className="flex flex-wrap gap-3">
        {!execution ? <div className="lab-row">
          <label><input type="checkbox" checked={config.stop_loss != null} onChange={e=>update({stop_loss:e.target.checked?5:null})}/> 固定止损</label>
          <span>相对买价</span><input aria-label="相对买价" type="number" step="0.1" min="-99.9" max="-0.1" disabled={config.stop_loss==null}
            required value={config.stop_loss ? -config.stop_loss : ''} onChange={e=>update({stop_loss:Math.abs(Number(e.target.value))})}/> %
        </div> : <Num label="固定止损 (%)" value={config.stop_loss} min={0.1} max={99.9} change={stop_loss => update({ stop_loss })} />}
        {groupStops && config.stop_loss != null && <SellGroupSettings group={config.stop_loss_group} change={stop_loss_group => update({ stop_loss_group })} />}
        {groupStops && <Choice label="止损整体关系" value={config.stop_join} items={joins} change={stop_join => update({ stop_join })} />}
      </div>
      {config.stop_lines.map((value, i) => <div key={i} className="flex flex-wrap items-end gap-2">
        <Choice label="止损参考线" value={value.line} items={lines}
          change={line => update({ stop_lines: replace(config.stop_lines, i, { ...value, line }) })} />
        {value.line === 'ma' && <Num label="均线周期（日 K）" min={2} max={250} increment={1} value={value.ma_period ?? 20}
          change={ma_period => update({ stop_lines: replace(config.stop_lines, i, { ...value, ma_period: ma_period ?? 20 }) })} />}
        {groupStops && <SellGroupSettings group={value.group} change={group => update({ stop_lines: replace(config.stop_lines, i, { ...value, group }) })} />}
        <Num label="跌破幅度 (%)" max={99.9} value={value.below}
          change={below => update({ stop_lines: replace(config.stop_lines, i, { ...value, below: below ?? 0 }) })} />
        <button type="button" className={secondary} onClick={() => update({ stop_lines: remove(config.stop_lines, i) })}>移除</button>
      </div>)}
      <button type="button" className={secondary} disabled={config.stop_lines.length >= 5}
        onClick={() => update({ stop_lines: [...config.stop_lines, { line: 'white', below: 0 }] })}>添加线位止损</button>
      <SellGroupJoins used={!groupStops ? [] : [config.stop_loss != null ? config.stop_loss_group : undefined, ...config.stop_lines.map(item => item.group)]}
        joinsByGroup={config.stop_groups} change={stop_groups => update({ stop_groups })} />
    </fieldset>
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      {execution ? <legend className="px-1 font-medium">分批止盈</legend> :
        <div className="lab-row"><label><input type="checkbox" checked={!!config.take_profit.length}
          onChange={e=>update({take_profit:e.target.checked?[{gain:10,portion:50}]:[]})} /> 止盈</label>
          <button className="ml-auto" type="button" disabled={config.take_profit.length>=10}
            onClick={()=>update({take_profit:[...config.take_profit,{gain:(config.take_profit.at(-1)?.gain??0)+10,portion:50}]})}>加一档</button></div>}
      {config.take_profit.map((value, i) => <div key={i} className="flex flex-wrap items-end gap-2">
        {!execution ? <div className="lab-row">涨
          <input aria-label="止盈涨幅 (%)" type="number" min="0.1" max="1000" step="0.1" value={value.gain || ''}
            required onChange={e=>update({take_profit:replace(config.take_profit,i,{...value,gain:Number(e.target.value)})})}/> % 卖
          <input aria-label="卖出比例 (%)" type="number" min="0.1" max="100" step="0.1" value={value.portion || ''}
            required onChange={e=>update({take_profit:replace(config.take_profit,i,{...value,portion:Number(e.target.value)})})}/> %仓
        </div> : <><Num label="止盈涨幅 (%)" min={0.1} max={1000} value={value.gain}
          change={gain => update({ take_profit: replace(config.take_profit, i, { ...value, gain: gain ?? 0 }) })} />
        <Num label="卖出比例 (%)" min={0.1} value={value.portion}
          change={portion => update({ take_profit: replace(config.take_profit, i, { ...value, portion: portion ?? 0 }) })} /></>}
        <button type="button" className={secondary} onClick={() => update({ take_profit: remove(config.take_profit, i) })}>移除</button>
      </div>)}
      {!!config.take_profit.length && <p className="text-xs text-secondary-text">已规划卖出 {pct(config.take_profit.reduce((total, target) => total + target.portion, 0))}。各档按涨幅从低到高执行。</p>}
      {execution && <button type="button" className={secondary} disabled={config.take_profit.length >= 10} onClick={() => update({
        take_profit: [...config.take_profit, { gain: (config.take_profit.at(-1)?.gain ?? 0) + 10, portion: 50 }],
      })}>添加止盈档位</button>}
    </fieldset>
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 font-medium">清仓 / 减仓</legend>
      {groupSales && <div className="flex gap-2"><Choice label="同阶段减仓条件关系" value={config.reduction_join} items={joins} change={reduction_join => update({ reduction_join })} /></div>}
      {config.reductions.map((value, i) => {
        const set = (change: Partial<typeof value>) => update({ reductions: replace(config.reductions, i, { ...value, ...change }) });
        return <div key={i} className="flex flex-wrap items-end gap-2">
          <Choice label="退出条件" value={value.kind} items={reductions} change={kind => set({ kind })} />
          <Choice label="适用阶段" value={value.after_profit ? 'after' : 'all'} items={{ all: '全程', after: '仅止盈后' }} change={stage => set({ after_profit: stage === 'after' })} />
          <Choice label="执行动作" value={value.portion === 100 ? 'close' : 'reduce'} items={{ close: '清仓', reduce: '减仓' }}
            change={action => set({ portion: action === 'close' ? 100 : 50 })} />
          {value.portion !== 100 && <Num label="减仓比例 (%)" value={value.portion} min={0.1} max={99.9}
            change={portion => set({ portion: portion ?? 0 })} />}
          {value.kind === 'ma' && <Num label="均线周期（日 K）" min={2} max={250} increment={1} value={value.ma_period ?? 20}
            change={ma_period => set({ ma_period: ma_period ?? 20 })} />}
          {value.kind in lines && <Num label="跌破幅度 (%)" max={99.9} value={value.below ?? 0} change={below => set({ below: below ?? 0 })} />}
          {groupSales && <SellGroupSettings group={value.group} change={group => set({ group })} />}
          {value.kind === 'drawdown' && <Num label="回撤 (%)" min={0.1} max={99.9} value={value.drawdown} change={drawdown => set({ drawdown: drawdown ?? 0 })} />}
          <button type="button" className={secondary} onClick={() => update({ reductions: remove(config.reductions, i) })}>移除</button>
        </div>;
      })}
      <button type="button" className={secondary} disabled={config.reductions.length >= 12}
        onClick={() => update({ reductions: [...config.reductions, { kind: 'didi', portion: 50, after_profit: false, drawdown: 5 }] })}>{execution ? '添加退出条件' : '＋ 添加卖出条件'}</button>
      <SellGroupJoins used={!groupSales ? [] : config.reductions.map(item => item.group)} joinsByGroup={config.reduction_groups}
        change={reduction_groups => update({ reduction_groups })} />
    </fieldset>
    {execution && <><p className="text-xs text-secondary-text">同日顺序：止损 → 全程清仓与减仓 → 已止盈后的清仓与减仓 → 分批止盈 → 符合条件的止盈后退出 → 持有上限 → 期末强平。</p>
    <p className="text-xs text-secondary-text">固定止损、止盈和线位规则使用所选触发模式。滴滴、S1、砖色和盈转亏按收盘确认。减仓条件在各自适用阶段内组合。</p></>}
  </div>;
}
