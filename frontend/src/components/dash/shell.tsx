import { useCallback, useEffect, useRef, useState, type ReactNode, type ComponentType } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  ChevronLeft,
  Clock,
  CreditCard,
  Database,
  HelpCircle,
  LayoutDashboard,
  LifeBuoy,
  Lightbulb,
  LogOut,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  X,
  Quote,
  Rocket,
  Search,
  Settings,
  Users,
  Workflow,
} from 'lucide-react';
import { Logo } from '../landing/primitives';
import { useAuth } from '../../lib/auth-context';
import { isAdmin } from '../../lib/rbac';
import { fetchWithAuth } from '../../lib/api-client';
import { fetchActionInbox, useBackoffPolling, type ActionInbox, type ActionKind } from '../../hooks/useConversationIntelligence';

const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  handoff: 'Waiting for you',
  booking: 'Booking request',
  unanswered: 'Unanswered question',
  followup: 'Follow-up',
};

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * "Needs your attention" bell: customers waiting for a person, booking
 * requests, unanswered questions and follow-ups in one queue, with a
 * live badge. Counts are owned by DashShell so the nav badges and this
 * bell always show the same numbers from the same fetch.
 */
function ActionInboxBell({
  inbox,
  error,
  onRefresh,
}: {
  inbox: ActionInbox | null;
  error: boolean;
  onRefresh: () => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const load = onRefresh;

  useEffect(() => {
    if (!open) return;
    load();
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, load]);

  const total = inbox?.total ?? 0;
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        aria-label={total > 0 ? `Needs your attention, ${total} item${total === 1 ? '' : 's'} waiting` : 'Needs your attention'}
        aria-haspopup="true"
        aria-expanded={open}
        title="Needs your attention"
        onClick={() => setOpen((o) => !o)}
        className="relative grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground sm:size-10"
      >
        <Bell className="size-4" />
        {total > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold leading-5 text-primary-foreground">
            {total > 99 ? '99+' : total}
          </span>
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Needs your attention"
          className="absolute right-0 top-12 z-40 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-hairline bg-surface shadow-soft"
        >
          <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
            <p className="text-sm font-semibold">Needs your attention</p>
            <span className="text-xs text-muted-foreground">
              {error && !inbox
                ? 'Could not load'
                : error
                  ? 'Showing last loaded — refresh failed'
                  : !inbox
                    ? 'Loading…'
                    : total > 0
                      ? `${total} waiting for you`
                      : 'All caught up'}
            </span>
          </div>
          {error && !inbox ? (
            <div className="px-4 py-6 text-center">
              <p className="text-sm text-muted-foreground">Could not load what needs your attention.</p>
              <button onClick={load} className="mt-2 text-xs font-semibold text-primary hover:underline">
                Retry
              </button>
            </div>
          ) : !inbox ? (
            <div className="space-y-2 px-4 py-4" aria-label="Loading what needs your attention">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-xl bg-surface-2" />
              ))}
            </div>
          ) : inbox.items.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              All caught up — nothing needs you right now. Customers waiting
              for a person, booking requests, unanswered questions and
              follow-ups will appear here.
            </p>
          ) : (
            <ul className="max-h-[min(24rem,70vh)] overflow-y-auto py-1">
              {inbox.items.map((item) => (
                <li key={item.id}>
                  <button
                    role="menuitem"
                    onClick={() => { setOpen(false); navigate(item.href); }}
                    className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition hover:bg-surface-2"
                  >
                    <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      item.priority === 'high' ? 'bg-primary text-primary-foreground' : 'bg-ember-soft text-foreground'
                    }`}>
                      {ACTION_KIND_LABELS[item.kind]}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{item.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{item.detail}</span>
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(item.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {inbox && inbox.total > inbox.items.length && (
            <p className="border-t border-hairline px-4 py-2 text-center text-[11px] text-muted-foreground">
              Showing {inbox.items.length} of {inbox.total}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

interface DashNavItem {
  to: string;
  label: string;
  /** Short label for the mobile bottom bar, when the full label is long. */
  shortLabel?: string;
  icon: ComponentType<{ className?: string }>;
  exact?: boolean;
  admin?: boolean;
  /**
   * Action-inbox kind whose exact count badges this item. Only set where
   * the kind maps 1:1 onto the destination page — never an estimate.
   */
  badgeKind?: ActionKind;
  badgeText?: (count: number) => string;
}

interface DashNavGroup {
  heading: string;
  items: DashNavItem[];
}

// Grouped by the owner's jobs, in plain words. Routes and admin flags are
// unchanged from the previous flat nav — only grouping, order and labels
// moved, so nobody gains or loses access to a page.
const NAV_GROUPS: DashNavGroup[] = [
  {
    heading: 'Your customers',
    items: [
      { to: '/dashboard', label: 'Home', icon: LayoutDashboard, exact: true },
      {
        to: '/dashboard/leads', label: 'Leads & bookings', shortLabel: 'Leads', icon: Users,
        badgeKind: 'booking',
        badgeText: (n) => `${n} booking request${n === 1 ? '' : 's'} waiting`,
      },
      { to: '/dashboard/conversations', label: 'Chats', icon: MessageSquare },
      {
        to: '/agent', label: 'Chats needing you', icon: Bot,
        badgeKind: 'handoff',
        badgeText: (n) => `${n} customer${n === 1 ? '' : 's'} waiting for you`,
      },
      {
        to: '/dashboard/followups', label: 'Follow-ups', icon: Clock, admin: true,
        badgeKind: 'followup',
        badgeText: (n) => `${n} follow-up${n === 1 ? '' : 's'} due`,
      },
      {
        to: '/dashboard/unanswered', label: "Questions it couldn't answer", icon: HelpCircle, admin: true,
        badgeKind: 'unanswered',
        badgeText: (n) => `${n} unanswered question${n === 1 ? '' : 's'}`,
      },
    ],
  },
  {
    heading: 'Set up',
    items: [
      { to: '/dashboard/widget', label: 'Chat on your website', icon: MessageCircle },
      { to: '/dashboard/knowledge', label: 'Business info', icon: BookOpen },
      { to: '/dashboard/onboarding', label: 'Setup guide', shortLabel: 'Setup', icon: Rocket },
    ],
  },
  {
    heading: 'Results',
    items: [
      { to: '/dashboard/analytics', label: 'Results', icon: BarChart3 },
      { to: '/dashboard/insights', label: 'Usage & insights', icon: Lightbulb, admin: true },
    ],
  },
  {
    heading: 'More tools',
    items: [
      { to: '/dashboard/citations', label: 'Where answers came from', icon: Quote, admin: true },
      { to: '/dashboard/data-sources', label: 'Connect your records', icon: Database },
      { to: '/dashboard/autopilot', label: 'Automatic follow-ups', icon: Workflow, admin: true },
    ],
  },
  {
    heading: 'Account',
    items: [
      { to: '/dashboard/billing', label: 'Billing', icon: CreditCard },
      { to: '/dashboard/settings', label: 'Settings', icon: Settings, admin: true },
    ],
  },
];

const ALL_NAV: DashNavItem[] = NAV_GROUPS.flatMap((g) => g.items);

function isActive(item: DashNavItem, pathname: string) {
  return item.exact ? pathname === item.to : pathname.startsWith(item.to);
}

// Header title for routes that are not sidebar destinations.
const EXTRA_ROUTE_TITLES: Array<[string, string]> = [
  ['/dashboard/executive', 'Executive overview'],
  ['/dashboard/conversations/', 'Conversation'],
  ['/agent', 'Chats needing you'],
];

function routeTitle(pathname: string, nav: DashNavItem[]): string {
  const extra = EXTRA_ROUTE_TITLES.find(([prefix]) => pathname.startsWith(prefix));
  if (extra) return extra[1];
  const match = nav
    .filter((item) => isActive(item, pathname))
    .sort((a, b) => b.to.length - a.to.length)[0];
  return match?.label || 'Home';
}

const SIDEBAR_COLLAPSED_KEY = 'burflow:dash-sidebar-collapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function DashShell({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(readCollapsed);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { user, logout } = useAuth();

  const [billingLoaded, setBillingLoaded] = useState(false);
  const [billing, setBilling] = useState<{
    planId?: string;
    planName?: string;
    conversationsUsed?: number;
    conversationsLimit?: number;
    companyName?: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetchWithAuth('/api/billing/current')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (active) { setBilling(b || null); setBillingLoaded(true); }
      })
      .catch(() => {
        if (active) { setBilling(null); setBillingLoaded(true); }
      });
    return () => {
      active = false;
    };
    // Refetch on navigation: the shell persists across routes, so a
    // mount-only fetch kept showing the old plan/usage after an
    // upgrade completed on the billing page.
  }, [pathname]);

  useEffect(() => { setMoreOpen(false); setMobileSearchOpen(false); }, [pathname]);
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // Private mode / storage disabled: collapse just won't persist.
    }
  }, [collapsed]);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  // One action-inbox fetch feeds the bell and every nav badge, so the
  // numbers can never disagree. No badge is shown until real counts load.
  const [inbox, setInbox] = useState<ActionInbox | null>(null);
  const [inboxError, setInboxError] = useState(false);
  const loadInbox = useCallback(async (): Promise<boolean> => {
    try {
      setInbox(await fetchActionInbox(20));
      setInboxError(false);
      return true;
    } catch {
      setInboxError(true);
      return false;
    }
  }, []);
  useEffect(() => { loadInbox(); }, [loadInbox]);
  useBackoffPolling(loadInbox, 60_000);
  const badgeCount = (item: DashNavItem): number =>
    item.badgeKind && inbox ? inbox.counts[item.badgeKind] : 0;

  const visibleGroups = NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((n) => !n.admin || isAdmin(user)) }))
    .filter((g) => g.items.length > 0);
  const visibleNav = visibleGroups.flatMap((g) => g.items);
  // Mobile bottom bar: the owner's daily four + More. Setup guide stays
  // one tap away while the agent is being set up; Results lives in More.
  const primaryPaths = ['/dashboard', '/dashboard/leads', '/dashboard/conversations', '/dashboard/onboarding'];
  const primaryNav = primaryPaths
    .map((path) => visibleNav.find((n) => n.to === path))
    .filter((n): n is DashNavItem => Boolean(n));
  const overflowGroups = visibleGroups
    .map((g) => ({ ...g, items: g.items.filter((n) => !primaryNav.includes(n)) }))
    .filter((g) => g.items.length > 0);
  const overflowNav = overflowGroups.flatMap((g) => g.items);
  const overflowActive = overflowNav.some((n) => isActive(n, pathname));
  const overflowBadgeTotal = overflowNav.reduce((sum, n) => sum + badgeCount(n), 0);
  const planName = billing?.planName || (billingLoaded ? 'Plan unavailable' : '…');
  const isTopPlan = billing?.planId === 'advanced';
  const usageThisMonth = billing?.conversationsUsed ?? 0;
  const usageLimit = billing?.conversationsLimit ?? 0;
  // 999999 is the backend UNLIMITED sentinel; 0/absent means unknown.
  // Neither is a real denominator — never render "x / 999999" or "0 / 0".
  const usageUnlimited = usageLimit >= 999999;
  const usageKnown = usageLimit > 0;
  const usagePercent = usageKnown && !usageUnlimited
    ? Math.min(Math.round((usageThisMonth / usageLimit) * 100), 100)
    : 0;
  const email = user?.email || '';
  const displayName = user?.name || email.split('@')[0] || 'User';

  const NavLink = ({ item, compact }: { item: DashNavItem; compact?: boolean }) => {
    const active = isActive(item, pathname);
    const badge = badgeCount(item);
    const badgeLabel = badge > 0 && item.badgeText ? item.badgeText(badge) : null;
    return (
      <Link
        to={item.to}
        title={badgeLabel ? `${item.label} — ${badgeLabel}` : item.label}
        aria-label={compact || badgeLabel ? (badgeLabel ? `${item.label}, ${badgeLabel}` : item.label) : undefined}
        aria-current={active ? 'page' : undefined}
        className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          compact ? 'justify-center px-0' : ''
        } ${
          active
            ? 'bg-accent text-accent-foreground shadow-soft'
            : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground'
        }`}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute -left-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-primary"
          />
        )}
        <item.icon className={`size-4 shrink-0 ${active ? 'text-primary' : ''}`} />
        {!compact && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
        {badge > 0 && (
          <span
            aria-hidden="true"
            className={`grid min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold leading-5 text-primary-foreground ${
              compact ? 'absolute -right-0.5 -top-0.5' : ''
            }`}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </Link>
    );
  };

  return (
    <div className="dash-shell flex min-h-screen w-full bg-background text-foreground">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {/* ─── Sidebar (desktop) ─────────────────────────────────── */}
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col border-r border-hairline bg-surface md:flex ${
          collapsed ? 'w-[74px]' : 'w-64'
        } transition-[width] duration-300`}
      >
        <div className="relative flex h-16 items-center px-4">
          {collapsed ? (
            <Link to="/dashboard" className="mx-auto" aria-label="BurFlow home — your dashboard">
              <span className="grid size-9 place-items-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
                B
              </span>
            </Link>
          ) : (
            <Link to="/dashboard" aria-label="BurFlow home — your dashboard">
              <Logo />
            </Link>
          )}
          <button
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
            className={`grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-surface text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              collapsed ? 'absolute -right-[18px] top-4 z-10 shadow-soft' : 'ml-auto'
            }`}
          >
            <ChevronLeft className={`size-4 transition ${collapsed ? 'rotate-180' : ''}`} />
          </button>
        </div>

        <nav aria-label="Dashboard" className="flex-1 overflow-y-auto px-3 py-4">
          {visibleGroups.map((group, gi) => (
            <div
              key={group.heading}
              role="group"
              aria-label={group.heading}
              className={`space-y-1 ${gi > 0 ? 'mt-5' : ''}`}
            >
              {collapsed ? (
                gi > 0 && <div aria-hidden="true" className="mx-2 mb-3 h-px bg-hairline" />
              ) : (
                <p aria-hidden="true" className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                  {group.heading}
                </p>
              )}
              {group.items.map((item) => (
                <NavLink key={item.to} item={item} compact={collapsed} />
              ))}
            </div>
          ))}
        </nav>

        <div className="border-t border-hairline p-3">
          {collapsed ? (
            <Link
              to="/docs"
              aria-label="Help and guides"
              title="Help and guides"
              className="mb-2 grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LifeBuoy className="size-4" />
            </Link>
          ) : (
            <div className="mb-3 flex items-center gap-4 px-1 text-xs font-semibold">
              <Link to="/docs" className="inline-flex items-center gap-1.5 text-muted-foreground transition hover:text-foreground">
                <LifeBuoy className="size-3.5" /> Help &amp; guides
              </Link>
              <Link to="/contact" className="text-muted-foreground transition hover:text-foreground">
                Contact us
              </Link>
            </div>
          )}
          {!collapsed && (
            <div className="mb-3 rounded-xl bg-ember-soft p-3">
              <p className="text-xs font-semibold text-foreground">{planName} plan</p>
              {billing ? (
                <>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${usagePercent}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {usageUnlimited
                      ? `${usageThisMonth} conversations this month · unlimited plan`
                      : usageKnown
                        ? `${usageThisMonth} / ${usageLimit} conversations this month`
                        : `${usageThisMonth} conversations this month`}
                  </p>
                </>
              ) : billingLoaded ? (
                <p className="mt-1.5 text-xs text-muted-foreground">Usage could not be loaded.</p>
              ) : null}
              <Link
                to="/dashboard/billing"
                className="mt-2 inline-flex text-xs font-semibold text-primary hover:underline"
              >
                {isTopPlan ? 'Manage billing →' : billing ? 'Upgrade plan →' : 'View billing →'}
              </Link>
            </div>
          )}
          <div className={`flex items-center gap-2.5 ${collapsed ? 'flex-col' : ''}`}>
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
              {displayName.charAt(0).toUpperCase()}
            </span>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-foreground">{email}</p>
                <p className="text-[11px] text-muted-foreground">{billing ? `${planName} plan` : planName}</p>
              </div>
            )}
            <button
              aria-label="Log out"
              title="Log out"
              onClick={logout}
              className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* ─── Content column ────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-hairline bg-background/85 px-4 backdrop-blur-md sm:h-16 sm:gap-3 md:px-8">
          <div className="md:hidden">
            <Link to="/dashboard" aria-label="BurFlow home — your dashboard">
              <Logo />
            </Link>
          </div>
          <p className="hidden min-w-0 truncate text-sm font-semibold tracking-tight text-foreground sm:block" aria-current="page">
            {routeTitle(pathname, visibleNav)}
          </p>
          <div className="relative ml-auto hidden w-full max-w-sm sm:block">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label="Search chats"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && search.trim()) navigate(`/dashboard/conversations?q=${encodeURIComponent(search.trim())}`); if (e.key === 'Escape') setSearch(''); }}
              placeholder="Search chats…"
              className="h-10 w-full rounded-full border border-hairline bg-surface pl-9 pr-9 text-sm outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <button
            aria-label="Search chats"
            aria-expanded={mobileSearchOpen}
            onClick={() => setMobileSearchOpen((o) => !o)}
            className="ml-auto grid size-11 shrink-0 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground sm:hidden"
          >
            <Search className="size-4" />
          </button>
          <ActionInboxBell inbox={inbox} error={inboxError} onRefresh={loadInbox} />
          <button
            aria-label="Log out"
            onClick={logout}
            className="grid size-9 shrink-0 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
          >
            <LogOut className="size-4" />
          </button>
        </header>
        {mobileSearchOpen && (
          <div className="border-b border-hairline bg-background/95 px-4 py-2.5 backdrop-blur-md sm:hidden">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                aria-label="Search chats"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && search.trim()) navigate(`/dashboard/conversations?q=${encodeURIComponent(search.trim())}`); if (e.key === 'Escape') setSearch(''); }}
                placeholder="Search chats…"
                className="h-11 w-full rounded-full border border-hairline bg-surface pl-9 pr-11 text-base outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className={`dash-main min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-8 md:px-8 md:py-10 ${
            className ? className.replace('p-0', 'p-0') : ''
          }`}
        >
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>

        {/* ─── Mobile bottom nav: 4 primary + More sheet ────────── */}
        {moreOpen && (
          <>
            <button
              aria-label="Close menu"
              onClick={() => setMoreOpen(false)}
              className="fixed inset-0 z-40 bg-black/40 md:hidden"
            />
            <div
              role="dialog"
              aria-modal="false"
              aria-label="All dashboard sections"
              className="fixed inset-x-0 bottom-0 z-50 rounded-t-3xl border-t border-hairline bg-surface px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 shadow-lift md:hidden"
            >
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold">All sections</p>
                <button
                  aria-label="Close menu"
                  onClick={() => setMoreOpen(false)}
                  className="grid size-11 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
                >
                  <X className="size-5" />
                </button>
              </div>
              <div className="max-h-[65dvh] overflow-y-auto pb-2">
                {overflowGroups.map((group) => (
                  <div key={group.heading} role="group" aria-label={group.heading} className="mt-3 first:mt-0">
                    <p aria-hidden="true" className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                      {group.heading}
                    </p>
                    <div className="space-y-1">
                      {group.items.map((item) => {
                        const active = isActive(item, pathname);
                        const badge = badgeCount(item);
                        const badgeLabel = badge > 0 && item.badgeText ? item.badgeText(badge) : null;
                        return (
                          <Link
                            key={item.to}
                            to={item.to}
                            aria-label={badgeLabel ? `${item.label}, ${badgeLabel}` : undefined}
                            aria-current={active ? 'page' : undefined}
                            className={`flex min-h-[48px] items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-medium ${
                              active ? 'bg-accent text-accent-foreground' : 'bg-surface-2/60 text-foreground'
                            }`}
                          >
                            <item.icon className={`size-5 shrink-0 ${active ? 'text-primary' : 'text-muted-foreground'}`} />
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {badge > 0 && (
                              <span aria-hidden="true" className="grid min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold leading-5 text-primary-foreground">
                                {badge > 99 ? '99+' : badge}
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <div className="mt-4 flex items-center gap-5 border-t border-hairline px-1 pt-3 text-sm font-semibold">
                  <Link to="/docs" className="inline-flex min-h-[44px] items-center gap-1.5 text-muted-foreground">
                    <LifeBuoy className="size-4" /> Help &amp; guides
                  </Link>
                  <Link to="/contact" className="inline-flex min-h-[44px] items-center text-muted-foreground">
                    Contact us
                  </Link>
                </div>
              </div>
            </div>
          </>
        )}
        <nav
          aria-label="Dashboard"
          className="sticky bottom-0 z-30 grid grid-cols-5 border-t border-hairline bg-background/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          {primaryNav.map((item) => {
            const active = isActive(item, pathname);
            const badge = badgeCount(item);
            const badgeLabel = badge > 0 && item.badgeText ? item.badgeText(badge) : null;
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-label={badgeLabel ? `${item.label}, ${badgeLabel}` : undefined}
                aria-current={active ? 'page' : undefined}
                className={`relative flex min-h-[56px] min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium ${
                  active ? 'text-primary' : 'text-muted-foreground'
                }`}
              >
                <span className="relative">
                  <item.icon className="size-5 shrink-0" />
                  {badge > 0 && (
                    <span aria-hidden="true" className="absolute -right-3 -top-1.5 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-bold leading-4 text-primary-foreground">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                <span className="max-w-full truncate">{item.shortLabel || item.label}</span>
              </Link>
            );
          })}
          <button
            aria-label={overflowBadgeTotal > 0 ? `More dashboard sections, ${overflowBadgeTotal} item${overflowBadgeTotal === 1 ? '' : 's'} need your attention` : 'More dashboard sections'}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((o) => !o)}
            className={`relative flex min-h-[56px] min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium ${
              overflowActive || moreOpen ? 'text-primary' : 'text-muted-foreground'
            }`}
          >
            <span className="relative">
              <MoreHorizontal className="size-5 shrink-0" />
              {overflowBadgeTotal > 0 && (
                <span aria-hidden="true" className="absolute -right-3 -top-1.5 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-bold leading-4 text-primary-foreground">
                  {overflowBadgeTotal > 99 ? '99+' : overflowBadgeTotal}
                </span>
              )}
            </span>
            <span className="max-w-full truncate">More</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
