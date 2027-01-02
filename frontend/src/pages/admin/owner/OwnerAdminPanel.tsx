import { useState, useEffect, useCallback, useRef } from 'react';
import { cn } from '../../../utils/cn';
import { useTheme } from '../../../theme/ThemeProvider';
import OwnerInbox from './OwnerInbox';
import OwnerPowers from './OwnerPowers';
import AdminCommandCentre from './AdminCommandCentre';
import { BigNumber, DayBars, Donut, HBar } from '../../../components/dash/charts';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { isOwnerSessionError } from '../../../lib/owner-session-core';
import { ownerCommandView, ownerOpsView, type OwnerOpsInput } from '../../../lib/owner-command-centre-core';
import {
  Crown,
  Building2,
  Users,
  CreditCard,
  CheckCircle,
  XCircle,
  AlertTriangle,
  X,
  LogOut,
  Eye,
  Loader2,
  Inbox,
  Sun,
  Moon,
  RefreshCw,
  LayoutGrid,
  BarChart3,
  Activity,
  Flag, Megaphone,
  ListChecks,
} from 'lucide-react';

type PlanId = 'free' | 'starter' | 'pro' | 'advanced';
type SubStatus = 'active' | 'trialing' | 'past_due' | 'cancelled' | 'expired' | 'paused';

const PLAN_OPTIONS: { id: PlanId; label: string }[] = [
  { id: 'free', label: 'Free' },
  { id: 'starter', label: 'Starter' },
  { id: 'pro', label: 'Pro' },
  { id: 'advanced', label: 'Advanced' },
];

const STATUS_OPTIONS: { id: SubStatus; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'trialing', label: 'On trial' },
  { id: 'past_due', label: 'Payment overdue' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'expired', label: 'Ended' },
  { id: 'paused', label: 'Paused' },
];

// Turn raw values from the API (past_due, buying_intent, ...) into words.
function humanise(value: string | null | undefined): string {
  if (!value) return '—';
  const words = String(value).replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '—';
}

function planLabel(plan: string | null | undefined): string {
  return PLAN_OPTIONS.find((p) => p.id === plan)?.label || humanise(plan);
}

function requestStatusLabel(status: string | null | undefined): string {
  if (status === 'pending') return 'Waiting for you';
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  return humanise(status);
}

interface OwnerUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface TenantSummary {
  id: string;
  name: string;
  slug: string;
  ownerEmail: string;
  ownerName: string;
  plan: string;
  subscriptionStatus: string;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  conversationsCount: number;
  teamMembersCount: number;
  knowledgeBasesCount: number;
  leadsCount?: number;
  documentsCount?: number;
  chunksCount?: number;
  failedDocuments?: number;
  usageThisMonth?: number;
  usageLimit?: number;
  createdAt: string;
}

