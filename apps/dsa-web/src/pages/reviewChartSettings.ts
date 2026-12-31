import { useEffect, useState } from 'react';

const defaults = {
  left: 142, right: 300, collapsed: false,
  trend: true, trades: true, cost: true, strategy: false, ma: false,
  kdj: true, brick: true, volume: false, macd: false,
};
export const toggles = {
  trend: '多空线', trades: '买卖点', cost: '摊薄成本线', strategy: '战法标记', ma: '均线',
  kdj: 'KDJ', brick: '砖形图', volume: '成交量', macd: 'MACD',
};
const storageKey = 'portfolio.review.chart.v1';
function readSettings() {
  const settings = { ...defaults };
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const key of Object.keys(settings) as (keyof typeof settings)[]) {
      if (key === 'left' || key === 'right') {
        if (Number.isFinite(value[key])) settings[key] = value[key];
      } else if (typeof value[key] === 'boolean') settings[key] = value[key];
    }
  } catch { return settings; }
  return settings;
}
export function useReviewSettings() {
  const [settings, set] = useState(readSettings);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); }
    catch { /* Private browsing can disable storage. */ }
  }, [settings]);
  function resize(side: 'left' | 'right', width: number) {
    const limits = side === 'left' ? [128, 230] : [260, 420];
    set(prev => ({...prev, [side]: Math.min(limits[1], Math.max(limits[0], width))}));
  }
  function handle(side: 'left' | 'right') {
    const direction = side === 'left' ? 1 : -1;
    return {
      onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const bounds = e.currentTarget.parentElement!.getBoundingClientRect();
        resize(side, direction * (e.clientX - bounds[side]));
      },
      onKeyDown(e: React.KeyboardEvent) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          resize(side, settings[side] + direction * (e.key === 'ArrowRight' ? 10 : -10));
        }
      },
      onDoubleClick() { resize(side, defaults[side]); },
    };
  }
  return { settings, set, handle };
}
