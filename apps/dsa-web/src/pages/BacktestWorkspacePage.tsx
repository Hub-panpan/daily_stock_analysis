import { lazy, Suspense } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';

const AnalysisBacktest = lazy(() => import('./BacktestPage'));
const RuleBacktest = lazy(() => import('./RuleBacktestPage'));
const modes = [
  { id: 'rules', label: '战法实验室', to: '/backtest', Page: RuleBacktest },
  { id: 'analysis', label: 'AI 分析回测', to: '/backtest?mode=analysis', Page: AnalysisBacktest },
];

export default function BacktestWorkspacePage() {
  const [params] = useSearchParams();
  if (params.get('mode') === 'historical') return <Navigate replace to="/backtest?mode=rules&view=records" />;
  const mode = modes.find(item => item.id === params.get('mode')) ?? modes[0];
  return <>
    <nav aria-label="回测模式" className="flex flex-wrap gap-2 px-2 py-3">
      {modes.map(item => <Link key={item.id} to={item.to} aria-current={mode === item ? 'page' : undefined}
        className={`rounded-md border px-3 py-1.5 text-sm ${mode === item ? 'selection-control font-semibold' : 'border-border'}`}>{item.label}</Link>)}
    </nav>
    <Suspense fallback={<p className="px-3 text-sm">正在加载回测…</p>}><mode.Page /></Suspense>
  </>;
}
