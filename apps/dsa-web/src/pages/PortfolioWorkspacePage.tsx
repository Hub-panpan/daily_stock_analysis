import { lazy, Suspense, useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

const Overview = lazy(() => import('./PortfolioPage'));
const TradeReview = lazy(() => import('./PortfolioReviewPage'));

export default function PortfolioWorkspacePage() {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const review = params.get('mode') === 'review';

  useEffect(() => {
    if (review || !hash) return;
    const target = hash.slice(1);
    const scroll = () => {
      const element = document.getElementById(target);
      element?.scrollIntoView({ block: 'center' });
      return Boolean(element);
    };
    if (scroll()) return;
    const observer = new MutationObserver(() => { if (scroll()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [hash, review]);

  return <>
    {!review && <nav aria-label="持仓模式" className="flex gap-2 px-2 py-3">
      <Link to="/portfolio" aria-current={review ? undefined : 'page'} className={`rounded-md border px-3 py-1.5 text-sm ${review ? 'border-border' : 'border-cyan bg-hover font-semibold'}`}>持仓总览</Link>
      <Link to="/portfolio?mode=review" aria-current={review ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 text-sm ${review ? 'border-cyan bg-hover font-semibold' : 'border-border'}`}>交易复盘</Link>
    </nav>}
    <Suspense fallback={<p className="px-3 text-sm">加载持仓数据…</p>}>{review ? <TradeReview /> : <Overview />}</Suspense>
  </>;
}
