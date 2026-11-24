import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import RuleScreeningPage from './RuleScreeningPage';

const StockScreeningPage = lazy(() => import('./StockScreeningPage'));

export default function ScreeningWorkspacePage() {
  const [params] = useSearchParams();
  const strategy = params.get('mode') === 'strategy';
  return <>
    <nav aria-label="选股模式" className="flex gap-2 px-2 py-3">
      <Link to="/screening" aria-current={strategy ? undefined : 'page'}
        className={`rounded-md border px-3 py-1.5 text-sm ${strategy ? 'border-border text-secondary-text' : 'border-cyan bg-hover font-semibold'}`}>战法选股</Link>
      <Link to="/screening?mode=strategy" aria-current={strategy ? 'page' : undefined}
        className={`rounded-md border px-3 py-1.5 text-sm ${strategy ? 'border-cyan bg-hover font-semibold' : 'border-border text-secondary-text'}`}>策略选股</Link>
    </nav>
    {strategy ? <Suspense fallback={<p className="px-3 text-sm text-secondary-text">正在加载策略选股…</p>}><StockScreeningPage /></Suspense> : <RuleScreeningPage />}
  </>;
}
