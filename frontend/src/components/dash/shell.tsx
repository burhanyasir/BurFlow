import { useCallback, useEffect, useId, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type ComponentType } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  CalendarCheck,
  ChevronDown,
  ChevronLeft,
  Clock,
  Crown,
  CreditCard,
  Database,
  HelpCircle,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  Lightbulb,
  LogOut,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  ShoppingBag,
  X,
  Quote,
  Rocket,
  Search,
  Settings,
  UserCog,
  Users,
  Workflow,
} from 'lucide-react';
import { Logo } from '../landing/primitives';
import { useAuth } from '../../lib/auth-context';
import { WorkspaceSwitcher } from '../dashboard/WorkspaceSwitcher';
import { isAdmin } from '../../lib/rbac';
import { fetchWithAuth } from '../../lib/api-client';
import { fetchActionInbox, useBackoffPolling, type ActionInbox, type ActionKind } from '../../hooks/useConversationIntelligence';
import { SingleFlight } from '../../lib/poll-guard-core';
import { useBusinessKind, showsBooking, shouldShowBookingRow, bookingRequestLabel, bookingRequestsLabel, peopleNoun, waitingPeopleBadgeText, inboxTruncatedOlderPhrase, type BusinessKind } from '../../lib/business-kind';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { nextMenuIndex, menuOpenFocusIndex, menuRehomeIndex } from '../../hooks/menuKeyboardCore';
import { progressAttrs } from '../../hooks/progressCore';
import { readOwnerSession } from '../../lib/owner-session-core';

