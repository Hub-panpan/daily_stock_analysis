import React, { useState } from 'react';
import { Gem, Blocks, RefreshCw, Layers, Activity, BarChart3, Bell, CalendarDays, ExternalLink, BriefcaseBusiness, Database, Gauge, Home, LogOut, MessageSquareQuote, PanelLeftClose, PanelLeftOpen, Search, Settings2 } from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useAgentChatStore } from '../../stores/agentChatStore';
import { useUiLanguage } from '../../contexts/UiLanguageContext';
import type { UiTextKey } from '../../i18n/uiText';
import { cn } from '../../utils/cn';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { StatusDot } from '../common/StatusDot';
import { Tooltip } from '../common/Tooltip';
import { UiLanguageToggle } from '../i18n/UiLanguageToggle';
import { ThemeToggle } from '../theme/ThemeToggle';

type SidebarNavProps = {
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onNavigate?: () => void;
  variant?: 'default' | 'rail';
};

type NavItem = {
  key: string;
  labelKey: UiTextKey;
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
  external?: boolean;
  badge?: 'completion';
};

type NavGroup = {
  key: 'research' | 'portfolio' | 'system';
  labelKey: UiTextKey;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    key: 'research',
    labelKey: 'layout.navGroup.research',
    items: [
      { key: 'home', labelKey: 'layout.nav.home', to: '/', icon: Home, exact: true },
      { key: 'daily-review', labelKey: 'layout.nav.dailyReview', to: '/daily-review/local', icon: CalendarDays },
      { key: 'vibe-research', labelKey: 'layout.nav.vibeResearch', to: '/daily-review', icon: BarChart3, exact: true },
      { key: 'watchlist', labelKey: 'layout.nav.watchlist', to: '/watchlist', icon: Activity },
      { key: 'indices', labelKey: 'layout.nav.indices', to: '/indices', icon: BarChart3 },
      { key: 'sectors', labelKey: 'layout.nav.sectors', to: '/sectors', icon: Blocks },
      { key: 'rotation', labelKey: 'layout.nav.rotation', to: '/rotation', icon: RefreshCw },
      { key: 'etf', labelKey: 'layout.nav.etf', to: '/etf', icon: Layers },
      { key: 'eth', labelKey: 'layout.nav.eth', to: '/eth', icon: Gem },
      { key: 'rule-screening', labelKey: 'layout.nav.ruleScreening', to: '/screening', icon: Search, exact: true },
      { key: 'strategy-screening', labelKey: 'layout.nav.strategyScreening', to: '/screening/strategy', icon: Search },
      { key: 'chat', labelKey: 'layout.nav.chat', to: '/chat', icon: MessageSquareQuote, badge: 'completion' },
    ],
  },
  {
    key: 'portfolio',
    labelKey: 'layout.navGroup.portfolio',
    items: [
      { key: 'portfolio', labelKey: 'layout.nav.portfolio', to: '/portfolio', icon: BriefcaseBusiness },
      { key: 'decision-signals', labelKey: 'layout.nav.decisionSignals', to: '/decision-signals', icon: Activity },
      { key: 'backtest', labelKey: 'layout.nav.backtest', to: '/backtest', icon: BarChart3 },
      { key: 'alerts', labelKey: 'layout.nav.alerts', to: '/alerts', icon: Bell },
    ],
  },
  {
    key: 'system',
    labelKey: 'layout.navGroup.system',
    items: [
      { key: 'data', labelKey: 'layout.nav.dataCenter', to: '/data', icon: Database },
      { key: 'usage', labelKey: 'layout.nav.usage', to: '/usage', icon: Gauge },
      { key: 'jzzglod', labelKey: 'layout.nav.jzzglod', to: '/jzzglod', icon: ExternalLink },
      { key: 'etf-monitor', labelKey: 'layout.nav.etfMonitor', to: '/etf-monitor', icon: Activity },
      { key: 'external-links', labelKey: 'layout.nav.externalLinks', to: 'https://www.jzzglod.site/etf-whale.html', icon: ExternalLink, external: true },
      { key: 'settings', labelKey: 'layout.nav.settings', to: '/settings', icon: Settings2 },
    ],
  },
];

