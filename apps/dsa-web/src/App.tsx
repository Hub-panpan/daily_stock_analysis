import type React from 'react';
import { lazy, useEffect, useMemo } from 'react';
import {
  Navigate,
  createBrowserRouter,
  useLocation,
  RouterProvider,
} from 'react-router-dom';
import { ApiErrorAlert, Shell } from './components/common';
import {
  PageLoadingFallback,
  RouteOutletBoundary,
  StandaloneRouteBoundary,
} from './components/layout/RouteBoundary';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { UiLanguageProvider, useUiLanguage } from './contexts/UiLanguageContext';
import { useAgentChatStore } from './stores/agentChatStore';
import { resolveLoginRedirect } from './utils/loginRedirect';
import './App.css';

const DailyReviewPage = lazy(() => import("./pages/DailyReviewPage"));
const WatchlistPage = lazy(() => import("./pages/WatchlistPage"));
const EthPage = lazy(() => import('./pages/EthPage'));
const EtfBoardPage = lazy(() => import('./pages/EtfBoardPage'));
const IndexBoardPage = lazy(() => import('./pages/IndexBoardPage'));
const SectorsPage = lazy(() => import('./pages/SectorsPage'));
const RotationPage = lazy(() => import('./pages/RotationPage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const BacktestPage = lazy(() => import('./pages/BacktestWorkspacePage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const PortfolioPage = lazy(() => import('./pages/PortfolioWorkspacePage'));
const DecisionSignalsPage = lazy(() => import('./pages/DecisionSignalsPage'));
const AlertsPage = lazy(() => import('./pages/AlertsPage'));
const TokenUsagePage = lazy(() => import('./pages/TokenUsagePage'));
const ScreeningWorkspacePage = lazy(() => import('./pages/ScreeningWorkspacePage'));
const DataCenterPage = lazy(() => import('./pages/DataCenterPage'));

const AppContent: React.FC = () => {
  const location = useLocation();
  const { authEnabled, loggedIn, isLoading, loadError, refreshStatus } = useAuth();
  const { t } = useUiLanguage();

  useEffect(() => {
    useAgentChatStore.getState().setCurrentRoute(location.pathname);
  }, [location.pathname]);

  if (isLoading) {
    return <PageLoadingFallback />;
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-base px-4">
        <div className="w-full max-w-lg">
          <ApiErrorAlert error={loadError} />
        </div>
        <button
          type="button"
          className="btn-primary"
          onClick={() => void refreshStatus()}
        >
          {t('common.retry')}
        </button>
      </div>
    );
  }

  if (authEnabled && !loggedIn) {
    if (location.pathname === '/login') {
      return (
        <StandaloneRouteBoundary>
          <LoginPage />
        </StandaloneRouteBoundary>
      );
    }
    const redirect = encodeURIComponent(location.pathname + location.search + location.hash);
    return <Navigate to={`/login?redirect=${redirect}`} replace />;
  }

  if (location.pathname === '/login') {
    // Auth refresh may render this boundary before LoginPage's submit resolves.
    // Both paths must choose the same validated destination.
    const redirect = resolveLoginRedirect(new URLSearchParams(location.search).get('redirect'));
    return <Navigate to={redirect} replace />;
  }

  return (
    <Shell>
      <RouteOutletBoundary />
    </Shell>
  );
};

function EmbeddedSite({ url, title }: { url: string; title: string }) {
  return (
    <div className="flex h-[calc(100dvh-5rem)] min-h-0 w-full flex-col gap-2 lg:h-[calc(100dvh-2rem)]">
      <a href={url} target="_blank" rel="noopener noreferrer" className="self-end text-sm text-primary hover:underline">
        新标签页打开
      </a>
      <iframe src={url} title={title} className="min-h-0 w-full flex-1 rounded-lg border border-subtle" />
    </div>
  );
}

const routeChildren = [
  { path: '/', element: <HomePage /> },
  { path: '/jzzglod', element: <EmbeddedSite url="https://www.jzzglod.site/" title="李大霄投资" /> },
  { path: '/etf-monitor', element: <EmbeddedSite url="https://www.jzzglod.site/etf-whale.html" title="ETF监控" /> },
  { path: '/daily-review', element: <DailyReviewPage /> },
  { path: '/daily-review/local', element: <DailyReviewPage localOnly /> },
  { path: '/watchlist', element: <WatchlistPage key="watchlist" /> },
  { path: '/diagnose', element: <WatchlistPage key="diagnosis" diagnosis /> },
  { path: '/eth', element: <EthPage /> },
  { path: '/etf', element: <EtfBoardPage /> },
  { path: '/indices', element: <IndexBoardPage /> },
  { path: '/sectors', element: <SectorsPage /> },
  { path: '/rotation', element: <RotationPage /> },
  { path: '/chat', element: <ChatPage /> },
  { path: '/portfolio', element: <PortfolioPage /> },
  { path: '/decision-signals', element: <DecisionSignalsPage /> },
  { path: '/screening', element: <ScreeningWorkspacePage /> },
  { path: '/screening/strategy', element: <ScreeningWorkspacePage /> },
  { path: '/data', element: <DataCenterPage /> },
  { path: '/backtest', element: <BacktestPage /> },
  { path: '/alerts', element: <AlertsPage /> },
  { path: '/usage', element: <TokenUsagePage /> },
  { path: '/settings', element: <SettingsPage /> },
  { path: '*', element: <NotFoundPage /> },
];

const App: React.FC = () => {
  // Construct the data router lazily on first mount. `createBrowserRouter`
  // reads `window.location` at construction time, so for it to honour the
  // current URL (especially under tests that `window.history.pushState(...)`
  // before rendering, and to react when navigating the same module instance
  // across different entry URLs) it must be built inside the React tree, not
  // at module import time.
  const router = useMemo(
    () =>
      createBrowserRouter([
        {
          element: <AppContent />,
          children: routeChildren,
        },
      ]),
    [],
  );

  return (
    <UiLanguageProvider>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </UiLanguageProvider>
  );
};

export default App;