const ACTION_KIND_LABELS: Record<Exclude<ActionKind, 'booking'>, string> = {
  handoff: 'Waiting for you',
  unanswered: 'Unanswered question',
  followup: 'Follow-up',
  order: 'Order request',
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
 * "Needs your attention" bell: customers waiting for a person,
 * unanswered questions and follow-ups in one queue (plus booking
 * requests for appointment businesses only — a store never sees
 * booking items, counts or wording here), with a live badge. Counts
 * are owned by DashShell so the nav badges and this bell always show
 * the same numbers from the same fetch.
 */
function ActionInboxBell({
  inbox,
  error,
  onRefresh,
  bookingVisible,
  kind,
}: {
  inbox: ActionInbox | null;
  error: boolean;
  onRefresh: () => Promise<boolean>;
  bookingVisible: boolean;
  kind: BusinessKind;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Ref on the whole popup panel (header + menu + footer); menuitems
  // are queried inside it at key time.
  const popupRef = useRef<HTMLDivElement>(null);
  // Set when ArrowDown/Up on the closed trigger opens the menu: focus
  // lands on the first/last item once it mounts (APG menu pattern,
  // same as OwnerChoiceMenu). Items are queried at key time because
  // the inbox list refreshes while the menu is open.
  const pendingFocusRef = useRef<'first' | 'last' | null>(null);
  // The menuitem that currently holds focus, tracked by focus capture
  // below. The inbox refreshes while the popup is open (60s polling in
  // DashShell + load() on open); if the focused item was resolved
  // meanwhile it unmounts and focus drops to <body> with the popup
  // still open. The re-home effect after visibleItems uses this to
  // land focus on the item that slid into its slot (or the trigger
  // when nothing is left). `retry` marks the error-state Retry item,
  // which has no inbox id.
  const focusedMenuItemRef = useRef<{ id: string | null; retry: boolean; index: number } | null>(null);
  const menuId = useId().replace(/:/g, '');
  const load = onRefresh;

  useEffect(() => {
    if (!open) return;
    load();
    if (pendingFocusRef.current !== null) {
      const items = popupRef.current
        ? [...popupRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        : [];
      const target = pendingFocusRef.current === 'first' ? items[0] : items[items.length - 1];
      target?.focus();
      pendingFocusRef.current = null;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    // Escape unmounts the focused menu item; without restoring focus
    // to the bell it drops to <body> (WCAG 2.4.3).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, load]);

  // Booking items/counts are appointment-business signals. For a store
  // (or while the kind is still unknown) they are removed entirely, so
  // the badge, aria label and list only ever mention waiting customers
  // and questions.
  const visibleItems = inbox
    ? inbox.items.filter((item) => bookingVisible || item.kind !== 'booking')
    : [];
  const total = inbox
    ? bookingVisible
      ? inbox.total
      : inbox.counts.handoff + inbox.counts.unanswered + inbox.counts.followup + (inbox.counts.order ?? 0)
    : 0;
  // Past the server's bounded lead scan, booking/followup counts
  // cover the newest leads only (hunt0553): the API flags it, and
  // every number below must read as a floor, never exact.
  const truncated = inbox?.truncated === true;

  // APG menu keyboard pattern (menuKeyboardCore, shared with the owner
  // Plan/Status menus): roving tabindex items, trigger ArrowDown/Up
  // opens onto first/last, arrows wrap, Home/End jump, Tab closes and
  // continues from the trigger. role="menu" sits only on the item list
  // (and the one-item Retry menu in the error state) — the header,
  // status line, empty/loading text and "Showing X of Y" footer are
  // plain popup content, because non-menuitem text inside a menu can
  // be skipped in SR menu mode. The status line is role="status" so
  // loading -> waiting/all-caught-up announces while the popup is open.
  // Loading/empty states render no menu, so aria-controls only points
  // at the menu when one exists.
  const hasMenu = (error && !inbox) || visibleItems.length > 0;

  // Focus re-home after a refresh unmounts the focused menuitem.
  // Runs when the navigable set changes (ids + Retry state), not on
  // every render. Only acts when focus really fell to <body>: if the
  // user deliberately moved focus (trigger, or anywhere else) the
  // tracking is dropped and focus is never stolen. Closing clears
  // tracking — item click / Escape / Tab already placed focus.
  const navigableKey = `${error && !inbox ? 'retry' : 'items'}:${visibleItems.map((item) => item.id).join('\n')}`;
  useEffect(() => {
    if (!open) { focusedMenuItemRef.current = null; return; }
    const tracked = focusedMenuItemRef.current;
    if (!tracked) return;
    const stillThere = tracked.retry
      ? error && !inbox
      : visibleItems.some((item) => item.id === tracked.id);
    if (stillThere) {
      // Survived the refresh (maybe reordered): keep the slot fresh so
      // a later removal clamps against the right index.
      tracked.index = tracked.retry
        ? 0
        : visibleItems.findIndex((item) => item.id === tracked.id);
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body) {
      focusedMenuItemRef.current = null;
      return;
    }
    const items = popupRef.current
      ? [...popupRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      : [];
    const next = menuRehomeIndex(tracked.index, items.length);
    if (next !== null && items[next]) {
      // Focus capture re-tracks the newly focused item.
      items[next].focus();
    } else {
      // All caught up: land on the bell, whose label now reads that
      // nothing is waiting; the status line announces it too.
      focusedMenuItemRef.current = null;
      triggerRef.current?.focus();
    }
    // visibleItems/error/inbox are read through navigableKey, which
    // changes exactly when the navigable set does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, navigableKey]);

  const onRootFocusCapture = (e: ReactFocusEvent) => {
    const target = e.target as HTMLElement;
    const item = target.closest?.('[role="menuitem"]') as HTMLElement | null;
    if (item && popupRef.current?.contains(item)) {
      const items = [...popupRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      const id = item.dataset.menuFocusId ?? null;
      focusedMenuItemRef.current = { id, retry: id === null, index: items.indexOf(item) };
    } else if (target === triggerRef.current) {
      focusedMenuItemRef.current = null;
    }
  };

  const onRootKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Tab' && open) {
      // Menu pattern: Tab closes and moves on. Re-home focus to the
      // trigger first (no preventDefault) so the browser tabs onward
      // from there instead of from the unmounting menu item.
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!open) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      // Open even when loading/all-caught-up (Enter/click parity);
      // pending focus only lands when there is an item to land on.
      const navigable = visibleItems.length + (error && !inbox ? 1 : 0);
      pendingFocusRef.current = menuOpenFocusIndex(e.key, -1, navigable) !== null
        ? (e.key === 'ArrowDown' ? 'first' : 'last')
        : null;
      setOpen(true);
      return;
    }
    const items = popupRef.current
      ? [...popupRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      : [];
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    const next = nextMenuIndex(e.key, activeIndex, items.length);
    if (next !== null) {
      e.preventDefault();
      items[next]?.focus();
    }
  };

  return (
    <div ref={rootRef} className="relative shrink-0" onKeyDown={onRootKeyDown} onFocusCapture={onRootFocusCapture}>
      <button
        ref={triggerRef}
        aria-label={total > 0 ? `Needs your attention, ${truncated ? `at least ${total}` : total} item${total === 1 ? '' : 's'} waiting` : 'Needs your attention'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={hasMenu ? menuId : undefined}
        title="Needs your attention"
        onClick={() => setOpen((o) => !o)}
        className="relative grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground"
      >
        <Bell className="size-4" />
        {total > 0 && (
          <span className="absolute -end-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold leading-5 text-primary-foreground">
            {total > 99 ? '99+' : truncated ? `${total}+` : total}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={popupRef}
          className="absolute end-0 top-12 z-40 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-3xl border border-hairline bg-surface shadow-soft"
        >
          <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
            <p className="text-sm font-semibold">Needs your attention</p>
            <span role="status" className="text-xs text-muted-foreground">
              {error && !inbox
                ? 'Could not load'
                : error
                  ? 'Showing last loaded — refresh failed'
                  : !inbox
                    ? 'Loading…'
                    : total > 0
                      ? truncated
                        ? `At least ${total} waiting for you`
                        : `${total} waiting for you`
                      : truncated
                        ? 'Nothing in your newest leads'
                        : 'All caught up'}
            </span>
          </div>
          {error && !inbox ? (
            <div className="px-4 py-6 text-center">
              <p className="text-sm text-muted-foreground">Could not load what needs your attention.</p>
              <div id={menuId} role="menu" aria-label="Needs your attention">
                <button role="menuitem" tabIndex={-1} onClick={load} className="mt-2 inline-flex min-h-11 min-w-11 items-center justify-center text-xs font-semibold text-primary hover:underline focus:underline">
                  Retry
                </button>
              </div>
            </div>
          ) : !inbox ? (
            <div className="space-y-2 px-4 py-4" aria-label="Loading what needs your attention">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-xl bg-surface-2" />
              ))}
            </div>
          ) : visibleItems.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {truncated
                ? `Nothing waiting in your newest leads only — ${inboxTruncatedOlderPhrase(kind, bookingVisible)} past the scan limit may not be included here.`
                : bookingVisible
                  ? `All caught up — nothing needs you right now. ${peopleNoun(kind) === 'visitors' ? 'Visitors' : 'Customers'} waiting for a person, ${bookingRequestsLabel(kind).toLowerCase()}, unanswered questions and follow-ups will appear here.`
                  : 'All caught up — nothing needs you right now. Customers waiting for you and questions to answer will appear here.'}
            </p>
          ) : (
            <ul id={menuId} role="menu" aria-label="Needs your attention" className="max-h-[min(24rem,70vh)] overflow-y-auto px-1.5 py-1.5">
              {visibleItems.map((item) => (
                <li key={item.id} role="none">
                  <button
                    role="menuitem"
                    tabIndex={-1}
                    data-menu-focus-id={item.id}
                    onClick={() => { setOpen(false); navigate(item.href); }}
                    className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-start transition hover:bg-surface-2 focus:bg-surface-2"
                  >
                    <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      item.priority === 'high' ? 'bg-primary text-primary-foreground' : 'bg-ember-soft text-foreground'
                    }`}>
                      {item.kind === 'booking' ? bookingRequestLabel(kind) : ACTION_KIND_LABELS[item.kind]}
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
          <button
            type="button"
            onClick={() => { setOpen(false); navigate('/dashboard/notifications'); }}
            className="flex min-h-11 w-full items-center justify-center border-t border-hairline px-4 text-sm font-semibold text-primary transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open notifications
          </button>
          {inbox && (total > visibleItems.length || truncated) && (
            <p className="border-t border-hairline px-4 py-2 text-center text-[11px] text-muted-foreground">
              Showing {visibleItems.length} of {truncated ? `at least ${total}` : total}
              {truncated && ` — counts cover your newest leads only, ${inboxTruncatedOlderPhrase(kind, bookingVisible)} may not be included.`}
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

// Design sidebar (BurFlow_dashboards.pdf p.1): eight plain labels —
// Command centre / Live chats / CRM / Orders / Knowledge /
// Analytics / Team / Settings — each mapped honestly onto a route
// that exists today, no dead links. CRM is the leads/customers page;
// Orders (Bookings / Demo requests per kind) lands on that same page
// with ?view=orders, where order/booking requests are actually
// handled, until a dedicated orders page exists; Team deep-links
// the Settings team tab. Everything else lives under one "More"
// section, collapsed by default, so nobody gains or loses access to
// a page. Badges follow the business kind: a store never sees a
// booking count or booking wording, and the waiting-for-a-person
// count badges Live chats exactly once.
function navForKind(kind: BusinessKind, bookingVisible = showsBooking(kind), ownerSession = false): { primary: DashNavItem[]; more: DashNavItem[] } {
  // Recorded-data rule, same as the bell: unknown kind with waiting
  // booking requests gets the booking label/badge (they are real and
  // actionable in the inbox); a store never does.
  const booking = bookingVisible;
  return {
    primary: [
      { to: '/dashboard', label: 'Command centre', shortLabel: 'Home', icon: LayoutGrid, exact: true },
      {
        to: '/dashboard/conversations',
        label: 'Live chats',
        shortLabel: 'Chats',
        icon: MessageSquare,
        badgeKind: 'handoff',
        badgeText: (n) => waitingPeopleBadgeText(kind, n),
      },
      { to: '/dashboard/leads', label: 'CRM', icon: Users },
      {
        to: '/dashboard/leads?view=orders',
        label: booking ? (kind === 'saas' ? 'Demo requests' : 'Bookings') : 'Orders',
        icon: booking ? CalendarCheck : ShoppingBag,
        badgeKind: booking ? 'booking' : 'order',
        badgeText: booking
          ? (n) => kind === 'saas'
              ? `${n} demo request${n === 1 ? '' : 's'} waiting`
              : `${n} booking request${n === 1 ? '' : 's'} waiting`
          : (n) => `${n} order request${n === 1 ? '' : 's'} waiting`,
      },
      { to: '/dashboard/knowledge', label: 'Knowledge', icon: BookOpen },
      { to: '/dashboard/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/dashboard/settings?tab=team-members', label: 'Team', icon: UserCog, admin: true },
      { to: '/dashboard/settings', label: 'Settings', icon: Settings, admin: true },
    ],
    more: [
      // One Set up entry (the guide); the website-chat page it walks
      // through lives below it here.
      { to: '/dashboard/notifications', label: 'Notifications', icon: Bell },
      { to: '/dashboard/onboarding', label: 'Set up', icon: Rocket },
      { to: '/dashboard/executive', label: 'Overview', icon: LayoutDashboard },
      {
        to: '/agent', label: 'Chats needing you', icon: Bot,
        // The waiting-customers count already badges Live chats
        // above — badging it here too would show the same people
        // twice (and inflate the More total).
        badgeText: (n) => waitingPeopleBadgeText(kind, n),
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
      { to: '/dashboard/widget', label: 'Chat on your website', icon: MessageCircle },
      { to: '/dashboard/insights', label: 'Usage & insights', icon: Lightbulb, admin: true },
      { to: '/dashboard/citations', label: 'Where answers came from', icon: Quote, admin: true },
      { to: '/dashboard/data-sources', label: 'Connect your records', icon: Database },
      { to: '/dashboard/autopilot', label: 'Automatic follow-ups', icon: Workflow, admin: true },
      { to: '/dashboard/billing', label: 'Billing', icon: CreditCard },
      // Platform-owner surfaces: only for a live owner session
      // (owner_token from /owner). Ordinary workspace users —
      // including a tenant's own owner/admin — never see these;
      // the pages and APIs re-verify server-side regardless.
      ...(ownerSession ? [
        { to: '/owner', label: 'Owner panel', icon: Crown, exact: true },
        { to: '/owner/signups', label: 'New signups (owner)', icon: Users },
        { to: '/dashboard/billing/manual', label: 'Manual billing (owner)', icon: CreditCard },
      ] : []),
    ],
  };
}

function queryMatches(itemQuery: string, search: string): boolean {
  const want = new URLSearchParams(itemQuery);
  const have = new URLSearchParams(search);
  return [...want.entries()].every(([k, v]) => have.get(k) === v);
}

// CRM/Orders and Team/Settings share a pathname and differ only by
// query (?view=orders, ?tab=team-members): the query item is active
// only on its query, and the plain sibling yields to it, so exactly
// one sidebar item ever highlights.
function isActive(item: DashNavItem, pathname: string, search = '', siblings: DashNavItem[] = []) {
  const [path, query] = item.to.split('?');
  if (query) return pathname === path && queryMatches(query, search);
  const pathMatches = item.exact ? pathname === path : pathname.startsWith(path);
  if (!pathMatches) return false;
  const querySiblingActive = siblings.some((s) => {
    const [sPath, sQuery] = s.to.split('?');
    return s !== item && sPath === path && !!sQuery && pathname === sPath && queryMatches(sQuery, search);
  });
  return !querySiblingActive;
}

// Header title for routes that are not sidebar destinations.
const EXTRA_ROUTE_TITLES: Array<[string, string]> = [
  ['/dashboard/conversations/', 'Conversation'],
  ['/agent', 'Chats needing you'],
];

function routeTitle(pathname: string, nav: DashNavItem[], search = ''): string {
  const extra = EXTRA_ROUTE_TITLES.find(([prefix]) => pathname.startsWith(prefix));
  if (extra) return extra[1];
  const match = nav
    .filter((item) => isActive(item, pathname, search, nav))
    .sort((a, b) => b.to.length - a.to.length)[0];
  return match?.label || 'Command centre';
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
  const { pathname, search: locationSearch } = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreSheetRef = useRef<HTMLDivElement>(null);
  const mobileSearchToggleRef = useRef<HTMLButtonElement>(null);
  // Disclosure wiring for the chrome triggers (collapse, desktop More,
  // mobile search, mobile More): aria-expanded alone gives AT state
  // with no relationship to the region shown/hidden. Conditional
  // aria-controls where the region unmounts when closed, same pattern
  // as the bell menu, so the reference never dangles.
  const sidebarId = useId().replace(/:/g, '');
  const moreSectionId = useId().replace(/:/g, '');
  const mobileSearchId = useId().replace(/:/g, '');
  const moreSheetId = useId().replace(/:/g, '');
  // Mobile More sheet is modal (backdrop blocks the page): trap Tab
  // inside, move focus in on open, restore to the More button on close.
  useFocusTrap(moreSheetRef, moreOpen);
  useBodyScrollLock(moreOpen);
  // Desktop "More" section: collapsed by default, opens on its own when
  // the current page lives inside it so the active item is never hidden.
  const [moreExpanded, setMoreExpanded] = useState(false);
  const { user, logout } = useAuth();
  // Re-read per navigation: signing in/out at /owner happens
  // outside this shell, so a mount-only read would strand the
  // owner links hidden (or shown after logout) until a reload.
  const [ownerSession, setOwnerSession] = useState<boolean>(() => readOwnerSession());
  useEffect(() => { setOwnerSession(readOwnerSession()); }, [pathname]);
  const { kind } = useBusinessKind();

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
    // The sheet is md:hidden; if the viewport grows to desktop while it
    // is open, close it instead of trapping focus in an invisible panel.
    const desktop = window.matchMedia('(min-width: 768px)');
    const onDesktop = (e: MediaQueryListEvent) => { if (e.matches) setMoreOpen(false); };
    desktop.addEventListener('change', onDesktop);
    return () => {
      document.removeEventListener('keydown', onKey);
      desktop.removeEventListener('change', onDesktop);
    };
  }, [moreOpen]);
  // Landing on a More page (deep link, bell, home tile) opens the
  // section; the owner can still collapse it afterwards.
  useEffect(() => {
    if (navForKind(kind, undefined, readOwnerSession()).more.some((n) => isActive(n, pathname, locationSearch))) setMoreExpanded(true);
  }, [pathname, locationSearch, kind]);

  // One action-inbox fetch feeds the bell and every nav badge, so the
  // numbers can never disagree. No badge is shown until real counts load.
  const [inbox, setInbox] = useState<ActionInbox | null>(null);
  const [inboxError, setInboxError] = useState(false);
  const inboxGuardRef = useRef(new SingleFlight());
  // Single-flight + bounded read (lat0353): initial load and the 60s
  // poll tick join one attempt; a hung socket settles at the bound so
  // backoff/retry engages instead of the bell dying for the session.
  const loadInbox = useCallback((): Promise<boolean> => inboxGuardRef.current.run('inbox', async (): Promise<boolean> => {
    try {
      setInbox(await fetchActionInbox(20));
      setInboxError(false);
      return true;
    } catch {
      setInboxError(true);
      return false;
    }
  }), []);
  useEffect(() => { loadInbox(); }, [loadInbox]);
  useBackoffPolling(loadInbox, 60_000);
  // Bell follows the recorded-data rule: unknown kind surfaces real
  // waiting booking requests, a store never sees booking items.
  const bookingVisible = shouldShowBookingRow(kind, inbox?.counts.booking ?? 0);
  const badgeCount = (item: DashNavItem): number =>
    item.badgeKind && inbox ? inbox.counts[item.badgeKind] : 0;
  // Booking/followup badge counts are scan-bounded (hunt0553):
  // past the bound they are floors. Handoff/unanswered are exact
  // COUNTs and stay unqualified.
  const inboxTruncated = inbox?.truncated === true;
  const badgeCapped = (item: DashNavItem): boolean =>
    inboxTruncated && (item.badgeKind === 'booking' || item.badgeKind === 'followup');
  const badgeLabelFor = (item: DashNavItem): string | null => {
    const badge = badgeCount(item);
    if (badge <= 0 || !item.badgeText) return null;
    return badgeCapped(item) ? `at least ${item.badgeText(badge)}` : item.badgeText(badge);
  };

  const nav = navForKind(kind, bookingVisible, ownerSession);
  const canSee = (n: DashNavItem) => !n.admin || isAdmin(user);
  const primaryItems = nav.primary.filter(canSee);
  const moreItems = nav.more.filter(canSee);
  const visibleNav = [...primaryItems, ...moreItems];
  const moreActive = moreItems.some((n) => isActive(n, pathname, locationSearch, visibleNav));
  const moreBadgeTotal = moreItems.reduce((sum, n) => sum + badgeCount(n), 0);
  // Mobile bottom bar (design p.3): Home / Chats / CRM / More.
  // Orders, Knowledge, Analytics, Team and Settings sit at the top
  // of the More sheet.
  const primaryPaths = ['/dashboard', '/dashboard/conversations', '/dashboard/leads'];
  const primaryNav = primaryPaths
    .map((path) => visibleNav.find((n) => n.to === path))
    .filter((n): n is DashNavItem => Boolean(n));
  const overflowGroups: DashNavGroup[] = [
    { heading: '', items: primaryItems.filter((n) => !primaryNav.includes(n)) },
    { heading: 'More', items: moreItems },
  ].filter((g) => g.items.length > 0);
  const overflowNav = overflowGroups.flatMap((g) => g.items);
  const overflowActive = overflowNav.some((n) => isActive(n, pathname, locationSearch, visibleNav));
  const overflowBadgeTotal = overflowNav.reduce((sum, n) => sum + badgeCount(n), 0);
  const moreCapped = moreItems.some(badgeCapped);
  const overflowCapped = overflowNav.some(badgeCapped);
  const planName = billing?.planName || (billingLoaded ? 'Plan unavailable' : '…');
  const isTopPlan = billing?.planId === 'advanced';
  const usageThisMonth = billing?.conversationsUsed ?? 0;
  const usageLimit = billing?.conversationsLimit ?? 0;
  // 999999 is the backend UNLIMITED sentinel; 0/absent means unknown.
  // Neither is a real denominator — never render "x / 999999" or "0 / 0".
  const usageUnlimited = usageLimit >= 999999;
  const usageKnown = usageLimit > 0;
  // Adjacent "x / y conversations" text carries the value; bar is
  // decorative. Unknown/unlimited => pct null => no fake 0% fill.
  const usageBar = progressAttrs(
    usageKnown && !usageUnlimited ? usageThisMonth : -1,
    usageKnown ? usageLimit : 100, undefined, true);
  const email = user?.email || '';
  const displayName = user?.name || email.split('@')[0] || 'User';

  const NavLink = ({ item, compact }: { item: DashNavItem; compact?: boolean }) => {
    const active = isActive(item, pathname, locationSearch, visibleNav);
    const badge = badgeCount(item);
    const badgeLabel = badgeLabelFor(item);
    return (
      <Link
        to={item.to}
        title={badgeLabel ? `${item.label} — ${badgeLabel}` : item.label}
        aria-label={compact || badgeLabel ? (badgeLabel ? `${item.label}, ${badgeLabel}` : item.label) : undefined}
        aria-current={active ? 'page' : undefined}
        className={`relative flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          compact ? 'justify-center px-0' : ''
        } ${
          active
            ? 'bg-white font-semibold text-[var(--dash-banner)] shadow-soft'
            : 'text-white/75 hover:bg-white/10 hover:text-white'
        }`}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute -start-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--dash-lime)]"
          />
        )}
        <item.icon className={`size-4 shrink-0 ${active ? 'text-primary' : ''}`} />
        {!compact && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
        {badge > 0 && (
          <span
            aria-hidden="true"
            className={`grid min-w-5 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)] ${
              compact ? 'absolute -end-0.5 -top-0.5' : ''
            }`}
          >
            {badge > 99 ? '99+' : badgeCapped(item) ? `${badge}+` : badge}
          </span>
        )}
      </Link>
    );
  };

  return (
    <div className="dash-shell flex min-h-screen w-full bg-[var(--dash-cream)] text-foreground">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {/* ─── Sidebar (desktop) ─────────────────────────────────── */}
      <aside
        id={sidebarId}
        aria-label="Dashboard sidebar"
        className={`sticky top-0 hidden h-screen shrink-0 flex-col bg-[var(--dash-sidebar)] text-white md:flex ${
          collapsed ? 'w-[74px]' : 'w-64'
        } transition-[width] duration-300`}
      >
        <div className="relative flex h-16 items-center px-4">
          {collapsed ? (
            <Link to="/dashboard" className="mx-auto grid size-11 place-items-center" aria-label="BurFlow home — your dashboard">
              <span className="grid size-9 place-items-center rounded-xl bg-[var(--dash-lime)] text-sm font-bold text-[var(--dash-banner)]">
                B
              </span>
            </Link>
          ) : (
            <Link to="/dashboard" className="inline-flex min-h-11 items-center" aria-label="BurFlow home — your dashboard">
              <Logo />
            </Link>
          )}
          <button
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            aria-controls={sidebarId}
            onClick={() => setCollapsed((c) => !c)}
            className={`grid size-11 shrink-0 place-items-center rounded-lg border border-white/20 bg-[var(--dash-sidebar)] text-white/80 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dash-lime)] ${
              collapsed ? 'absolute -end-[22px] top-4 z-10 shadow-soft' : 'ms-auto'
            }`}
          >
            <ChevronLeft className={`size-4 transition ${collapsed ? 'rotate-180' : ''}`} />
          </button>
        </div>

        <nav aria-label="Dashboard" className="flex-1 overflow-y-auto px-3 py-4">
          <div className="space-y-1">
            {primaryItems.map((item) => (
              <NavLink key={item.to} item={item} compact={collapsed} />
            ))}
          </div>
          <div className="mt-5 space-y-1">
            {collapsed ? (
              <div aria-hidden="true" className="mx-2 mb-3 h-px bg-hairline" />
            ) : null}
            <button
              type="button"
              aria-expanded={moreExpanded}
              aria-controls={moreExpanded ? moreSectionId : undefined}
              aria-label={moreBadgeTotal > 0
                ? `More sections, ${moreCapped ? `at least ${moreBadgeTotal}` : moreBadgeTotal} item${moreBadgeTotal === 1 ? '' : 's'} need your attention`
                : 'More sections'}
              title="More sections"
              onClick={() => setMoreExpanded((o) => !o)}
              className={`relative flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                collapsed ? 'justify-center px-0' : ''
              } ${
                moreActive && !moreExpanded
                  ? 'bg-white font-semibold text-[var(--dash-banner)] shadow-soft'
                  : 'text-white/75 hover:bg-white/10 hover:text-white'
              }`}
            >
              <MoreHorizontal className={`size-4 shrink-0 ${moreActive && !moreExpanded ? 'text-primary' : ''}`} />
              {!collapsed && <span className="min-w-0 flex-1 text-start">More</span>}
              {!collapsed && moreBadgeTotal > 0 && (
                <span aria-hidden="true" className="grid min-w-5 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)]">
                  {moreBadgeTotal > 99 ? '99+' : moreCapped ? `${moreBadgeTotal}+` : moreBadgeTotal}
                </span>
              )}
              {collapsed && moreBadgeTotal > 0 && (
                <span aria-hidden="true" className="absolute -end-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)]">
                  {moreBadgeTotal > 99 ? '99+' : moreCapped ? `${moreBadgeTotal}+` : moreBadgeTotal}
                </span>
              )}
              {!collapsed && (
                <ChevronDown className={`size-4 shrink-0 transition ${moreExpanded ? 'rotate-180' : ''}`} />
              )}
            </button>
            {moreExpanded && (
              <div id={moreSectionId} className="space-y-1">
                {moreItems.map((item) => (
                  <NavLink key={item.to} item={item} compact={collapsed} />
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="border-t border-white/15 p-3">
          {collapsed ? (
            <Link
              to="/docs"
              aria-label="Help and guides"
              title="Help and guides"
              className="mb-2 grid size-11 place-items-center rounded-lg text-white/70 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dash-lime)]"
            >
              <LifeBuoy className="size-4" />
            </Link>
          ) : (
            <div className="mb-1 flex items-center gap-4 px-1 text-xs font-semibold">
              <Link to="/docs" className="inline-flex min-h-11 items-center gap-1.5 text-white/70 transition hover:text-white">
                <LifeBuoy className="size-3.5" /> Help &amp; guides
              </Link>
              <Link to="/contact" className="inline-flex min-h-11 items-center text-white/70 transition hover:text-white">
                Contact us
              </Link>
            </div>
          )}
          {!collapsed && (
            <div className="mb-3 rounded-xl border border-white/15 bg-white/5 p-3">
              <p className="text-xs font-semibold text-white">{planName} plan</p>
              {billing ? (
                <>
                  <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/15">
                    {usageBar.pct !== null && (
                      <div
                        className="h-full rounded-full bg-[var(--dash-lime)] motion-safe:transition-all motion-safe:duration-500"
                        style={{ width: `${usageBar.pct}%` }}
                      />
                    )}
                  </div>
                  <p className="mt-1.5 text-xs text-white/70">
                    {usageUnlimited
                      ? `${usageThisMonth} conversations this month · unlimited plan`
                      : usageKnown
                        ? `${usageThisMonth} / ${usageLimit} conversations this month`
                        : `${usageThisMonth} conversations this month`}
                  </p>
                </>
              ) : billingLoaded ? (
                <p className="mt-1.5 text-xs text-white/70">Usage could not be loaded.</p>
              ) : null}
              <Link
                to="/dashboard/billing"
                className="mt-1 inline-flex min-h-11 items-center text-xs font-semibold text-[var(--dash-lime)] hover:underline"
              >
                {isTopPlan ? 'Manage billing →' : billing ? 'Upgrade plan →' : 'View billing →'}
              </Link>
            </div>
          )}
          <div className={`flex items-center gap-2.5 ${collapsed ? 'flex-col' : ''}`}>
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] text-xs font-bold text-[var(--dash-banner)]">
              {displayName.charAt(0).toUpperCase()}
            </span>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-white">{displayName}</p>
                <p className="truncate text-[11px] text-white/60">{email}</p>
              </div>
            )}
            <button
              aria-label="Log out"
              title="Log out"
              onClick={logout}
              className="grid size-11 shrink-0 place-items-center rounded-lg text-white/70 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dash-lime)]"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* ─── Content column ────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-14 items-center gap-2 border-b border-hairline bg-[var(--dash-cream)]/85 px-4 py-2 backdrop-blur-md sm:min-h-16 sm:gap-3 md:px-8">
          <div className="md:hidden">
            <Link to="/dashboard" className="inline-flex min-h-11 items-center" aria-label="BurFlow home — your dashboard">
              <Logo />
            </Link>
          </div>
          <p className="hidden min-w-0 truncate text-sm font-semibold tracking-tight text-foreground sm:block">
            {routeTitle(pathname, visibleNav, locationSearch)}
          </p>
          <WorkspaceSwitcher />
          <div className="relative ms-auto hidden w-full min-w-0 max-w-sm shrink sm:block">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label="Search chats"
              dir="auto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && search.trim()) navigate(`/dashboard/conversations?q=${encodeURIComponent(search.trim())}`); if (e.key === 'Escape') setSearch(''); }}
              placeholder="Search chats…"
              className="h-11 w-full rounded-full border border-hairline bg-surface ps-9 pe-11 text-sm outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute end-0.5 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <button
            ref={mobileSearchToggleRef}
            aria-label="Search chats"
            aria-expanded={mobileSearchOpen}
            aria-controls={mobileSearchOpen ? mobileSearchId : undefined}
            onClick={() => setMobileSearchOpen((o) => !o)}
            className="ms-auto grid size-11 shrink-0 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground sm:hidden"
          >
            <Search className="size-4" />
          </button>
          <ActionInboxBell inbox={inbox} error={inboxError} onRefresh={loadInbox} bookingVisible={bookingVisible} kind={kind} />
          <button
            aria-label="Log out"
            onClick={logout}
            className="grid size-11 shrink-0 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
          >
            <LogOut className="size-4" />
          </button>
        </header>
        {mobileSearchOpen && (
          <div id={mobileSearchId} className="border-b border-hairline bg-[var(--dash-cream)]/95 px-4 py-2.5 backdrop-blur-md sm:hidden">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                aria-label="Search chats"
                dir="auto"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && search.trim()) navigate(`/dashboard/conversations?q=${encodeURIComponent(search.trim())}`); if (e.key === 'Escape') { setSearch(''); setMobileSearchOpen(false); mobileSearchToggleRef.current?.focus(); } }}
                placeholder="Search chats…"
                className="h-11 w-full rounded-full border border-hairline bg-surface ps-9 pe-11 text-base outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="absolute end-0.5 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Mobile bottom nav is DOM-before-main (fe1832): keyboard/
            switch users reach primary navigation without tabbing
            through all page content; order-last + sticky keeps the
            visual bottom bar. Desktop: md:hidden, sidebar is first. */}
        <nav
          aria-label="Dashboard"
          className="order-last sticky bottom-0 z-30 grid grid-cols-4 border-t border-hairline bg-surface/95 px-1.5 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          {primaryNav.map((item) => {
            const active = isActive(item, pathname, locationSearch, visibleNav);
            const badge = badgeCount(item);
            const badgeLabel = badgeLabelFor(item);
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
                    <span aria-hidden="true" className="absolute -end-3 -top-1.5 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-bold leading-4 text-primary-foreground">
                      {badge > 99 ? '99+' : badgeCapped(item) ? `${badge}+` : badge}
                    </span>
                  )}
                </span>
                <span className="max-w-full truncate">{item.shortLabel || item.label}</span>
              </Link>
            );
          })}
          <button
            aria-label={overflowBadgeTotal > 0 ? `More dashboard sections, ${overflowCapped ? `at least ${overflowBadgeTotal}` : overflowBadgeTotal} item${overflowBadgeTotal === 1 ? '' : 's'} need your attention` : 'More dashboard sections'}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? moreSheetId : undefined}
            onClick={() => setMoreOpen((o) => !o)}
            className={`relative flex min-h-[56px] min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium ${
              overflowActive || moreOpen ? 'text-primary' : 'text-muted-foreground'
            }`}
          >
            <span className="relative">
              <MoreHorizontal className="size-5 shrink-0" />
              {overflowBadgeTotal > 0 && (
                <span aria-hidden="true" className="absolute -end-3 -top-1.5 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-bold leading-4 text-primary-foreground">
                  {overflowBadgeTotal > 99 ? '99+' : overflowCapped ? `${overflowBadgeTotal}+` : overflowBadgeTotal}
                </span>
              )}
            </span>
            <span className="max-w-full truncate">More</span>
          </button>
        </nav>

        <main
          id="main-content"
          tabIndex={-1}
          className={`dash-main min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-8 md:px-8 md:py-10 ${
            className ? className.replace('p-0', 'p-0') : ''
          }`}
        >
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>

        {/* ─── Mobile More sheet (bottom nav itself is DOM-before-main) ── */}
        {moreOpen && (
          <>
            {/* Mouse-only backdrop: keyboard close is the labelled X /
                Escape. A focusable full-screen button was the first
                (invisible) tab stop. */}
            <div
              aria-hidden="true"
              onClick={() => setMoreOpen(false)}
              className="fixed inset-0 z-40 bg-black/40 md:hidden"
            />
            <div
              ref={moreSheetRef}
              id={moreSheetId}
              role="dialog"
              aria-modal="true"
              aria-label="All dashboard sections"
              tabIndex={-1}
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
              <div className="max-h-[65dvh] overflow-y-auto pt-1.5 pb-2">
                {overflowGroups.map((group) => (
                  <div key={group.heading || 'main'} role="group" aria-label={group.heading || 'Main sections'} className="mt-3 first:mt-0">
                    {group.heading && (
                      <p aria-hidden="true" className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                        {group.heading}
                      </p>
                    )}
                    <div className="space-y-1">
                      {group.items.map((item) => {
                        const active = isActive(item, pathname, locationSearch, visibleNav);
                        const badge = badgeCount(item);
                        const badgeLabel = badgeLabelFor(item);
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
                              <span aria-hidden="true" className="grid min-w-5 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)]">
                                {badge > 99 ? '99+' : badgeCapped(item) ? `${badge}+` : badge}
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
      </div>
    </div>
  );
}