export const SidebarNav: React.FC<SidebarNavProps> = ({ collapsed = false, onToggleCollapsed, onNavigate, variant = 'default' }) => {
  const { authEnabled, logout } = useAuth();
  const location = useLocation();
  const { t } = useUiLanguage();
  const completionBadge = useAgentChatStore((state) => state.completionBadge);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const isRail = variant === 'rail';
  const itemBaseClass = cn(
    'group relative flex h-[var(--nav-item-height)] w-full lg:h-9 items-center overflow-hidden rounded-lg border border-transparent text-sm leading-none text-secondary-text transition-all',
    collapsed
      ? 'justify-center px-0'
      : isRail
        ? 'justify-start gap-2.5 px-2'
        : 'gap-3 px-[var(--nav-item-padding-x)]'
  );
  const itemInteractiveClass = cn(
    itemBaseClass,
    'hover:bg-[var(--nav-hover-bg)] hover:text-foreground'
  );
  const itemActiveClass = 'border-[var(--nav-active-border)] bg-[var(--nav-active-bg)] font-medium text-[hsl(var(--primary))]';
  const itemIconClass = cn(isRail ? 'h-[18px] w-[18px]' : 'h-5 w-5', 'shrink-0');
  const itemLabelClass = 'truncate text-left';
  const toggleLabel = t(collapsed ? 'layout.expandSidebar' : 'layout.collapseSidebar');

  return (
    <div className={cn('flex min-h-0 w-full flex-col', isRail ? '' : 'h-full')}>
      <div className={cn('flex shrink-0 items-center gap-1', isRail && 'mb-4', collapsed ? 'justify-center' : 'justify-between')}>
        {(!collapsed || !onToggleCollapsed) && (
          <NavLink
            to="/"
            end
            onClick={onNavigate}
            aria-label={t('layout.logoHome')}
            title={t('layout.logoHome')}
            className={cn(
              'group flex shrink-0 items-center rounded-xl outline-none transition-colors hover:bg-[var(--nav-hover-bg)] focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              isRail ? 'min-w-0 gap-2 px-1' : 'mb-4 gap-2 px-1',
              collapsed ? 'justify-center' : ''
            )}
          >
            <img
              src="/panda-logo.svg"
              alt={collapsed ? 'DSA' : ''}
              className={cn(
                'shrink-0 transition-transform duration-150 group-hover:scale-[1.04] group-active:scale-[0.98]',
                isRail ? 'h-9 w-9' : 'h-10 w-10',
              )}
            />
            {!collapsed ? (
              <p className={cn('min-w-0 truncate font-semibold text-foreground', isRail ? 'text-[0.95rem] leading-none' : 'text-sm')}>DSA</p>
            ) : null}
          </NavLink>
        )}
        {onToggleCollapsed && (
          <Tooltip content={toggleLabel}>
            <button
              type="button"
              aria-label={toggleLabel}
              aria-expanded={!collapsed}
              aria-controls="desktop-sidebar-navigation"
              onClick={onToggleCollapsed}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-secondary-text hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]"
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" aria-hidden="true" /> : <PanelLeftClose className="h-4 w-4" aria-hidden="true" />}
            </button>
          </Tooltip>
        )}
      </div>

      <nav id={onToggleCollapsed ? 'desktop-sidebar-navigation' : undefined} className={cn('flex flex-col gap-0.5 lg:gap-px', isRail ? 'min-h-0 overflow-y-auto' : 'flex-1')} aria-label={t('layout.mainNav')}>
        {NAV_GROUPS.map((group, groupIndex) => (
          <React.Fragment key={group.key}>
            {!collapsed && !isRail ? (
              <p
                className={cn(
                  'select-none px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-text/75',
                  groupIndex > 0 ? 'pt-1' : 'pt-0.5',
                )}
              >
                {t(group.labelKey)}
              </p>
            ) : groupIndex > 0 ? (
              <div className="my-0.5 border-t border-border/40" aria-hidden="true" />
            ) : null}
            {group.items.map(({ key, labelKey, to, icon: Icon, exact, badge, external }) => {
              const label = t(labelKey);
              const link = external ? (
                <a key={key} href={to} target="_blank" rel="noopener noreferrer" onClick={onNavigate}
                  aria-label={label} className={cn(itemInteractiveClass, 'shrink-0')}>
                  <Icon className={itemIconClass} aria-hidden="true" />
                  {!collapsed && <span className={itemLabelClass}>{label}</span>}
                </a>
              ) : (
                <NavLink
                  key={key}
                  to={to}
                  end={exact}
                  onClick={onNavigate}
                  aria-label={label}
                  className={({ isActive }) =>
                    cn(
                      itemInteractiveClass,
                      'shrink-0',
                      isActive ? itemActiveClass : ''
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <Icon className={cn(itemIconClass, isActive ? 'text-[var(--nav-icon-active)]' : 'text-current')} />
                      {!collapsed ? <span className={itemLabelClass}>{label}</span> : null}
                      {badge === 'completion' && completionBadge ? (
                        <StatusDot
                          tone="info"
                          data-testid="chat-completion-badge"
                          className={cn(
                            'absolute right-3 border-2 border-background shadow-[0_0_10px_var(--nav-indicator-shadow)]',
                            collapsed ? 'right-2 top-2' : ''
                          )}
                          aria-label={t('layout.newChatMessage')}
                        />
                      ) : null}
                    </>
                  )}
                </NavLink>
              );
              return collapsed
                ? <Tooltip key={key} content={label} className="w-full shrink-0">{link}</Tooltip>
                : link;
            })}
          </React.Fragment>
        ))}

      </nav>

      <div className="mt-1 flex shrink-0 flex-col gap-0.5">
        <ThemeToggle
          variant={isRail ? 'rail' : 'nav'}
          collapsed={collapsed}
          wrapperClassName="w-full"
          triggerClassName={itemInteractiveClass}
          triggerActiveClassName={itemActiveClass}
          iconClassName={itemIconClass}
          labelClassName={itemLabelClass}
        />
        <UiLanguageToggle
          variant={isRail ? 'rail' : 'nav'}
          collapsed={collapsed}
          wrapperClassName="w-full"
          triggerClassName={itemInteractiveClass}
          triggerActiveClassName={itemActiveClass}
          iconClassName={itemIconClass}
          labelClassName={itemLabelClass}
        />
      </div>

      {authEnabled ? (
        <button
          type="button"
          onClick={() => setShowLogoutConfirm(true)}
          aria-label={t('layout.logout')}
          className={cn(
            itemInteractiveClass,
            'shrink-0',
            isRail ? 'mt-1.5' : 'mt-5'
          )}
        >
          <LogOut className={itemIconClass} />
          {!collapsed ? <span className={itemLabelClass}>{t('layout.logout')}</span> : null}
        </button>
      ) : null}

      <ConfirmDialog
        isOpen={showLogoutConfirm}
        title={t('layout.logoutTitle')}
        message={t(/^\/settings\/?$/.test(location.pathname) ? 'layout.logoutSettingsMessage' : 'layout.logoutMessage')}
        confirmText={t('layout.logoutConfirm')}
        cancelText={t('common.cancel')}
        isDanger
        onConfirm={() => {
          setShowLogoutConfirm(false);
          onNavigate?.();
          void logout();
        }}
        onCancel={() => setShowLogoutConfirm(false)}
      />
    </div>
  );
};
