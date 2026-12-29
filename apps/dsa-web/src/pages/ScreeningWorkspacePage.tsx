import { lazy, Suspense } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import RuleScreeningPage from './RuleScreeningPage';

const StockScreeningPage = lazy(() => import('./StockScreeningPage'));

export default function ScreeningWorkspacePage() {
  const [params] = useSearchParams();
  const location = useLocation();
  if (location.pathname === '/screening' && params.get('mode') === 'strategy') {
    return <Navigate to="/screening/strategy" replace />;
  }
  return location.pathname === '/screening/strategy'
    ? <Suspense fallback={<p className="px-3 text-sm text-secondary-text">正在加载策略选股…</p>}><StockScreeningPage /></Suspense>
    : <RuleScreeningPage />;
}