interface PlatformStats {
  totalTenants: number;
  mrr: number;
  mrrUnknownIntervalCount?: number;
  activeSubscriptions: number;
  trialSubscriptions: number;
  pastDueSubscriptions?: number;
  cancelledSubscriptions?: number;
  planDistribution?: Record<string, number>;
  totalConversations: number;
  conversations7d?: number;
  conversations30d?: number;
  activeConversations?: number;
  totalLeads?: number;
  leads7d?: number;
  leads30d?: number;
  totalTeamMembers: number;
  knowledge?: { documentsTotal: number; documentsFailed: number; documentsProcessing: number; chunksTotal: number; tenantsWithKnowledge: number; tenantsWithoutKnowledge: number; healthy: boolean };
  recentLeads?: { id: string; email: string | null; phone: string | null; name: string | null; leadScore: number; buyingIntent: string; createdAt: string; tenantName: string | null }[];
  recentConversations?: { id: string; status: string; messageCount: number; startedAt: string; tenantName: string | null; lastMessage: string | null }[];
  topTenants?: { id: string; name: string; conversations: number }[];
  whop?: { checkoutConfigured: number; checkoutTotal: number; planIdsConfigured: number; webhookSecretSet: boolean; portalUrl: string; ready: boolean };
  system?: { status: string; database: string; dbLatencyMs: number | null; uptimeSeconds: number; nodeEnv: string; version: string };
  ops?: OwnerOpsInput | null;
  generatedAt?: string;
}

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  // Bounded one-shot reads via the shared core (lat0832): GET/HEAD
  // settle at 30s on a hung socket, mutations stay unbounded.
  return ownerFetchJson<T>(`${API_BASE}/owner${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '\u2014';
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatCurrency(amount: number): string {
  return `$${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function useToast() {
  const [toasts, setToasts] = useState<{ id: number; message: string; type: 'success' | 'error' }[]>([]);
  const nextId = useRef(0);

  const addToast = useCallback((message: string, type: 'success' | 'error') => {
    const id = nextId.current++;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, addToast, removeToast };
}

function ToastContainer({ toasts, onRemove }: { toasts: { id: number; message: string; type: string }[]; onRemove: (id: number) => void }) {
  return (
    <div className="fixed bottom-6 end-6 z-50 flex flex-col gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cn(
            'flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lift backdrop-blur-sm transition-all',
            t.type === 'success' ? 'border-success/30 bg-success/10 text-success' : 'border-error-300/30 bg-error-300/10 text-error-300',
          )}
        >
          {t.type === 'success' ? <CheckCircle className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
          <span className="flex-1">{t.message}</span>
          <button onClick={() => onRemove(t.id)} className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground" aria-label="Dismiss notification">
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

function formatUptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

// ─── Login View ───────────────────────────────────────────────────────
function LoginView({ onLogin }: { onLogin: (user: OwnerUser) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password.trim()) {
      setError('Please enter email and password');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/owner/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      // fe1553: non-JSON body (proxy HTML) must not reach the login
      // banner via the JSON SyntaxError message, which embeds a
      // raw-body snippet; JSON error copy below stays untouched.
      const data = await res.json().catch(() => null);
      if (!data) throw new Error('Login failed');
      if (!res.ok) throw new Error(data.error || data.message || 'Login failed');
      localStorage.setItem('owner_token', data.token);
      onLogin(data.user);
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md space-y-8">
        <div className="text-center">
          <div className="mx-auto mb-4 flex size-16 items-center justify-center rounded-2xl border border-primary/30 bg-primary/10">
            <Crown className="size-8 text-primary" />
          </div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-foreground">Owner Login</h1>
          <p className="mt-2 text-sm text-muted-foreground">Only for the BurFlow owner. Sign in to see businesses, plan requests and support messages.</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <div className="flex items-center gap-3 rounded-xl border border-error-300/30 bg-error-300/10 px-4 py-3 text-sm text-error-300">
              <AlertTriangle className="size-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-2">
            <label htmlFor="email" className="text-sm font-medium text-muted-foreground">Email</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@example.com"
              autoComplete="username"
              autoFocus
              className="h-12 w-full rounded-xl border border-hairline bg-surface-2 px-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="space-y-2">
            <label htmlFor="password" className="text-sm font-medium text-muted-foreground">Password</label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                autoComplete="current-password"
                className="h-12 w-full rounded-xl border border-hairline bg-surface-2 px-4 pe-12 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="absolute end-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground transition-colors"
              >
                {showPassword ? <XCircle className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary/20 border border-primary/30 text-primary font-semibold text-sm transition hover:bg-primary/30 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Signing in...
              </>
            ) : (
              <>
                <Crown className="size-4" />
                Sign In
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

// ─── Admin Panel View ─────────────────────────────────────────────────
function AdminPanelView({ user, onLogout }: { user: OwnerUser; onLogout: () => void }) {
  const { toasts, addToast, removeToast } = useToast();
  const { theme, toggleTheme } = useTheme();
  // Deep-linkable: /owner?view=inbox opens Support & payments
  // directly, and switching views updates the URL (replace, so
  // Back still leaves the panel instead of toggling views).
  // Owner dashboard split into pages (Burhan 2027-01-02: one page
  // was a mess). Deep-linkable ?view=…, legacy ?view=inbox and
  // ?search=… (Signups "Manage business") keep working: search
  // lands on Businesses.
  type OwnerView = 'overview' | 'businesses' | 'usage' | 'plans' | 'health' | 'flags' | 'announcements' | 'audit' | 'inbox';
  const [view, setViewState] = useState<OwnerView>(() => {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'inbox' || v === 'businesses' || v === 'usage' || v === 'plans' || v === 'health' || v === 'flags' || v === 'announcements' || v === 'audit') return v;
    if (params.get('search')) return 'businesses';
    return 'overview';
  });
  const setView = useCallback((next: OwnerView) => {
    setViewState(next);
    const url = new URL(window.location.href);
    if (next === 'overview') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.replaceState(null, '', url);
    window.scrollTo({ top: 0 });
  }, []);
  // Charts/attention read the unfiltered newest-100 list; the ONE
  // business list (AdminCommandCentre) runs its own server search,
  // so filtering there must never shrink the charts.
  const [chartTenants, setChartTenants] = useState<TenantSummary[]>([]);
  // Total beside the chart rows, from the same response — seeds
  // OwnerPowers' pickers and AdminCommandCentre so they skip an
  // identical mount fetch (dash2353).
  const [chartTotal, setChartTotal] = useState<number | null>(null);
  const [platformStats, setPlatformStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Seed for AdminCommandCentre's search/status: deep link from
  // Signups ("Manage business", ?search=) and in-panel jumps
  // (busiest business, payment-overdue). The nonce remounts the
  // list for a new jump; typing inside it stays its own state.
  const [businessSeed, setBusinessSeed] = useState(() => ({
    search: new URLSearchParams(window.location.search).get('search') || '',
    status: '',
    nonce: 0,
  }));
  const jumpToBusinesses = useCallback((seed: { search?: string; status?: string }) => {
    setBusinessSeed((prev) => ({ search: '', status: '', ...seed, nonce: prev.nonce + 1 }));
    setView('businesses');
  }, [setView]);
  const [chartOk, setChartOk] = useState<boolean | null>(null);
  const [statsOk, setStatsOk] = useState<boolean | null>(null);

  const [showAddTenant, setShowAddTenant] = useState(false);
  const [addTenantName, setAddTenantName] = useState('');
  const [addTenantEmail, setAddTenantEmail] = useState('');
  const [addTenantPassword, setAddTenantPassword] = useState('');
  const [addTenantPlan, setAddTenantPlan] = useState<PlanId>('free');
  const [addTenantLoading, setAddTenantLoading] = useState(false);

  const [subRequests, setSubRequests] = useState<any[]>([]);
  const [allSubRequests, setAllSubRequests] = useState<any[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestAction, setRequestAction] = useState<string | null>(null);
  const [requestTab, setRequestTab] = useState<'pending' | 'all'>('pending');
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [requestsTotal, setRequestsTotal] = useState<number | null>(null);
  // Support/payment waiting totals from GET /support/inbox — the
  // headline "Waiting items" used to count plan requests only, so
  // support messages and payment proofs waiting in the inbox were
  // invisible until the owner opened that tab.
  const [inboxWaiting, setInboxWaiting] = useState<{ tickets: number; payments: number } | null>(null);
  const [inboxWaitingError, setInboxWaitingError] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = localStorage.getItem('owner_token');
      const [chartRes, statsRes, inboxRes] = await Promise.all([
        ownerFetch<{ tenants: TenantSummary[]; total: number }>('/tenants?limit=100')
          .then((v) => ({ status: 'fulfilled' as const, value: v }))
          .catch((reason) => ({ status: 'rejected' as const, reason })),
        ownerFetch<PlatformStats>('/overview')
          .then((v) => ({ status: 'fulfilled' as const, value: v }))
          .catch((reason) => ({ status: 'rejected' as const, reason })),
        ownerFetchJson<{ ticketsWaitingTotal?: number; paymentsWaitingTotal?: number }>(
          `${API_BASE}/support/inbox`,
          { headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } },
        ).then((v) => ({ status: 'fulfilled' as const, value: v }))
          .catch((reason) => ({ status: 'rejected' as const, reason })),
      ]);
      // A dead owner session can never recover by retrying — back
      // to the login form instead of a page of error banners.
      const sessionDead = [chartRes, statsRes, inboxRes].some(
        (r) => r.status === 'rejected' && isOwnerSessionError(r.reason),
      );
      if (sessionDead) { onLogout(); return; }
      if (inboxRes.status === 'fulfilled') {
        setInboxWaiting({
          tickets: inboxRes.value.ticketsWaitingTotal ?? 0,
          payments: inboxRes.value.paymentsWaitingTotal ?? 0,
        });
        setInboxWaitingError(false);
      } else {
        setInboxWaitingError(true);
      }
      setChartOk(chartRes.status === 'fulfilled');
      setStatsOk(statsRes.status === 'fulfilled');
      if (chartRes.status === 'fulfilled') {
        setChartTenants(chartRes.value.tenants || []);
        setChartTotal(typeof chartRes.value.total === 'number' ? chartRes.value.total : null);
      }
      if (statsRes.status === 'fulfilled') setPlatformStats(statsRes.value);
      // A failed load must never look like "no businesses" or zero numbers.
      const failed = [
        chartRes.status === 'rejected' ? 'the business list' : null,
        statsRes.status === 'rejected' ? 'the headline numbers' : null,
      ].filter(Boolean);
      if (failed.length) {
        setError(`Could not load ${failed.join(' and ')}. Anything missing below is a loading problem, not a zero — retry before acting.`);
      }
    } catch (err: any) {
      setChartOk(false); setStatsOk(false);
      setError(err.message || 'Failed to load owner data');
    } finally {
      setLoading(false);
    }
  }, [onLogout]);

  const loadRequests = useCallback(async (status?: string) => {
    setRequestsLoading(true);
    try {
      if (requestTab === 'all') {
        const res = await ownerFetch<{ requests: any[]; total?: number }>('/requests/all');
        setAllSubRequests(res.requests || []);
        setRequestsTotal(typeof res.total === 'number' ? res.total : null);
      } else {
        const res = await ownerFetch<{ requests: any[]; total?: number }>(`/requests/list?status=${status || 'pending'}`);
        setSubRequests(res.requests || []);
        setRequestsTotal(typeof res.total === 'number' ? res.total : null);
      }
      setRequestsError(null);
    } catch (err: any) {
      setRequestsError(err.message || 'Plan requests could not be loaded.');
      addToast('Plan requests could not be loaded', 'error');
    } finally {
      setRequestsLoading(false);
    }
  }, [requestTab, addToast]);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { loadRequests(); }, [loadRequests]);

  const handleAddTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTenantName.trim() || !addTenantEmail.trim() || !addTenantPassword.trim()) {
      addToast('Please fill in all fields', 'error');
      return;
    }
    if (addTenantPassword.length < 8) {
      addToast('Password must be at least 8 characters', 'error');
      return;
    }
    setAddTenantLoading(true);
    try {
      await ownerFetch('/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: addTenantName.trim(),
          email: addTenantEmail.trim(),
          password: addTenantPassword,
          plan: addTenantPlan,
        }),
      });
      addToast('Business created', 'success');
      setShowAddTenant(false);
      setAddTenantName('');
      setAddTenantEmail('');
      setAddTenantPassword('');
      setAddTenantPlan('free');
      await loadData();
    } catch (err: any) {
      addToast(err.message || 'Could not create the business', 'error');
    } finally {
      setAddTenantLoading(false);
    }
  };

  const handleApproveRequest = async (requestId: string, label?: string) => {
    if (!window.confirm(`Approve this plan request${label ? ` (\u2068${label}\u2069)` : ''}? Their plan will start straight away.`)) return;
    setRequestAction(requestId);
    try {
      await ownerFetch(`/requests/${requestId}/approve`, { method: 'POST' });
      addToast('Plan activated!', 'success');
      await loadRequests();
      await loadData();
    } catch (err: any) {
      addToast(err.message || 'Failed to approve', 'error');
    } finally {
      setRequestAction(null);
    }
  };

  const handleRejectRequest = async (requestId: string, label?: string) => {
    if (!window.confirm(`Reject this plan request${label ? ` (\u2068${label}\u2069)` : ''}? Their plan will not start.`)) return;
    setRequestAction(requestId);
    try {
      await ownerFetch(`/requests/${requestId}/reject`, { method: 'POST', body: JSON.stringify({ reason: 'Rejected by owner' }) });
      addToast('Request rejected', 'success');
      await loadRequests();
    } catch (err: any) {
      addToast(err.message || 'Failed to reject', 'error');
    } finally {
      setRequestAction(null);
    }
  };

  // "Needs your attention" — counts come only from data already loaded
  // above. If a load failed, we say so instead of claiming all clear.
  const scrollToId = (id: string) => {
    // Old in-page anchors are pages now.
    if (id === 'owner-businesses') setView('businesses');
    else if (id === 'owner-system-health') setView('health');
    else if (id === 'owner-plan-requests' || id === 'owner-unmatched') setView('plans');
    else if (id === 'owner-usage') setView('usage');
    else if (id === 'owner-announcement') setView('flags');
    else document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const pendingPlanRequests = (requestTab === 'pending' ? subRequests : allSubRequests).filter((r: any) => r.status === 'pending').length;
  const paymentOverdue = platformStats?.pastDueSubscriptions ?? chartTenants.filter((t) => t.subscriptionStatus === 'past_due').length;
  const failedFiles = platformStats?.knowledge?.documentsFailed ?? chartTenants.reduce((sum, t) => sum + (t.failedDocuments ?? 0), 0);
  const businessesWithoutInfo = platformStats?.knowledge?.tenantsWithoutKnowledge;
  const systemProblem = platformStats?.system ? platformStats.system.status !== 'ok' : false;
  const attentionItems: { key: string; count: number; title: string; detail: string; actionLabel: string; onAction: () => void }[] = [];
  if ((inboxWaiting?.tickets ?? 0) > 0) attentionItems.push({
    key: 'support-waiting', count: inboxWaiting!.tickets,
    title: inboxWaiting!.tickets === 1 ? 'support message is waiting for your reply' : 'support messages are waiting for your reply',
    detail: 'Customers asked BurFlow for help. Oldest waiting first.',
    actionLabel: 'Open support inbox',
    onAction: () => setView('inbox'),
  });
  if ((inboxWaiting?.payments ?? 0) > 0) attentionItems.push({
    key: 'payments-waiting', count: inboxWaiting!.payments,
    title: inboxWaiting!.payments === 1 ? 'payment proof needs your decision' : 'payment proofs need your decision',
    detail: 'Check the proof, then approve to start their plan or reject it.',
    actionLabel: 'Check payment proofs',
    onAction: () => setView('inbox'),
  });
  if (pendingPlanRequests > 0) attentionItems.push({
    key: 'plan-requests', count: pendingPlanRequests,
    title: pendingPlanRequests === 1 ? 'plan request is waiting for you' : 'plan requests are waiting for you',
    detail: 'Approve to start their plan, or reject if they should not start.',
    actionLabel: 'Review requests',
    onAction: () => { setRequestTab('pending'); scrollToId('owner-plan-requests'); },
  });
  if (paymentOverdue > 0) attentionItems.push({
    key: 'payment-overdue', count: paymentOverdue,
    title: paymentOverdue === 1 ? 'business has a payment overdue' : 'businesses have a payment overdue',
    detail: 'Their plan payment is late. Open the list filtered to just these businesses.',
    actionLabel: 'See those businesses',
    onAction: () => jumpToBusinesses({ status: 'past_due' }),
  });
  if (failedFiles > 0) attentionItems.push({
    key: 'failed-files', count: failedFiles,
    title: failedFiles === 1 ? 'business file failed to load' : 'business files failed to load',
    detail: 'Their agent cannot use those files until they are added again. The business list shows which ones failed.',
    actionLabel: 'See businesses',
    onAction: () => scrollToId('owner-businesses'),
  });
  if (businessesWithoutInfo) attentionItems.push({
    key: 'no-info', count: businessesWithoutInfo,
    title: businessesWithoutInfo === 1 ? 'business has added no information yet' : 'businesses have added no information yet',
    detail: 'Without their business information, their agent has nothing of theirs to answer from.',
    actionLabel: 'See businesses',
    onAction: () => scrollToId('owner-businesses'),
  });
  if (systemProblem) attentionItems.push({
    key: 'system', count: 1,
    title: 'system check is not healthy',
    detail: 'BurFlow itself reported a problem. Look at the system panel before anything else.',
    actionLabel: 'See system panel',
    onAction: () => scrollToId('owner-system-health'),
  });

  // Chart data — only from the fetches above. Plan counts prefer the
  // platform totals; signup/status bars use the loaded business list
  // (capped at 100 by the fetch, noted under the charts when hit).
  const waitingKnown = !requestsLoading && !requestsError && !inboxWaitingError && inboxWaiting !== null;
  const waitingTotal = pendingPlanRequests + (inboxWaiting?.tickets ?? 0) + (inboxWaiting?.payments ?? 0);
  const planCounts = PLAN_OPTIONS.map((plan) => ({
    id: plan.id, label: plan.label,
    count: platformStats?.planDistribution
      ? (platformStats.planDistribution[plan.id] ?? 0)
      : chartTenants.filter((t) => t.plan === plan.id).length,
  }));
  const planTotal = planCounts.reduce((sum, p) => sum + p.count, 0);
  const paidCount = planCounts.filter((p) => p.id !== 'free').reduce((sum, p) => sum + p.count, 0);
  const statusCounts = STATUS_OPTIONS
    .map((st) => ({ label: st.label, count: chartTenants.filter((t) => t.subscriptionStatus === st.id).length }))
    .filter((st) => st.count > 0)
    .sort((a, b) => b.count - a.count);
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const signupDays = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (13 - i));
    return {
      label: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
      count: chartTenants.filter((t) => {
        const c = new Date(t.createdAt);
        return !Number.isNaN(c.getTime()) && dayKey(c) === dayKey(d);
      }).length,
    };
  });
  const cappedNote = chartTenants.length >= 100 ? ' Based on the 100 businesses loaded.' : '';

  const OWNER_PAGES: { id: OwnerView; label: string; icon: typeof LayoutGrid; sub: string }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutGrid, sub: 'Businesses, revenue, waiting and health in one place.' },
    { id: 'businesses', label: 'Businesses', icon: Building2, sub: 'Every business owner, their plan, usage and powers.' },
    { id: 'usage', label: 'Usage', icon: BarChart3, sub: 'Visitor activity, chat limits, LLM cost and churn risk.' },
    { id: 'plans', label: 'Plans and Billing', icon: CreditCard, sub: 'Plan requests and payments that need matching.' },
    { id: 'health', label: 'System Health', icon: Activity, sub: 'System, checkout and business-information health.' },
    { id: 'flags', label: 'Feature Flags', icon: Flag, sub: 'Turn features on for a few businesses first.' },
    { id: 'announcements', label: 'Announcements', icon: Megaphone, sub: 'Messages shown to business owners.' },
    { id: 'audit', label: 'Audit Log', icon: ListChecks, sub: 'Every staff action, newest first.' },
    { id: 'inbox', label: 'Support & payments', icon: Inbox, sub: 'Support tickets and payment proofs waiting for you.' },
  ];
  const pageMeta = OWNER_PAGES.find((pg) => pg.id === view) ?? OWNER_PAGES[0];
  const inboxBadge = inboxWaiting ? inboxWaiting.tickets + inboxWaiting.payments : 0;

  return (
    <div className="dash-shell flex min-h-screen w-full bg-[var(--dash-cream)] text-foreground">
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* Sidebar (desktop) — same dark-green shell as Command Centre */}
      <aside aria-label="Owner panel sidebar" className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col bg-[var(--dash-sidebar)] text-white md:flex">
        <div className="flex h-16 items-center gap-3 px-4">
          <span className="grid size-9 place-items-center rounded-xl bg-[var(--dash-lime)] text-[var(--dash-banner)]">
            <Crown className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate font-display text-base font-bold tracking-tight">BurFlow owner</p>
            <p className="truncate text-xs text-white/60">Welcome back, {user.name}.</p>
          </div>
        </div>
        <nav aria-label="Owner pages" className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {OWNER_PAGES.map((pg) => (
            <button
              key={pg.id}
              type="button"
              aria-current={view === pg.id ? 'page' : undefined}
              onClick={() => setView(pg.id)}
              className={cn('relative flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dash-lime)]',
                view === pg.id ? 'bg-surface font-semibold text-[var(--dash-banner)] shadow-soft' : 'text-white/75 hover:bg-white/10 hover:text-white')}
            >
              {view === pg.id && <span aria-hidden="true" className="absolute -start-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-e-full bg-[var(--dash-lime)]" />}
              <pg.icon className={cn('size-4 shrink-0', view === pg.id && 'text-primary')} />
              <span className="min-w-0 flex-1 truncate">{pg.label}</span>
              {pg.id === 'inbox' && inboxBadge > 0 && (
                <span aria-label={`${inboxBadge} waiting for you`} className="grid min-w-5 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)]">{inboxBadge}</span>
              )}
              {pg.id === 'plans' && pendingPlanRequests > 0 && (
                <span aria-label={`${pendingPlanRequests} plan requests waiting`} className="grid min-w-5 shrink-0 place-items-center rounded-full bg-[var(--dash-lime)] px-1 text-[10px] font-bold leading-5 text-[var(--dash-banner)]">{pendingPlanRequests}</span>
              )}
            </button>
          ))}
          <div className="mt-5 space-y-1 border-t border-white/15 pt-4">
            <a href="/owner/signups" className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/75 transition hover:bg-white/10 hover:text-white">
              <Users className="size-4 shrink-0" /> Signups
            </a>
            <a href="/dashboard/billing/manual" className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/75 transition hover:bg-white/10 hover:text-white">
              <CreditCard className="size-4 shrink-0" /> Manual billing
            </a>
            <a href="/dashboard" className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/75 transition hover:bg-white/10 hover:text-white">
              <LayoutGrid className="size-4 shrink-0" /> My dashboard
            </a>
          </div>
        </nav>
        <div className="space-y-1 border-t border-white/15 p-3">
          <button type="button" onClick={toggleTheme} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/75 transition hover:bg-white/10 hover:text-white">
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />} {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <button type="button" onClick={onLogout}
            className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-white/75 transition hover:bg-white/10 hover:text-white">
            <LogOut className="size-4" /> Logout
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      {/* Header (mobile title + refresh; desktop page title) */}
      <header className="sticky top-0 z-40 border-b border-hairline bg-[var(--dash-cream)]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2 sm:min-h-16 sm:px-6 md:px-8">
          <div className="flex items-center gap-3 md:hidden">
            <span className="grid size-9 place-items-center rounded-xl bg-[var(--dash-sidebar)] text-[var(--dash-lime)]">
              <Crown className="size-5" />
            </span>
            <h1 className="font-display text-base font-bold tracking-tight">BurFlow owner</h1>
          </div>
          <p className="hidden min-w-0 truncate text-sm font-semibold tracking-tight md:block">{pageMeta.label}</p>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              onClick={() => { loadData(); loadRequests(); }}
              disabled={loading}
              className="flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-xs font-semibold text-foreground transition hover:bg-surface-2 disabled:opacity-50"
            >
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} /> Refresh
            </button>
            <button type="button" onClick={toggleTheme} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
              className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground md:hidden">
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span className="sr-only">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button type="button" onClick={onLogout} aria-label="Logout"
              className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground md:hidden">
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
        {/* Mobile page nav: big tappable chips, scrollable */}
        <nav aria-label="Owner pages" className="flex gap-2 overflow-x-auto px-4 pb-3 md:hidden">
          {OWNER_PAGES.map((pg) => (
            <button
              key={pg.id}
              type="button"
              aria-current={view === pg.id ? 'page' : undefined}
              onClick={() => setView(pg.id)}
              className={cn('inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition',
                view === pg.id ? 'border-transparent bg-[var(--dash-sidebar)] text-white' : 'border-hairline bg-surface text-foreground')}
            >
              <pg.icon className="size-4" /> {pg.label}
              {pg.id === 'inbox' && inboxBadge > 0 && <span className="rounded-full bg-[var(--dash-lime)] px-1.5 text-[11px] font-bold text-[var(--dash-banner)]">{inboxBadge}</span>}
              {pg.id === 'plans' && pendingPlanRequests > 0 && <span className="rounded-full bg-[var(--dash-lime)] px-1.5 text-[11px] font-bold text-[var(--dash-banner)]">{pendingPlanRequests}</span>}
            </button>
          ))}
          <a href="/owner/signups" className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">
            <Users className="size-4" /> Signups
          </a>
          <a href="/dashboard/billing/manual" className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">
            <CreditCard className="size-4" /> Manual billing
          </a>
        </nav>
      </header>

      <main className="dash-main owner-main mx-auto w-full max-w-6xl flex-1 space-y-4 px-4 py-5 sm:px-6 sm:py-8 md:px-8">
        {/* Banner head, Command Centre reference */}
        <div className="rounded-3xl bg-[var(--dash-banner)] p-5 text-white shadow-soft sm:p-6">
          <h1 className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl">{pageMeta.label}</h1>
          <p className="mt-1 text-sm text-white/80">{pageMeta.sub}</p>
        </div>
        {view === 'inbox' ? (
          <OwnerInbox />
        ) : (
        <>
        {/* Loading */}
        {loading && (
          <div className="animate-pulse space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-28 rounded-3xl border border-hairline bg-surface shadow-soft" />
              ))}
            </div>
            <div className="h-12 rounded-xl border border-hairline bg-surface" />
            <div className="space-y-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-28 rounded-3xl border border-hairline bg-surface shadow-soft" />
              ))}
            </div>
          </div>
        )}

        {/* Error */}
        {error && !loading && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-300/20 bg-error-300/10 px-5 py-4">
            <AlertTriangle className="size-5 shrink-0 text-error-300" />
            <p className="min-w-0 flex-1 text-sm">{error}</p>
            <button type="button" onClick={() => { loadData(); loadRequests(); }} className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">
              Retry
            </button>
          </div>
        )}
        {/* Needs your attention — only shown when something is waiting */}
        {view === 'overview' && !loading && attentionItems.length > 0 && (
          <section aria-labelledby="owner-attention-heading" className="rounded-3xl border border-primary/30 bg-primary/5 p-5 sm:p-6">
            <h2 id="owner-attention-heading" className="font-display text-[15px] font-bold tracking-tight">Needs your attention</h2>
            <ul className="mt-4 space-y-3">
              {attentionItems.map((item) => (
                <li key={item.key} className="flex flex-wrap items-center gap-3 rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/20 text-base font-bold tabular-nums text-primary">{item.count}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-foreground">{item.count} {item.title}</span>
                    <span className="block text-xs leading-relaxed text-muted-foreground">{item.detail}</span>
                  </span>
                  <button type="button" onClick={item.onAction} className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary transition hover:bg-primary/20">
                    {item.actionLabel}
                  </button>
                </li>
              ))}
            </ul>
            {(error || requestsError || inboxWaitingError) && (
              <p className="mt-3 text-xs text-muted-foreground">Some counts may be missing because part of the page did not load — retry before acting on them.</p>
            )}
          </section>
        )}


        {/* Owner Command Centre (Burhan 2026-12-30) — same style as
            business Command Centre, existing colors, measured-or-null. */}
        {view === 'overview' && !loading && (() => {
          const cc = ownerCommandView(statsOk ? platformStats : null, {
            planRequests: pendingPlanRequests,
            tickets: inboxWaiting?.tickets ?? 0,
            payments: inboxWaiting?.payments ?? 0,
            known: waitingKnown,
          });
          const fmt = (v: number | null) => v === null ? '—' : v.toLocaleString();
          const pc = (v: number | null) => v === null ? 'not measured yet' : `${v}%`;
          const go = (t: string) => t === 'inbox' ? setView('inbox') : scrollToId(t === 'health' ? 'owner-system-health' : 'owner-businesses');
          return (
          <section aria-label="Owner command centre" className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[15px] font-bold tracking-tight">Command Centre</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Businesses, revenue, waiting, health and analytics in one place.</p>
              </div>
              <span className={cn('rounded-full px-3 py-1.5 text-xs font-bold', cc.healthScore !== null && cc.healthScore >= 85 ? 'bg-success/20 text-success' : 'bg-primary/20 text-primary')}>
                Health {cc.healthScore === null ? '—' : `${cc.healthScore}/100`} · {cc.healthLabel}
              </span>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
              <BigNumber label="Businesses" value={fmt(cc.businesses)}><p className="mt-1.5 text-xs text-muted-foreground">{fmt(cc.active)} active · {pc(cc.paidPct)} on a paid plan</p></BigNumber>
              <BigNumber label="Monthly plan value (estimate)" value={cc.mrr === null ? '—' : formatCurrency(cc.mrr)}><p className="mt-1.5 text-xs text-muted-foreground">Not money collected.{cc.mrrPerPaid !== null ? ` ${formatCurrency(cc.mrrPerPaid)} per paid business.` : ''}</p></BigNumber>
              <BigNumber label="Waiting for you" value={fmt(cc.waitingTotal)} onClick={() => go('inbox')}><p className="mt-1.5 text-xs text-muted-foreground">{cc.waiting.planRequests} plan · {cc.waiting.tickets} support · {cc.waiting.payments} payment proofs</p></BigNumber>
              <BigNumber label="Chats · 30 days" value={fmt(cc.chats30d)}><p className="mt-1.5 text-xs text-muted-foreground">{fmt(cc.growth7d.chats)} in 7 days · {cc.chatsPerBusiness ?? '—'} per business</p></BigNumber>
              <BigNumber label="Leads · 30 days" value={fmt(cc.leads30d)}><p className="mt-1.5 text-xs text-muted-foreground">{pc(cc.chatToLeadPct)} chat→lead · {fmt(cc.growth7d.leads)} in 7 days</p></BigNumber>
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-3">
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Business funnel</h3>
                <div className="mt-3 space-y-3">{cc.funnel.map((f) => (
                  <HBar key={f.label} label={`${f.label} · ${fmt(f.count)}`} value={f.count ?? 0} max={Math.max(cc.businesses ?? 1, 1)} muted={f.label !== 'On a paid plan'} />
                ))}</div>
                {cc.biggestDrop && <p className="mt-3 text-xs text-muted-foreground">Biggest drop: {cc.biggestDrop.from} → {cc.biggestDrop.to} ({cc.biggestDrop.dropPct}% drop).</p>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Alerts</h3>
                <ul className="mt-3 space-y-2">{cc.alerts.map((a) => (
                  <li key={a.text}><button type="button" onClick={() => go(a.target)} className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-start text-sm transition hover:bg-surface">
                    <span className={cn('size-2 shrink-0 rounded-full', a.level === 'action' ? 'bg-error-300' : a.level === 'watch' ? 'bg-primary' : 'bg-success')} />
                    <span>{a.text}</span></button></li>
                ))}</ul>
                <p className="mt-3 text-xs text-muted-foreground">Knowledge coverage {pc(cc.knowledgeCoveragePct)} · {fmt(cc.failedFiles)} failed files · {fmt(cc.noInfo)} businesses with no information.</p>
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Busiest businesses</h3>
                {cc.topBusinesses.length === 0
                  ? <p className="mt-3 text-sm text-muted-foreground">No business has had a visitor chat yet.</p>
                  : <ul className="mt-2 space-y-1">{cc.topBusinesses.map((t) => (
                    <li key={t.id}><button type="button" onClick={() => jumpToBusinesses({ search: t.id })} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 text-start text-sm transition hover:bg-surface">
                      <span className="min-w-0 truncate font-semibold"><bdi>{t.name}</bdi></span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{t.conversations.toLocaleString()} chats{t.sharePct !== null ? ` · ${t.sharePct}%` : ''}</span>
                    </button></li>))}</ul>}
              </div>
            </div>
          </section>);
        })()}

        {/* Owner operations (Burhan 2026-12-30: aur features) —
            churn/trial, usage+LLM cost, errors/latency, gaps,
            top questions, leads, support SLA, audit, alerts. */}
        {view === 'usage' && !loading && (() => {
          const ov = ownerOpsView(statsOk ? platformStats : null, chartTenants);
          const ops = ov.ops;
          const nm = <p className="mt-3 text-sm text-muted-foreground">Not measured yet.</p>;
          const bizBtn = (id: string, name: string | null, right: string) => (
            <button type="button" onClick={() => jumpToBusinesses({ search: id })} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 text-start text-sm transition hover:bg-surface">
              <span className="min-w-0 truncate font-semibold"><bdi>{name || 'Business'}</bdi></span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{right}</span>
            </button>);
          return (
          <section aria-label="Owner operations" className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
            <h2 className="font-display text-[15px] font-bold tracking-tight">Owner operations</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Churn risk, trials, usage and LLM cost, errors, knowledge gaps, support and audit — measured or shown as not measured.</p>
            {ov.alerts.length > 0 && <ul className="mt-4 space-y-2">{ov.alerts.map((a) => (
              <li key={a.text}><button type="button" onClick={() => a.target === 'inbox' ? setView('inbox') : scrollToId(a.target === 'health' ? 'owner-system-health' : 'owner-businesses')} className="flex min-h-11 w-full items-center gap-2 rounded-xl bg-surface-2 px-3 text-start text-sm transition hover:bg-surface">
                <span className={cn('size-2 shrink-0 rounded-full', a.level === 'action' ? 'bg-error-300' : 'bg-primary')} /><span>{a.text}</span></button></li>))}</ul>}
            <div className="mt-4 grid gap-4 lg:grid-cols-3">
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Churn risk & trial expiry</h3>
                {ov.churnRisk.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No business shows a churn-risk signal.</p>
                  : <ul className="mt-2 space-y-1">{ov.churnRisk.map((t) => <li key={t.id}>{bizBtn(t.id, t.name, t.reasons.join(' · '))}</li>)}</ul>}
                {ov.trialExpiry.length > 0 && <p className="mt-3 text-xs text-muted-foreground">Trials ending soon: {ov.trialExpiry.map((t) => `${t.name} (${(t.days ?? 0) < 0 ? 'ended' : `${t.days}d`})`).join(', ')}.</p>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Usage & LLM cost{ops?.period ? ` · ${ops.period}` : ''}</h3>
                {!ops?.usage ? nm : <>
                  <p className="mt-3 text-sm"><strong>{formatCurrency(ops.usage.costUsd)}</strong> recorded LLM cost · {ops.usage.messages.toLocaleString()} messages · {ops.usage.tokens.toLocaleString()} tokens</p>
                  <p className="mt-1 text-xs text-muted-foreground">{ov.costPerBusiness !== null ? `${formatCurrency(ov.costPerBusiness)} per business` : ''}{ov.costPerChat !== null ? ` · ${formatCurrency(ov.costPerChat)} per message` : ''}</p>
                  <ul className="mt-2 space-y-1">{ov.usageShare.map((u) => <li key={u.id}>{bizBtn(u.id, u.name, `${formatCurrency(u.costUsd)}${u.sharePct !== null ? ` · ${u.sharePct}%` : ''}`)}</li>)}</ul></>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Errors & latency · 7 days</h3>
                {ops?.unavailable7d == null && !ops?.latency7d ? nm : <>
                  <p className="mt-3 text-sm"><strong>{ops?.unavailable7d ?? '—'}</strong> unavailable/fallback replies{ov.unavailablePct !== null ? ` (${ov.unavailablePct}% of ${ops?.assistantReplies7d?.toLocaleString()} replies)` : ''}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{ops?.latency7d ? `Reply latency avg ${(ops.latency7d.avgMs / 1000).toFixed(1)}s · slowest ${(ops.latency7d.maxMs / 1000).toFixed(1)}s · ${ops.latency7d.samples.toLocaleString()} measured replies` : 'Latency not measured yet.'}</p></>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Knowledge gaps per business</h3>
                {ops?.knowledgeGaps == null ? nm : <>
                  <p className="mt-3 text-sm"><strong>{ops.knowledgeGaps.toLocaleString()}</strong> unanswered questions waiting</p>
                  <ul className="mt-2 space-y-1">{(ops.gapsByBusiness ?? []).map((g) => <li key={g.id}>{bizBtn(g.id, g.name, `${g.gaps} gaps`)}</li>)}</ul></>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Top questions & leads · 30 days</h3>
                {!ops?.topQuestions?.length && !ops?.leadsByBusiness?.length ? nm : <>
                  <ul className="mt-2 space-y-1">{(ops?.topQuestions ?? []).map((q) => (
                    <li key={q.question} className="flex min-h-11 items-center justify-between gap-3 px-2 text-sm"><span dir="auto" className="min-w-0 truncate">{q.question}</span><span className="shrink-0 tabular-nums text-muted-foreground">{q.asks}×</span></li>))}</ul>
                  <ul className="mt-2 space-y-1">{(ops?.leadsByBusiness ?? []).map((l) => <li key={l.id}>{bizBtn(l.id, l.name, `${l.leads} leads`)}</li>)}</ul>
                  {ov.planValuePerLead !== null && <p className="mt-2 text-xs text-muted-foreground">Monthly plan value (estimate) per lead: {formatCurrency(ov.planValuePerLead)} — not money collected.</p>}</>}
              </div>
              <div className="rounded-2xl bg-surface-2 p-4">
                <h3 className="text-sm font-bold">Support SLA & audit log</h3>
                {!ops?.support && !ops?.auditRecent?.length ? nm : <>
                  {ops?.support && <button type="button" onClick={() => setView('inbox')} className="mt-2 flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 text-start text-sm transition hover:bg-surface">
                    <span><strong>{ops.support.open}</strong> open tickets{ops.support.openOver24h ? ` · ${ops.support.openOver24h} over 24h` : ''}</span>
                    <span className="shrink-0 text-muted-foreground">{ov.supportOldestAgeH !== null ? `oldest ${ov.supportOldestAgeH}h` : ''}</span></button>}
                  <ul className="mt-2 space-y-1">{(ops?.auditRecent ?? []).map((a, i) => (
                    <li key={`${a.createdAt}-${i}`} className="flex min-h-11 items-center justify-between gap-3 px-2 text-sm">
                      <span className="min-w-0 truncate">{humanise(a.event)} · {humanise(a.resource)}{a.tenantName ? <> · <bdi>{a.tenantName}</bdi></> : ''}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatDate(a.createdAt)}</span></li>))}</ul></>}
              </div>
            </div>
          </section>);
        })()}

        {/* Subscription Requests */}
        {view === 'plans' && !loading && (
          <div id="owner-plan-requests" className="scroll-mt-24 rounded-3xl border border-hairline bg-surface shadow-soft p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-3">
                <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10">
                  <CreditCard className="size-4 text-primary" />
                </div>
                <h2 className="font-display text-sm font-bold tracking-tight">Plan requests</h2>
                {subRequests.length > 0 && requestTab === 'pending' && (
                  <span className="rounded-full bg-primary/20 px-2 py-0.5 text-xs font-bold text-primary">{subRequests.length}</span>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setRequestTab('pending'); }} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-medium transition ${requestTab === 'pending' ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground'}`}>Waiting for you</button>
                <button onClick={() => { setRequestTab('all'); }} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-medium transition ${requestTab === 'all' ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>All requests</button>
              </div>
            </div>
            {requestsTotal !== null && !requestsLoading && !requestsError
              && requestsTotal > (requestTab === 'pending' ? subRequests : allSubRequests).length && (
              <p className="mb-3 text-xs text-muted-foreground">
                Showing {(requestTab === 'pending' ? subRequests : allSubRequests).length} of {requestsTotal.toLocaleString()} {requestTab === 'pending' ? 'waiting requests — oldest first, decide these to reach the rest' : 'requests — newest first'}.
              </p>
            )}
            {requestsError && !requestsLoading ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-error-300/20 bg-error-300/10 px-4 py-3">
                <AlertTriangle className="size-5 shrink-0 text-error-300" />
                <p className="min-w-0 flex-1 text-sm">Plan requests could not be loaded ({requestsError}). An empty list here would not mean nobody is waiting.</p>
                <button type="button" onClick={() => loadRequests()} className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold">Retry</button>
              </div>
            ) : requestsLoading ? (
              <div className="flex items-center justify-center py-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
            ) : (requestTab === 'pending' ? subRequests : allSubRequests).length === 0 ? (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                {requestTab === 'pending' ? 'Nobody is waiting for a plan decision.' : 'No plan requests yet.'}
                <a href="/owner/signups" className="font-semibold text-primary hover:underline">See new signups</a>
              </p>
            ) : (
              <div className="space-y-3">
                {(requestTab === 'pending' ? subRequests : allSubRequests).map((req: any) => (
                  <div key={req.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-surface px-4 py-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium truncate">{req.user_email}</p>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${req.status === 'pending' ? 'bg-primary/20 text-primary' : req.status === 'approved' ? 'bg-success/20 text-success' : 'bg-error-300/20 text-error-300'}`}>{requestStatusLabel(req.status)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">Wants the <strong className="text-foreground">{planLabel(req.requested_plan)}</strong> plan{req.billing_period ? `, paid ${['year', 'yearly', 'annual'].includes(req.billing_period) ? 'yearly' : 'monthly'}` : ''}{req.user_name ? ` · ${req.user_name}` : ''}</p>
                      <p className="text-xs text-muted-foreground/60 mt-0.5">{req.created_at ? new Date(req.created_at).toLocaleString() : ''}</p>
                    </div>
                    {req.status === 'pending' && (
                      <div className="flex gap-2">
                        <button type="button" disabled={requestAction === req.id} aria-busy={requestAction === req.id} onClick={() => handleApproveRequest(req.id, `\u2068${req.user_email}\u2069 · ${planLabel(req.requested_plan)} plan`)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-success/20 px-4 py-1.5 text-sm font-semibold text-success hover:bg-success/30 transition disabled:opacity-50">{requestAction === req.id ? <><Loader2 className="size-4 animate-spin" /> Working…</> : 'Approve & start plan'}</button>
                        <button type="button" disabled={requestAction === req.id} aria-busy={requestAction === req.id} onClick={() => handleRejectRequest(req.id, `\u2068${req.user_email}\u2069 · ${planLabel(req.requested_plan)} plan`)} className="inline-flex min-h-11 items-center rounded-lg bg-error-300/20 px-4 py-1.5 text-sm font-semibold text-error-300 hover:bg-error-300/30 transition disabled:opacity-50">Reject</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!loading && (view === 'health' || view === 'usage' || view === 'plans') && (
          <OwnerPowers
            key={view}
            section={view}
            notify={addToast}
            initialTenants={chartOk ? { tenants: chartTenants, total: chartTotal } : null}
            onShowPastDue={() => jumpToBusinesses({ status: 'past_due' })}
          />
        )}

        {/* Add a business — kept above the ONE business list
            (AdminCommandCentre below); its own duplicate
            search/list was removed 2027-01-02. */}
        {view === 'businesses' && !loading && (
          <div id="owner-businesses" className="flex scroll-mt-24 flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">Open a business in the list below to see its plan, payment state and how much it is using — or add one yourself.</p>
            <button
              type="button"
              aria-expanded={showAddTenant}
              onClick={() => setShowAddTenant(!showAddTenant)}
              className="flex h-12 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-5 text-sm font-semibold text-primary transition hover:bg-primary/20"
            >
              <Building2 className="size-4" />
              Add a business
            </button>
          </div>
        )}
        {/* Add Tenant Form */}
        {view === 'businesses' && showAddTenant && (
          <form onSubmit={handleAddTenant} className="rounded-2xl border border-primary/30 bg-surface p-6">
            <h3 className="mb-1 font-display text-[15px] font-bold tracking-tight">Add a business</h3>
            <p className="mb-4 text-sm text-muted-foreground">Creates their account for them. They sign in with the email and password you set here.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-name" className="text-xs font-medium text-muted-foreground">Business name</label>
                <input
                  id="owner-create-tenant-name"
                  dir="auto"
                  type="text"
                  value={addTenantName}
                  onChange={(e) => setAddTenantName(e.target.value)}
                  placeholder="Acme Corp"
                  className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="owner-create-owner-email" className="text-xs font-medium text-muted-foreground">Business owner's email</label>
                <input
                  id="owner-create-owner-email"
                  type="email"
                  value={addTenantEmail}
                  onChange={(e) => setAddTenantEmail(e.target.value)}
                  placeholder="admin@acme.com"
                  autoComplete="off"
                  className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-password" className="text-xs font-medium text-muted-foreground">Password</label>
                <input
                  id="owner-create-tenant-password"
                  type="password"
                  value={addTenantPassword}
                  onChange={(e) => setAddTenantPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-plan" className="text-xs font-medium text-muted-foreground">Plan</label>
                <select
                  id="owner-create-tenant-plan"
                  value={addTenantPlan}
                  onChange={(e) => setAddTenantPlan(e.target.value as PlanId)}
                  className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {PLAN_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="submit"
                disabled={addTenantLoading}
                className="flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50"
              >
                {addTenantLoading ? "Creating…" : "Create business"}
              </button>
              <button
                type="button"
                onClick={() => setShowAddTenant(false)}
                className="h-10 rounded-xl border border-hairline px-5 text-sm text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {/* Admin Command Centre A+B: Table/Grid over every business
            owner with per-tenant powers (kill switch, read-only
            snapshot, rescan, quota/plan override), announcement,
            feature flags, audit log and CSV export. */}
        {!loading && (view === 'businesses' || view === 'flags' || view === 'announcements' || view === 'audit') && (
          <AdminCommandCentre
            key={`${view}-${businessSeed.nonce}`}
            section={view === 'businesses' ? 'tenants' : view}
            initialSearch={view === 'businesses' ? businessSeed.search : ''}
            initialStatus={view === 'businesses' ? businessSeed.status : ''}
            notify={addToast}
            initialTenants={chartOk ? { tenants: chartTenants, total: chartTotal } : null}
            onChanged={() => { void loadData(); }}
          />
        )}

        {/* Headline numbers + charts. A failed load shows a dash, never zero. */}
        {!loading && (view === 'overview' || view === 'health') && (
          <>
          {view === 'overview' && (<>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <BigNumber label="Businesses signed up" value={statsOk && platformStats ? platformStats.totalTenants.toLocaleString() : '—'}>
              <p className="mt-1.5 text-xs text-muted-foreground">{statsOk && platformStats ? `${platformStats.totalConversations.toLocaleString()} visitor chats (${(platformStats.conversations7d ?? 0).toLocaleString()} in 7 days) · ${(platformStats.totalLeads ?? 0).toLocaleString()} leads captured (${(platformStats.leads7d ?? 0).toLocaleString()} in 7 days)` : 'Could not load — retry above.'}</p>
            </BigNumber>
            <BigNumber label="Active businesses" value={statsOk && platformStats ? platformStats.activeSubscriptions.toLocaleString() : '—'}>
              <p className="mt-1.5 text-xs text-muted-foreground">{statsOk && platformStats ? `${platformStats.trialSubscriptions} on trial · ${platformStats.pastDueSubscriptions ?? 0} payment overdue · ${platformStats.cancelledSubscriptions ?? 0} cancelled or ended · ${(platformStats.activeConversations ?? 0).toLocaleString()} chats active in the last 30 minutes` : 'Could not load — retry above.'}</p>
            </BigNumber>
            <BigNumber label="Monthly plan value (estimate)" value={statsOk && platformStats ? formatCurrency(platformStats.mrr) : '—'}>
              <p className="mt-1.5 text-xs text-muted-foreground">List prices of active plans, annual plans at yearly price ÷ 12 — not money collected.{statsOk && platformStats && (platformStats.mrrUnknownIntervalCount ?? 0) > 0 ? ` ${platformStats.mrrUnknownIntervalCount} active ${platformStats.mrrUnknownIntervalCount === 1 ? 'plan has' : 'plans have'} no recorded billing interval and ${platformStats.mrrUnknownIntervalCount === 1 ? 'is' : 'are'} counted at the monthly list price.` : ''}</p>
            </BigNumber>
            <BigNumber label="Waiting items" value={waitingKnown ? waitingTotal.toLocaleString() : '—'} onClick={() => (inboxWaiting && inboxWaiting.tickets + inboxWaiting.payments > 0 ? setView('inbox') : scrollToId('owner-plan-requests'))}>
              <p className="mt-1.5 text-xs text-muted-foreground">{waitingKnown ? `${pendingPlanRequests} plan requests · ${inboxWaiting?.tickets ?? 0} support · ${inboxWaiting?.payments ?? 0} payment proofs — tap to open` : 'Could not load every queue — retry above.'}</p>
            </BigNumber>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6 lg:col-span-2" aria-label="New businesses per day">
              <h2 className="font-display text-base font-bold tracking-tight">New businesses per day</h2>
              <p className="mb-4 mt-0.5 text-xs text-muted-foreground">Last 14 days, from business signup dates.{cappedNote}</p>
              {chartOk === false
                ? <p className="py-8 text-center text-sm text-muted-foreground">Signup dates could not be loaded — this is not an empty chart. Retry above.</p>
                : <DayBars data={signupDays.map((d) => d.count)} labels={signupDays.map((d) => d.label)} emptyText="No new businesses in the last 14 days." />}
            </section>
            <section className="grid place-items-center rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Plan mix">
              <Donut
                percent={planTotal > 0 ? (paidCount / planTotal) * 100 : null}
                label="On a paid plan"
                sub={planTotal > 0 ? `${paidCount} of ${planTotal} businesses` : chartOk === false && !platformStats?.planDistribution ? 'Could not load — retry above.' : 'No businesses yet.'}
              />
            </section>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Businesses by plan">
              <h2 className="mb-4 font-display text-base font-bold tracking-tight">Businesses by plan</h2>
              {planTotal === 0
                ? <p className="text-sm text-muted-foreground">{chartOk === false && !platformStats?.planDistribution ? 'Plan numbers could not be loaded. Retry above.' : 'No businesses yet.'}</p>
                : <div className="space-y-3">{planCounts.map((plan) => (
                    <HBar key={plan.id} label={plan.label} value={plan.count} max={Math.max(...planCounts.map((x) => x.count), 1)} muted={plan.id === 'free'} />
                  ))}</div>}
            </section>
            <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Businesses by payment state">
              <h2 className="mb-1 font-display text-base font-bold tracking-tight">Businesses by payment state</h2>
              <p className="mb-4 text-xs text-muted-foreground">From the businesses loaded below.{cappedNote}</p>
              {chartOk === false
                ? <p className="text-sm text-muted-foreground">Payment states could not be loaded. Retry above.</p>
                : statusCounts.length === 0
                  ? <p className="text-sm text-muted-foreground">No businesses yet.</p>
                  : <div className="space-y-3">{statusCounts.map((st) => (
                      <HBar key={st.label} label={st.label} value={st.count} max={Math.max(...statusCounts.map((x) => x.count), 1)} muted={st.label !== 'Active'} />
                    ))}</div>}
            </section>
          </div>

          </>)}
          {view === 'health' && (<>
          {/* System & billing health — the overview payload's own
              fields, not a vague one-liner. */}
          <section id="owner-system-health" aria-label="System and billing health" className="scroll-mt-24 rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-base font-bold tracking-tight">System & billing health</h2>
              {platformStats?.generatedAt && (
                <p className="text-xs text-muted-foreground">Checked {new Date(platformStats.generatedAt).toLocaleTimeString()}</p>
              )}
            </div>
            {platformStats?.system || platformStats?.whop || platformStats?.knowledge ? (
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-4">
                <div className="rounded-2xl bg-surface-2 p-4">
                  <dt className="text-[13px] text-muted-foreground">BurFlow</dt>
                  <dd className="mt-1 font-semibold">
                    {platformStats?.system ? (
                      <span className={platformStats.system.status === 'ok' ? 'text-success' : 'text-error-300'}>
                        {platformStats.system.status === 'ok' ? 'Working' : humanise(platformStats.system.status)}
                      </span>
                    ) : '—'}
                  </dd>
                  {platformStats?.system && (
                    <dd className="mt-0.5 text-xs text-muted-foreground">
                      Running {formatUptime(platformStats.system.uptimeSeconds)}
                      {platformStats.system.dbLatencyMs != null ? ` · database ${platformStats.system.dbLatencyMs}ms` : ' · database unreachable'}
                      {platformStats.system.version ? ` · ${platformStats.system.version}` : ''}
                    </dd>
                  )}
                </div>
                <div className="rounded-2xl bg-surface-2 p-4">
                  <dt className="text-[13px] text-muted-foreground">Paid checkout</dt>
                  <dd className="mt-1 font-semibold">
                    {platformStats?.whop ? (
                      <span className={platformStats.whop.ready ? 'text-success' : 'text-primary'}>
                        {platformStats.whop.ready ? 'Ready to sell' : 'Not ready to sell yet'}
                      </span>
                    ) : '—'}
                  </dd>
                  {platformStats?.whop && (
                    <dd className="mt-0.5 text-xs text-muted-foreground">
                      Checkout links {platformStats.whop.checkoutConfigured}/{platformStats.whop.checkoutTotal} · plan IDs {platformStats.whop.planIdsConfigured}/{platformStats.whop.checkoutTotal} · payment webhook {platformStats.whop.webhookSecretSet ? 'set' : 'missing'}
                    </dd>
                  )}
                </div>
                <div className="rounded-2xl bg-surface-2 p-4">
                  <dt className="text-[13px] text-muted-foreground">Business information files</dt>
                  <dd className="mt-1 font-semibold">
                    {platformStats?.knowledge ? `${platformStats.knowledge.documentsTotal.toLocaleString()} added` : '—'}
                  </dd>
                  {platformStats?.knowledge && (
                    <dd className="mt-0.5 text-xs text-muted-foreground">
                      {platformStats.knowledge.documentsFailed > 0
                        ? <span className="text-error-300">{platformStats.knowledge.documentsFailed} failed — those agents cannot use them. </span>
                        : 'None failed. '}
                      {platformStats.knowledge.documentsProcessing > 0 ? `${platformStats.knowledge.documentsProcessing} still processing. ` : ''}
                      {platformStats.knowledge.tenantsWithoutKnowledge} businesses have added nothing yet.
                    </dd>
                  )}
                </div>
                <div className="rounded-2xl bg-surface-2 p-4">
                  <dt className="text-[13px] text-muted-foreground">Team members across businesses</dt>
                  <dd className="mt-1 font-display text-2xl font-bold tabular-nums">{(platformStats?.totalTeamMembers ?? 0).toLocaleString()}</dd>
                  <dd className="mt-0.5 text-xs text-muted-foreground">{(platformStats?.conversations30d ?? 0).toLocaleString()} visitor chats and {(platformStats?.leads30d ?? 0).toLocaleString()} leads in 30 days.</dd>
                </div>
              </dl>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">Health numbers could not be loaded — retry above. Nothing here is shown as zero.</p>
            )}
          </section>

          </>)}
          {view === 'overview' && (<>
          {/* Latest activity — recent conversations/leads and the
              busiest businesses ship in the overview payload; they
              used to be fetched and silently dropped. */}
          {statsOk && platformStats && (
            <div className="grid gap-4 lg:grid-cols-3">
              <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Latest visitor chats">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold tracking-tight">Latest visitor chats</h2>
                  <button type="button" onClick={() => setView('inbox')} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Open inbox</button>
                </div>
                {(platformStats.recentConversations ?? []).length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">No visitor chats yet. When someone talks to a business agent, the newest chats appear here.</p>
                ) : (
                  <ul className="mt-3 space-y-3">
                    {(platformStats.recentConversations ?? []).map((c) => (
                      <li key={c.id} className="min-w-0">
                        <p className="truncate text-sm font-semibold"><bdi>{c.tenantName || 'Business'}</bdi> <span className="font-normal text-muted-foreground">· {c.messageCount} {c.messageCount === 1 ? 'message' : 'messages'} · {formatDate(c.startedAt)}</span></p>
                        {c.lastMessage && <p dir="auto" className="truncate text-xs text-muted-foreground">{c.lastMessage}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Latest leads">
                <h2 className="flex min-h-11 items-center font-display text-base font-bold tracking-tight">Latest leads captured</h2>
                {(platformStats.recentLeads ?? []).length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">No leads captured yet.</p>
                ) : (
                  <ul className="mt-3 space-y-3">
                    {(platformStats.recentLeads ?? []).map((l) => (
                      <li key={l.id} className="min-w-0">
                        <p className="truncate text-sm font-semibold"><bdi>{l.name || l.email || l.phone || 'Lead'}</bdi> <span className="font-normal text-muted-foreground">· <bdi>{l.tenantName || 'Business'}</bdi> · {formatDate(l.createdAt)}</span></p>
                        <p className="truncate text-xs text-muted-foreground">{l.email || l.phone || ''}{l.buyingIntent ? ` · ${humanise(l.buyingIntent)}` : ''}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Busiest businesses">
                <h2 className="flex min-h-11 items-center font-display text-base font-bold tracking-tight">Busiest businesses</h2>
                {(platformStats.topTenants ?? []).filter((t) => t.conversations > 0).length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">No business has had a visitor chat yet.</p>
                ) : (
                  <ul className="mt-1 space-y-1">
                    {(platformStats.topTenants ?? []).filter((t) => t.conversations > 0).map((t) => (
                      <li key={t.id}>
                        <button type="button" onClick={() => jumpToBusinesses({ search: t.id })} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 text-start text-sm transition hover:bg-surface-2">
                          <span className="min-w-0 truncate font-semibold"><bdi>{t.name}</bdi></span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{t.conversations.toLocaleString()} chats</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
          </>)}
          </>
        )}

        </>
        )}
      </main>
      </div>
    </div>
  );
}

export default function OwnerAdminPanel() {
  const [ownerUser, setOwnerUser] = useState<OwnerUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem("owner_token");
    if (!token) {
      setChecking(false);
      return;
    }
    ownerFetch<OwnerUser>("/auth/me")
      .then((user) => setOwnerUser(user))
      .catch(() => {
        localStorage.removeItem("owner_token");
      })
      .finally(() => setChecking(false));
  }, []);

  const handleLogin = (user: OwnerUser) => {
    setOwnerUser(user);
  };

  const handleLogout = () => {
    // Revoke server-side too (bumps token version + revokes refresh
    // sessions): clearing localStorage alone left a copied owner JWT
    // valid until its 24h expiry. Fire-and-forget, UI clears at once.
    try {
      const token = localStorage.getItem("owner_token");
      if (token) {
        fetch(`${API_BASE}/auth/logout`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` },
        }).catch(() => {});
      }
    } catch {}
    localStorage.removeItem("owner_token");
    setOwnerUser(null);
  };

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="text-center">
          <div className="mx-auto mb-4 size-8 animate-spin rounded-full border-2 border-hairline border-t-primary" />
          <p className="text-sm text-muted-foreground">Checking your sign-in…</p>
        </div>
      </div>
    );
  }

  if (!ownerUser) {
    return <LoginView onLogin={handleLogin} />;
  }

  return <AdminPanelView user={ownerUser} onLogout={handleLogout} />;
}
