import { useState, useEffect, useCallback, useRef } from 'react';
import { cn } from '../../../utils/cn';
import { useTheme } from '../../../theme/ThemeProvider';
import OwnerInbox from './OwnerInbox';
import { API_BASE } from '../../../lib/api-client';
import {
  Crown,
  Building2,
  Users,
  CreditCard,
  Search,
  ChevronDown,
  ChevronUp,
  Mail,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Trash2,
  PenLine,
  Calendar,
  MessageSquare,
  FileText,
  Key,
  Shield,
  Zap,
  Pause,
  RotateCcw,
  TrendingUp,
  Hash,
  X,
  Timer,
  LogOut,
  Eye,
  Loader2,
  Inbox,
  Sun,
  Moon,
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

function statusLabel(status: string | null | undefined): string {
  return STATUS_OPTIONS.find((s) => s.id === status)?.label || humanise(status);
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
  generatedAt?: string;
}

interface PlanLimits {
  conversations: number;
  documents: number;
  knowledgeBases: number;
  teamMembers: number;
  apiCalls: number;
  storageMb: number;
  widgets: number;
  analytics: boolean;
  customBranding: boolean;
  prioritySupport: boolean;
}

interface TenantDetail {
  tenant: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    subscriptionStatus: string;
    subscriptionPeriodEnd: string | null;
    customDomain?: string;
    notificationEmail?: string;
    createdAt: string;
    updatedAt?: string;
  };
  owner: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
  } | null;
  subscription: {
    plan: string;
    status: string;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    trialStart: string | null;
    trialEnd: string | null;
    cancelledAt: string | null;
  } | null;
  planLimits: {
    conversations: number;
    documents: number;
    knowledgeBases: number;
    teamMembers: number;
  };
  usage: {
    currentMonth: number;
    history: { date: string; conversations: number; messages: number }[];
  };
  stats: {
    totalConversations: number;
    activeConversations: number;
    totalLeads: number;
    totalKnowledgeBases: number;
    totalDocuments: number;
    documentsByStatus: Record<string, number>;
    teamMembers: number;
    apiKeys: number;
  };
  teamMembers: {
    id: string;
    userId?: string;
    email: string;
    name: string;
    role: string;
    joinedAt?: string;
  }[];
}

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  return fetch(`${API_BASE}/owner${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  }).then(async (res) => {
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || body.message || `Request failed (${res.status})`);
    }
    return res.json();
  });
}

function usagePercent(used: number, limit: number) {
  return Math.round((used / Math.max(limit, 1)) * 100);
}

function planBadgeClasses(plan: string): string {
  switch (plan) {
    case 'starter': return 'bg-info-300/20 text-info-300 border-info-300/30';
    case 'pro': return 'bg-purple-500/20 text-purple-300 border-purple-500/30';
    case 'advanced': return 'bg-warning-300/20 text-warning-300 border-warning-300/30';
    default: return 'bg-surface-2 text-muted-foreground border-hairline';
  }
}

function statusBadgeClasses(status: string): string {
  switch (status) {
    case 'active': return 'bg-success/20 text-success-300 border-success/30';
    case 'trialing': return 'bg-info-300/20 text-info-300 border-info-300/30';
    case 'past_due': return 'bg-warning-300/20 text-warning-300 border-warning-300/30';
    case 'cancelled': return 'bg-error-300/20 text-error-300 border-error-300/30';
    case 'expired': return 'bg-error-300/20 text-error-300 border-error-300/30';
    case 'paused': return 'bg-surface-2 text-muted-foreground border-hairline';
    default: return 'bg-surface-2 text-muted-foreground border-hairline';
  }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '\u2014';
  return new Date(dateStr).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatCurrency(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
    <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cn(
            'flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lift backdrop-blur-sm transition-all',
            t.type === 'success' ? 'border-success/30 bg-success/10 text-success-300' : 'border-error-300/30 bg-error-300/10 text-error-300',
          )}
        >
          {t.type === 'success' ? <CheckCircle className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
          <span className="flex-1">{t.message}</span>
          <button onClick={() => onRemove(t.id)} className="shrink-0 text-muted-foreground hover:text-foreground">
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

function StatTile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-hairline bg-surface p-5">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">{icon}</div>
      <div className="min-w-0">
        <p className="font-display text-xl font-bold tabular-nums">{value}</p>
        <p className="text-xs text-muted-foreground">{label}</p>
        {sub && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground/80">{sub}</p>}
      </div>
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
      const data = await res.json();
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
          <div className="mx-auto mb-4 flex size-16 items-center justify-center rounded-2xl border border-warning-300/30 bg-warning-300/10">
            <Crown className="size-8 text-warning-300" />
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
              autoFocus
              className="h-12 w-full rounded-xl border border-hairline bg-surface-2 px-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-warning-300/50 focus:outline-none focus:ring-1 focus:ring-warning-300/50"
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
                className="h-12 w-full rounded-xl border border-hairline bg-surface-2 px-4 pr-12 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-warning-300/50 focus:outline-none focus:ring-1 focus:ring-warning-300/50"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              >
                {showPassword ? <XCircle className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-warning-300/20 border border-warning-300/30 text-warning-300 font-semibold text-sm transition hover:bg-warning-300/30 disabled:opacity-50 disabled:cursor-not-allowed"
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
  const [view, setView] = useState<'tenants' | 'inbox'>('tenants');
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [platformStats, setPlatformStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null);
  const [tenantDetail, setTenantDetail] = useState<TenantDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const [extendDays, setExtendDays] = useState<Record<string, string>>({});
  const [renameValue, setRenameValue] = useState<Record<string, string>>({});
  const [showRename, setShowRename] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
  const [showPlanDropdown, setShowPlanDropdown] = useState<string | null>(null);
  const [showStatusDropdown, setShowStatusDropdown] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);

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

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tenantsRes, statsRes] = await Promise.allSettled([
        ownerFetch<{ tenants: TenantSummary[]; total: number }>('/tenants?limit=100'),
        ownerFetch<PlatformStats>('/overview'),
      ]);
      if (tenantsRes.status === 'fulfilled') setTenants(tenantsRes.value.tenants || []);
      if (statsRes.status === 'fulfilled') setPlatformStats(statsRes.value);
      // A failed load must never look like "no businesses" or zero numbers.
      const failed = [
        tenantsRes.status === 'rejected' ? 'the business list' : null,
        statsRes.status === 'rejected' ? 'the headline numbers' : null,
      ].filter(Boolean);
      if (failed.length) {
        setError(`Could not load ${failed.join(' and ')}. Anything missing below is a loading problem, not a zero — retry before acting.`);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load owner data');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRequests = useCallback(async (status?: string) => {
    setRequestsLoading(true);
    try {
      if (requestTab === 'all') {
        const res = await ownerFetch<{ requests: any[] }>('/requests/all');
        setAllSubRequests(res.requests || []);
      } else {
        const res = await ownerFetch<{ requests: any[] }>(`/requests/list?status=${status || 'pending'}`);
        setSubRequests(res.requests || []);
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

  const loadDetail = useCallback(async (tenantId: string) => {
    setDetailLoading(true);
    try {
      const detail = await ownerFetch<TenantDetail>(`/tenants/${tenantId}`);
      setTenantDetail(detail);
      setSelectedTenantId(tenantId);
    } catch (err: any) {
      addToast(err.message || 'Could not load this business', 'error');
    } finally {
      setDetailLoading(false);
    }
  }, [addToast]);

  const closeDetail = () => {
    setSelectedTenantId(null);
    setTenantDetail(null);
  };

  const runAction = async (
    tenantId: string,
    actionKey: string,
    apiCall: () => Promise<void>,
    successMsg: string,
  ) => {
    setActionLoading(actionKey);
    try {
      await apiCall();
      addToast(successMsg, 'success');
      await loadData();
      if (selectedTenantId === tenantId) await loadDetail(tenantId);
    } catch (err: any) {
      addToast(err.message || 'Action failed', 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handlePlanChange = (tenantId: string, plan: PlanId) => {
    setShowPlanDropdown(null);
    runAction(tenantId, `plan-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/plan`, { method: 'POST', body: JSON.stringify({ plan }) }),
      `Plan changed to ${planLabel(plan)}`,
    );
  };

  const handleStatusChange = (tenantId: string, status: SubStatus) => {
    setShowStatusDropdown(null);
    runAction(tenantId, `status-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
      `Payment state changed to ${statusLabel(status)}`,
    );
  };

  const handleExtend = (tenantId: string) => {
    const days = parseInt(extendDays[tenantId], 10);
    if (isNaN(days) || days <= 0) {
      addToast('Please enter a valid number of days', 'error');
      return;
    }
    runAction(tenantId, `extend-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/extend`, { method: 'POST', body: JSON.stringify({ days }) }),
      `Extended by ${days} days`,
    );
    setExtendDays((prev) => ({ ...prev, [tenantId]: '' }));
  };

  const handleCancel = (tenantId: string) => {
    setConfirmCancel(null);
    runAction(tenantId, `cancel-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/cancel`, { method: 'POST' }),
      'Subscription cancelled',
    );
  };

  const handleReactivate = (tenantId: string) => {
    runAction(tenantId, `reactivate-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/reactivate`, { method: 'POST' }),
      'Subscription reactivated',
    );
  };

  const handleRename = (tenantId: string) => {
    const name = renameValue[tenantId]?.trim();
    if (!name) {
      addToast('Please enter a name', 'error');
      return;
    }
    setShowRename(null);
    runAction(tenantId, `rename-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}/rename`, { method: 'POST', body: JSON.stringify({ name }) }),
      'Business renamed',
    );
  };

  const handleDelete = (tenantId: string) => {
    setShowDeleteConfirm(null);
    runAction(tenantId, `delete-${tenantId}`, () =>
      ownerFetch(`/tenants/${tenantId}`, { method: 'DELETE' }),
      'Business deleted',
    );
  };

  const handleAddTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTenantName.trim() || !addTenantEmail.trim() || !addTenantPassword.trim()) {
      addToast('Please fill in all fields', 'error');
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
    if (!window.confirm(`Approve this plan request${label ? ` (${label})` : ''}? Their plan will start straight away.`)) return;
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
    if (!window.confirm(`Reject this plan request${label ? ` (${label})` : ''}? Their plan will not start.`)) return;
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

  const filteredTenants = tenants
    .filter((t) => {
      if (planFilter && t.plan.toLowerCase() !== planFilter) return false;
      if (statusFilter && t.subscriptionStatus.toLowerCase() !== statusFilter) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        t.name.toLowerCase().includes(q) ||
        t.ownerEmail.toLowerCase().includes(q) ||
        t.ownerName.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'conversations') return b.conversationsCount - a.conversationsCount;
      if (sortBy === 'leads') return (b.leadsCount || 0) - (a.leadsCount || 0);
      if (sortBy === 'usage') return (b.usageThisMonth || 0) - (a.usageThisMonth || 0);
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

  const isBusy = (key: string) => actionLoading === key;

  // "Needs your attention" — counts come only from data already loaded
  // above. If a load failed, we say so instead of claiming all clear.
  const scrollToId = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const pendingPlanRequests = (requestTab === 'pending' ? subRequests : allSubRequests).filter((r: any) => r.status === 'pending').length;
  const paymentOverdue = platformStats?.pastDueSubscriptions ?? tenants.filter((t) => t.subscriptionStatus === 'past_due').length;
  const failedFiles = platformStats?.knowledge?.documentsFailed ?? tenants.reduce((sum, t) => sum + (t.failedDocuments ?? 0), 0);
  const businessesWithoutInfo = platformStats?.knowledge?.tenantsWithoutKnowledge;
  const systemProblem = platformStats?.system ? platformStats.system.status !== 'ok' : false;
  const attentionCheckComplete = !loading && !requestsLoading && !error && !requestsError && !!platformStats;
  const attentionItems: { key: string; count: number; title: string; detail: string; actionLabel: string; onAction: () => void }[] = [];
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
    onAction: () => { setStatusFilter('past_due'); scrollToId('owner-businesses'); },
  });
  if (failedFiles > 0) attentionItems.push({
    key: 'failed-files', count: failedFiles,
    title: failedFiles === 1 ? 'business file failed to load' : 'business files failed to load',
    detail: 'Their agent cannot use those files until they are added again. The business cards below show which ones failed.',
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

  return (
    <div className="dash-shell min-h-screen bg-background text-foreground">
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-hairline bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:h-16 sm:flex-nowrap sm:px-6 sm:py-0">
          <div className="flex items-center gap-3">
            <div className="flex size-9 items-center justify-center rounded-xl border border-warning-300/30 bg-warning-300/10">
              <Crown className="size-5 text-warning-300" />
            </div>
            <div>
              <h1 className="font-display text-base font-bold tracking-tight sm:text-lg">BurFlow owner panel</h1>
              <p className="hidden text-xs text-muted-foreground sm:block">Welcome back, {user.name} — what needs you comes first.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              onClick={() => setView('tenants')}
              className={cn('flex items-center gap-1.5 min-h-11 rounded-xl px-3 py-2.5 text-xs font-medium transition', view === 'tenants' ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground')}
            >
              <Building2 className="size-3.5" /> Businesses
            </button>
            <button
              onClick={() => setView('inbox')}
              className={cn('flex items-center gap-1.5 min-h-11 rounded-xl px-3 py-2.5 text-xs font-medium transition', view === 'inbox' ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground')}
            >
              <Inbox className="size-3.5" /> Support & payments
            </button>
            <a
              href="/owner/signups"
              className="flex min-h-11 items-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-medium text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
            >
              <Users className="size-3.5" /> Signups
            </a>
            <button
              onClick={toggleTheme}
              className="flex items-center gap-1.5 rounded-xl border border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button
              onClick={onLogout}
              className="flex items-center gap-2 rounded-xl border border-hairline bg-surface px-4 py-2 text-sm text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
            >
              <LogOut className="size-4" />
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="dash-main mx-auto max-w-7xl space-y-4 px-4 py-5 sm:space-y-6 sm:px-6 sm:py-8">
        {view === 'inbox' ? (
          <OwnerInbox />
        ) : (
        <>
        {/* Loading */}
        {loading && (
          <div className="animate-pulse space-y-6">
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-28 rounded-2xl border border-hairline bg-surface" />
              ))}
            </div>
            <div className="h-12 rounded-xl border border-hairline bg-surface" />
            <div className="space-y-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-28 rounded-2xl border border-hairline bg-surface" />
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
        {/* Needs your attention — first thing on the page */}
        {!loading && (
          <section aria-labelledby="owner-attention-heading" className="rounded-2xl border border-warning-300/30 bg-warning-300/5 p-5 sm:p-6">
            <h2 id="owner-attention-heading" className="font-display text-lg font-bold tracking-tight">Needs your attention</h2>
            <p className="mt-1 text-sm text-muted-foreground">Anything waiting on you, before the numbers. Each item takes you straight to where you deal with it.</p>
            {attentionItems.length > 0 ? (
              <ul className="mt-4 space-y-3">
                {attentionItems.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-hairline bg-surface px-4 py-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-full bg-warning-300/20 text-base font-bold tabular-nums text-warning-300">{item.count}</span>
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
            ) : attentionCheckComplete ? (
              <p className="mt-4 flex items-center gap-2 rounded-xl border border-hairline bg-surface px-4 py-3 text-sm font-medium text-foreground">
                <CheckCircle className="size-4 shrink-0 text-success-300" /> All clear — no plan requests waiting, no overdue payments, and no failed files right now.
              </p>
            ) : (
              <p className="mt-4 rounded-xl border border-dashed border-hairline bg-surface px-4 py-3 text-sm text-muted-foreground">
                We could not finish checking what needs you, so this is not an all-clear. Use Retry above, then look again.
              </p>
            )}
            {(error || requestsError) && attentionItems.length > 0 && (
              <p className="mt-3 text-xs text-muted-foreground">Some counts may be missing because part of the page did not load — retry before acting on them.</p>
            )}
          </section>
        )}

        {/* Subscription Requests */}
        {!loading && (
          <div id="owner-plan-requests" className="scroll-mt-24 rounded-2xl border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-3">
                <div className="flex size-8 items-center justify-center rounded-lg bg-warning-300/10">
                  <CreditCard className="size-4 text-warning-300" />
                </div>
                <div><h2 className="font-display text-sm font-bold tracking-tight">Plan requests</h2><p className="mt-0.5 text-xs text-muted-foreground">People asking to start a paid plan. Approving starts their plan straight away.</p></div>
                {subRequests.length > 0 && requestTab === 'pending' && (
                  <span className="rounded-full bg-warning-300/20 px-2 py-0.5 text-xs font-bold text-warning-300">{subRequests.length}</span>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setRequestTab('pending'); }} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-medium transition ${requestTab === 'pending' ? 'bg-warning-300/20 text-warning-300' : 'text-muted-foreground hover:text-foreground'}`}>Waiting for you</button>
                <button onClick={() => { setRequestTab('all'); }} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-medium transition ${requestTab === 'all' ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>All requests</button>
              </div>
            </div>
            {requestsError && !requestsLoading ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-error-300/20 bg-error-300/10 px-4 py-3">
                <AlertTriangle className="size-5 shrink-0 text-error-300" />
                <p className="min-w-0 flex-1 text-sm">Plan requests could not be loaded ({requestsError}). An empty list here would not mean nobody is waiting.</p>
                <button type="button" onClick={() => loadRequests()} className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold">Retry</button>
              </div>
            ) : requestsLoading ? (
              <div className="flex items-center justify-center py-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
            ) : (requestTab === 'pending' ? subRequests : allSubRequests).length === 0 ? (
              <div className="py-6 text-center">
                <p className="text-sm font-medium text-foreground">{requestTab === 'pending' ? 'Nobody is waiting for a plan decision.' : 'No plan requests yet.'}</p>
                <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">When someone asks to start a paid plan, their request appears here for you to approve or reject. New accounts are on the signups page.</p>
                <a href="/owner/signups" className="mt-3 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary transition hover:bg-primary/20">See new signups</a>
              </div>
            ) : (
              <div className="space-y-3">
                {(requestTab === 'pending' ? subRequests : allSubRequests).map((req: any) => (
                  <div key={req.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-surface px-4 py-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium truncate">{req.user_email}</p>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${req.status === 'pending' ? 'bg-warning-300/20 text-warning-300' : req.status === 'approved' ? 'bg-success-300/20 text-success-300' : 'bg-error-300/20 text-error-300'}`}>{requestStatusLabel(req.status)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">Wants the <strong className="text-foreground">{planLabel(req.requested_plan)}</strong> plan{req.billing_period ? `, paid ${['year', 'yearly', 'annual'].includes(req.billing_period) ? 'yearly' : 'monthly'}` : ''}{req.user_name ? ` · ${req.user_name}` : ''}</p>
                      {req.status === 'pending' && <p className="text-xs font-medium text-foreground mt-1">Next step: approve to start their plan, or reject if it should not start.</p>}
                      <p className="text-xs text-muted-foreground/60 mt-0.5">{req.created_at ? new Date(req.created_at).toLocaleString() : ''}</p>
                    </div>
                    {req.status === 'pending' && (
                      <div className="flex gap-2">
                        <button type="button" disabled={requestAction === req.id} aria-busy={requestAction === req.id} onClick={() => handleApproveRequest(req.id, `${req.user_email} · ${planLabel(req.requested_plan)} plan`)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-success-300/20 px-4 py-1.5 text-sm font-semibold text-success-300 hover:bg-success-300/30 transition disabled:opacity-50">{requestAction === req.id ? <><Loader2 className="size-4 animate-spin" /> Working…</> : 'Approve & start plan'}</button>
                        <button type="button" disabled={requestAction === req.id} aria-busy={requestAction === req.id} onClick={() => handleRejectRequest(req.id, `${req.user_email} · ${planLabel(req.requested_plan)} plan`)} className="inline-flex min-h-11 items-center rounded-lg bg-error-300/20 px-4 py-1.5 text-sm font-semibold text-error-300 hover:bg-error-300/30 transition disabled:opacity-50">Reject</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Platform Stats */}
        {platformStats && !loading && (
          <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <StatTile icon={<Building2 className="size-4" />} label="Businesses signed up" value={platformStats.totalTenants.toLocaleString()} sub={platformStats.planDistribution ? `By plan: ${Object.entries(platformStats.planDistribution).map(([k, v]) => `${planLabel(k)} ${v}`).join(' · ')}` : 'Every business with a BurFlow account'} />
            <StatTile icon={<CreditCard className="size-4" />} label="Monthly plan value (estimate)" value={formatCurrency(platformStats.mrr)} sub={`List prices of active plans — not money collected. ${platformStats.activeSubscriptions} active · ${platformStats.trialSubscriptions} on trial${platformStats.pastDueSubscriptions ? ` · ${platformStats.pastDueSubscriptions} payment overdue` : ''}`} />
            <StatTile icon={<MessageSquare className="size-4" />} label="Customer chats, all businesses" value={platformStats.totalConversations.toLocaleString()} sub={`${platformStats.conversations7d ?? 0} in the last 7 days · ${platformStats.activeConversations ?? 0} happening now`} />
            <StatTile icon={<Users className="size-4" />} label="Leads captured for businesses" value={(platformStats.totalLeads ?? 0).toLocaleString()} sub={`People who left their details. ${platformStats.leads7d ?? 0} in the last 7 days · ${platformStats.leads30d ?? 0} in the last 30 days`} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div id="owner-system-health" className="scroll-mt-24 rounded-2xl border border-hairline bg-surface p-5">
              <h2 className="mb-1 flex items-center gap-2 font-display text-sm font-bold"><Shield className="size-4 text-primary" /> Is BurFlow running?</h2>
              <p className="mb-3 text-xs text-muted-foreground">If this is not healthy, customers may be affected — check it first.</p>
              {platformStats.system ? (
                <dl className="space-y-1.5 text-xs text-muted-foreground">
                  <div className="flex justify-between"><dt>Status</dt><dd className={platformStats.system.status === 'ok' ? 'font-semibold text-success-300' : 'font-semibold text-error-300'}>{platformStats.system.status === 'ok' ? 'Working' : humanise(platformStats.system.status)}</dd></div>
                  <div className="flex justify-between"><dt>Database</dt><dd className="text-foreground">{humanise(platformStats.system.database)}{platformStats.system.dbLatencyMs !== null ? ` · replies in ${platformStats.system.dbLatencyMs}ms` : ''}</dd></div>
                  <div className="flex justify-between"><dt>Running for</dt><dd className="text-foreground">{formatUptime(platformStats.system.uptimeSeconds)}</dd></div>
                  <div className="flex justify-between"><dt>Mode / version</dt><dd className="text-foreground">{humanise(platformStats.system.nodeEnv)} · v{platformStats.system.version}</dd></div>
                </dl>
              ) : <p className="text-xs text-muted-foreground">System information could not be loaded — this does not mean BurFlow is down. Retry above.</p>}
            </div>
            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <h2 className="mb-3 flex items-center gap-2 font-display text-sm font-bold"><CreditCard className="size-4 text-primary" /> Whop billing</h2>
              {platformStats.whop ? (
                <dl className="space-y-1.5 text-xs text-muted-foreground">
                  <div className="flex justify-between"><dt>Checkout links</dt><dd className="text-foreground">{platformStats.whop.checkoutConfigured}/{platformStats.whop.checkoutTotal} configured</dd></div>
                  <div className="flex justify-between"><dt>Plan IDs</dt><dd className="text-foreground">{platformStats.whop.planIdsConfigured}/{platformStats.whop.checkoutTotal} configured</dd></div>
                  <div className="flex justify-between"><dt>Webhook secret</dt><dd className={platformStats.whop.webhookSecretSet ? 'text-success-300' : 'text-error-300'}>{platformStats.whop.webhookSecretSet ? 'set' : 'missing'}</dd></div>
                  <div className="flex justify-between"><dt>Ready to sell</dt><dd className={platformStats.whop.ready ? 'font-semibold text-success-300' : 'font-semibold text-warning-300'}>{platformStats.whop.ready ? 'yes' : 'not yet'}</dd></div>
                </dl>
              ) : <p className="text-xs text-muted-foreground">Billing setup could not be loaded. Retry above.</p>}
            </div>
            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <h2 className="mb-3 flex items-center gap-2 font-display text-sm font-bold"><FileText className="size-4 text-primary" /> Business information</h2>
              <p className="mb-3 text-xs text-muted-foreground">Files businesses added so their agent can answer from them.</p>
              {platformStats.knowledge ? (
                <dl className="space-y-1.5 text-xs text-muted-foreground">
                  <div className="flex justify-between"><dt>Files added</dt><dd className="text-foreground">{platformStats.knowledge.documentsTotal}</dd></div>
                  <div className="flex justify-between"><dt>Failed / still loading</dt><dd className={platformStats.knowledge.documentsFailed ? 'text-error-300' : 'text-foreground'}>{platformStats.knowledge.documentsFailed} / {platformStats.knowledge.documentsProcessing}</dd></div>
                  <div className="flex justify-between"><dt>Businesses with information</dt><dd className="text-foreground">{platformStats.knowledge.tenantsWithKnowledge}</dd></div>
                  <div className="flex justify-between"><dt>Businesses with nothing added</dt><dd className={platformStats.knowledge.tenantsWithoutKnowledge ? 'text-warning-300' : 'text-foreground'}>{platformStats.knowledge.tenantsWithoutKnowledge}</dd></div>
                </dl>
              ) : <p className="text-xs text-muted-foreground">Business-information numbers could not be loaded. Retry above.</p>}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <h2 className="mb-1 font-display text-sm font-bold">Latest leads for businesses</h2>
              <p className="mb-3 text-xs text-muted-foreground">People who left their details with a business agent.</p>
              {(platformStats.recentLeads || []).length === 0 ? <p className="text-xs leading-relaxed text-muted-foreground">No leads yet. When a visitor leaves their name, email or phone with a business agent, they will show here. <button type="button" onClick={() => scrollToId('owner-businesses')} className="font-semibold text-primary hover:underline">See businesses</button></p> : (
                <ul className="space-y-2.5">
                  {(platformStats.recentLeads || []).map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0"><span className="block truncate font-medium text-foreground">{l.name || l.email || l.phone || 'Lead'}</span><span className="text-muted-foreground">{l.tenantName || 'Business not named'} · {formatDate(l.createdAt)}</span></span>
                      <span className="shrink-0 rounded-full border border-hairline px-2 py-0.5 text-xs text-muted-foreground">{humanise(l.buyingIntent)} interest · score {l.leadScore}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <h2 className="mb-1 font-display text-sm font-bold">Latest customer chats</h2>
              <p className="mb-3 text-xs text-muted-foreground">The newest chats across all businesses.</p>
              {(platformStats.recentConversations || []).length === 0 ? <p className="text-xs leading-relaxed text-muted-foreground">No customer chats yet. Once a business puts BurFlow on its website and a visitor talks to it, the chat will show here. <button type="button" onClick={() => scrollToId('owner-businesses')} className="font-semibold text-primary hover:underline">See businesses</button></p> : (
                <ul className="space-y-2.5">
                  {(platformStats.recentConversations || []).map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0"><span className="block truncate font-medium text-foreground">{c.lastMessage || 'Conversation'}</span><span className="text-muted-foreground">{c.tenantName || 'Business not named'} · {formatDate(c.startedAt)}</span></span>
                      <span className="shrink-0 rounded-full border border-hairline px-2 py-0.5 text-xs text-muted-foreground">{humanise(c.status)} · {c.messageCount} {c.messageCount === 1 ? 'message' : 'messages'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          </>
        )}

        {/* Search + Add Tenant */}
        {!loading && (
          <div id="owner-businesses" className="scroll-mt-24 space-y-2">
          <div>
            <h2 className="font-display text-lg font-bold tracking-tight">Businesses</h2>
            <p className="mt-1 text-sm text-muted-foreground">Every business using BurFlow. Open one to see its plan, payment state and how much it is using.</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <label htmlFor="owner-tenant-search" className="sr-only">Search businesses by name, owner email, or ID</label>
              <input
                id="owner-tenant-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search businesses by name, owner email, or ID…"
                className="h-12 w-full rounded-xl border border-hairline bg-surface-2 pl-11 pr-4 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
              {search && (
                <button type="button" aria-label="Clear business search" onClick={() => setSearch("")} className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground">
                  <X className="size-4" />
                </button>
              )}
            </div>
            <select value={planFilter} onChange={(e) => setPlanFilter(e.target.value)} aria-label="Filter by plan" className="h-12 rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground focus:border-primary focus:outline-none">
              <option value="">All plans</option>
              {PLAN_OPTIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by payment state" className="h-12 rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground focus:border-primary focus:outline-none">
              <option value="">All payment states</option>
              {STATUS_OPTIONS.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Sort businesses" className="h-12 rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground focus:border-primary focus:outline-none">
              <option value="newest">Newest</option>
              <option value="conversations">Most conversations</option>
              <option value="leads">Most leads</option>
              <option value="usage">Most chats this month</option>
              <option value="name">Name</option>
            </select>
            <button
              onClick={() => setShowAddTenant(!showAddTenant)}
              className="flex h-12 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-5 text-sm font-semibold text-primary transition hover:bg-primary/20"
            >
              <Building2 className="size-4" />
              Add a business
            </button>
          </div>
          </div>
        )}
        {/* Add Tenant Form */}
        {showAddTenant && (
          <form onSubmit={handleAddTenant} className="rounded-2xl border border-primary/30 bg-surface p-6">
            <h3 className="mb-1 font-display text-lg font-bold tracking-tight">Add a business</h3>
            <p className="mb-4 text-sm text-muted-foreground">Creates their account for them. They sign in with the email and password you set here.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-name" className="text-xs font-medium text-muted-foreground">Business name</label>
                <input
                  id="owner-create-tenant-name"
                  type="text"
                  value={addTenantName}
                  onChange={(e) => setAddTenantName(e.target.value)}
                  placeholder="Acme Corp"
                  className="min-h-11 w-full rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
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
                  className="min-h-11 w-full rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-password" className="text-xs font-medium text-muted-foreground">Password</label>
                <input
                  id="owner-create-tenant-password"
                  type="password"
                  value={addTenantPassword}
                  onChange={(e) => setAddTenantPassword(e.target.value)}
                  placeholder="Password they will sign in with"
                  className="min-h-11 w-full rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="owner-create-tenant-plan" className="text-xs font-medium text-muted-foreground">Plan</label>
                <select
                  id="owner-create-tenant-plan"
                  value={addTenantPlan}
                  onChange={(e) => setAddTenantPlan(e.target.value as PlanId)}
                  className="min-h-11 w-full rounded-xl border border-hairline bg-surface-2 px-3 text-sm text-foreground transition focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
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
        {/* Tenant List */}
        {!loading && filteredTenants.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-hairline bg-surface px-4 py-14 text-center">
            <Building2 className="mb-3 size-8 text-muted-foreground" />
            {error && tenants.length === 0 ? (
              <>
                <p className="text-sm font-medium text-foreground">The business list could not be loaded.</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">This is a loading problem, not proof that there are no businesses.</p>
                <button type="button" onClick={loadData} className="mt-4 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Retry</button>
              </>
            ) : search || planFilter || statusFilter ? (
              <>
                <p className="text-sm font-medium text-foreground">No businesses match what you picked.</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">Try a different search, or clear the search and filters to see every business again.</p>
                <button type="button" onClick={() => { setSearch(''); setPlanFilter(''); setStatusFilter(''); }} className="mt-4 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Clear search and filters</button>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-foreground">No businesses yet.</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">When someone signs up they appear here. You can also add a business yourself, or check who signed up most recently.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => setShowAddTenant(true)} className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Add a business</button>
                  <a href="/owner/signups" className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">See new signups</a>
                </div>
              </>
            )}
          </div>
        )}

        {!loading && filteredTenants.length > 0 && (
          <div className="space-y-3">
            {filteredTenants.map((t) => {
              const isExpanded = selectedTenantId === t.id;
              return (
                <div key={t.id} className="space-y-3">
                  <div
                    className={cn(
                      "rounded-2xl border bg-surface p-5 transition",
                      isExpanded ? "border-primary" : "border-hairline hover:border-foreground/20",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => (isExpanded ? closeDetail() : loadDetail(t.id))}
                            className="text-left font-display text-base font-bold tracking-tight transition-colors hover:text-primary"
                          >
                            {t.name}
                          </button>
                          <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium", planBadgeClasses(t.plan))}>
                            {planLabel(t.plan)} plan
                          </span>
                          <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", statusBadgeClasses(t.subscriptionStatus))}>
                            <span className="size-1 rounded-full bg-current" />
                            {statusLabel(t.subscriptionStatus)}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1"><Mail className="size-3" /> {t.ownerEmail}</span>
                          <span className="flex items-center gap-1"><Hash className="size-3" /> Web name: {t.slug}</span>
                          {t.currentPeriodEnd && (
                            <span className="flex items-center gap-1"><Calendar className="size-3" /> Current period ends {formatDate(t.currentPeriodEnd)}</span>
                          )}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1"><MessageSquare className="size-3" /> {t.conversationsCount.toLocaleString()} customer chats</span>
                          <span className="flex items-center gap-1"><Users className="size-3" /> {t.teamMembersCount} team {t.teamMembersCount === 1 ? "member" : "members"}</span>
                          <span className="flex items-center gap-1"><FileText className="size-3" /> {t.documentsCount ?? 0} information {t.documentsCount === 1 ? "file" : "files"}{(t.failedDocuments ?? 0) > 0 ? ` · ${t.failedDocuments} failed to load` : ''}</span>
                          <span className="flex items-center gap-1"><Users className="size-3" /> {t.leadsCount ?? 0} leads captured</span>
                          <span className="flex items-center gap-1"><TrendingUp className="size-3" /> {t.usageThisMonth ?? 0} of {t.usageLimit ?? '—'} chats used this month</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="relative">
                          <button
                            onClick={() => { setShowPlanDropdown(showPlanDropdown === t.id ? null : t.id); setShowStatusDropdown(null); }}
                            disabled={isBusy("plan-" + t.id)}
                            className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                          >
                            <Zap className="size-3" /> Plan <ChevronDown className="size-3" />
                          </button>
                          {showPlanDropdown === t.id && (
                            <div className="absolute right-0 top-full z-20 mt-1 w-40 overflow-hidden rounded-xl border border-hairline bg-surface shadow-lift">
                              {PLAN_OPTIONS.map((p) => (
                                <button
                                  key={p.id}
                                  onClick={() => handlePlanChange(t.id, p.id)}
                                  className={cn(
                                    "flex w-full items-center gap-2 px-3 py-2 text-sm transition hover:bg-surface-2",
                                    t.plan === p.id && "font-semibold text-primary",
                                  )}
                                >
                                  {t.plan === p.id && <CheckCircle className="size-3" />}
                                  {p.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="relative">
                          <button
                            onClick={() => { setShowStatusDropdown(showStatusDropdown === t.id ? null : t.id); setShowPlanDropdown(null); }}
                            disabled={isBusy("status-" + t.id)}
                            className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                          >
                            Status <ChevronDown className="size-3" />
                          </button>
                          {showStatusDropdown === t.id && (
                            <div className="absolute right-0 top-full z-20 mt-1 w-40 overflow-hidden rounded-xl border border-hairline bg-surface shadow-lift">
                              {STATUS_OPTIONS.map((s) => (
                                <button
                                  key={s.id}
                                  onClick={() => handleStatusChange(t.id, s.id)}
                                  className={cn(
                                    "flex w-full items-center gap-2 px-3 py-2 text-sm transition hover:bg-surface-2",
                                    t.subscriptionStatus === s.id && "font-semibold text-primary",
                                  )}
                                >
                                  {t.subscriptionStatus === s.id && <CheckCircle className="size-3" />}
                                  {s.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <button
                          onClick={() => (isExpanded ? closeDetail() : loadDetail(t.id))}
                          disabled={detailLoading && selectedTenantId !== t.id}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                        >
                          {isExpanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                          {detailLoading && selectedTenantId === t.id ? "Loading…" : isExpanded ? "Hide details" : "See details"}
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          value={extendDays[t.id] || ""}
                          onChange={(e) => setExtendDays((prev) => ({ ...prev, [t.id]: e.target.value }))}
                          aria-label={`Days to add for ${t.name}`}
                          placeholder="Days"
                          className="min-h-11 w-20 rounded-lg border border-hairline bg-surface-2 px-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                          min="1"
                        />
                        <button
                          onClick={() => handleExtend(t.id)}
                          disabled={isBusy("extend-" + t.id)}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                        >
                          <Timer className="size-3" /> Add days
                        </button>
                      </div>

                      {showRename === t.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameValue[t.id] || ""}
                            onChange={(e) => setRenameValue((prev) => ({ ...prev, [t.id]: e.target.value }))}
                            aria-label={`New name for ${t.name}`}
                            placeholder="New name"
                            className="min-h-11 w-36 rounded-lg border border-hairline bg-surface-2 px-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                            autoFocus
                            onKeyDown={(e) => { if (e.key === "Enter") handleRename(t.id); if (e.key === "Escape") setShowRename(null); }}
                          />
                          <button
                            onClick={() => handleRename(t.id)}
                            disabled={isBusy("rename-" + t.id)}
                            className="flex min-h-11 items-center rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                          >Save</button>
                          <button
                            onClick={() => setShowRename(null)}
                            className="flex min-h-11 items-center rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2"
                          ><X className="size-3" /></button>
                        </div>
                      ) : (
                        <button
                          onClick={() => { setShowRename(t.id); setRenameValue((prev) => ({ ...prev, [t.id]: t.name })); }}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2"
                        >
                          <PenLine className="size-3" /> Rename
                        </button>
                      )}

                      {t.subscriptionStatus === "cancelled" || t.subscriptionStatus === "expired" ? (
                        <button
                          onClick={() => handleReactivate(t.id)}
                          disabled={isBusy("reactivate-" + t.id)}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2 disabled:opacity-50"
                        >
                          <RotateCcw className="size-3" /> Restart plan
                        </button>
                      ) : confirmCancel === t.id ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-error-300">Cancel their plan?</span>
                          <button
                            onClick={() => handleCancel(t.id)}
                            disabled={isBusy("cancel-" + t.id)}
                            className="flex min-h-11 items-center rounded-lg border border-error-300/30 bg-error-300/10 px-3 text-xs font-medium text-error-300 transition hover:bg-error-300/20 disabled:opacity-50"
                          >
                            Yes, cancel
                          </button>
                          <button
                            onClick={() => setConfirmCancel(null)}
                            className="flex min-h-11 items-center rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2"
                          ><X className="size-3" /></button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmCancel(t.id)}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2"
                        >
                          <Pause className="size-3" /> Cancel plan
                        </button>
                      )}

                      {showDeleteConfirm === t.id ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-error-300">Delete this business forever?</span>
                          <button
                            onClick={() => handleDelete(t.id)}
                            disabled={isBusy("delete-" + t.id)}
                            className="flex min-h-11 items-center gap-1 rounded-lg border border-error-300/30 bg-error-300/10 px-3 text-xs font-medium text-error-300 transition hover:bg-error-300/20 disabled:opacity-50"
                          >
                            <Trash2 className="size-3" /> Delete
                          </button>
                          <button
                            onClick={() => setShowDeleteConfirm(null)}
                            className="flex min-h-11 items-center rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium transition hover:bg-surface-2"
                          ><X className="size-3" /></button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setShowDeleteConfirm(t.id)}
                          className="flex min-h-11 items-center gap-1 rounded-lg border border-hairline bg-surface-2 px-3 text-xs font-medium text-error-300 transition hover:bg-surface-2 hover:text-error-300"
                        >
                          <Trash2 className="size-3" /> Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <TenantDetailPanel detail={tenantDetail} loading={detailLoading} />
                  )}
                </div>
              );
            })}
          </div>
        )}
        </>
        )}
      </main>
    </div>
  );
}

// ─── Tenant Detail Panel ──────────────────────────────────────────────
function TenantDetailPanel({ detail, loading }: { detail: TenantDetail | null; loading: boolean }) {
  if (loading && !detail) {
    return (
      <div className="rounded-2xl border border-primary/30 bg-surface p-6 animate-pulse">
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 rounded-xl bg-surface-2" />
          ))}
        </div>
      </div>
    );
  }

  if (!detail) return null;

  const sub = detail.subscription;
  const limits = detail.planLimits;
  const stats = detail.stats;

  return (
    <div className="rounded-2xl border border-primary/30 bg-surface p-6">
      <div className="mb-6 flex items-center justify-between">
        <h3 className="font-display text-lg font-bold tracking-tight">{detail.tenant.name}</h3>
        <span className="break-all text-xs text-muted-foreground">Business ID: {detail.tenant.id}</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <div className="rounded-2xl border border-hairline bg-surface-2 p-4">
            <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Shield className="size-4 text-primary" /> Business owner
            </h4>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Name</span>
                <span className="font-medium">{detail.owner?.name ?? '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Email</span>
                <span className="font-medium">{detail.owner?.email ?? '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Email verified</span>
                {detail.owner?.emailVerified ? (
                  <span className="flex items-center gap-1 text-success-300"><CheckCircle className="size-3" /> Yes</span>
                ) : (
                  <span className="flex items-center gap-1 text-muted-foreground"><XCircle className="size-3" /> No</span>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Business created</span>
                <span className="font-medium">{formatDate(detail.tenant.createdAt)}</span>
              </div>
            </div>
          </div>

          {sub && (
            <div className="rounded-2xl border border-hairline bg-surface-2 p-4">
              <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <CreditCard className="size-4 text-primary" /> Plan and payment
              </h4>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Plan</span>
                  <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium", planBadgeClasses(sub.plan))}>
                    {planLabel(sub.plan)} plan
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Payment state</span>
                  <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium", statusBadgeClasses(sub.status))}>
                    <span className="size-1.5 rounded-full bg-current" />
                    {statusLabel(sub.status)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Current period starts</span>
                  <span className="font-medium">{formatDate(sub.currentPeriodStart)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Current period ends</span>
                  <span className="font-medium">{formatDate(sub.currentPeriodEnd)}</span>
                </div>
                {sub.status === 'trialing' && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Trial ends</span>
                    <span className="font-medium">{formatDate(sub.trialEnd)}</span>
                  </div>
                )}
                {sub.cancelledAt && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Cancelled on</span>
                    <span className="font-medium text-error-300">{formatDate(sub.cancelledAt)}</span>
                  </div>
                )}
              </div>
            </div>
          )}
          {limits && (
            <div className="rounded-2xl border border-hairline bg-surface-2 p-4">
              <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Zap className="size-4 text-primary" /> What their plan includes
              </h4>
              <div className="space-y-3">
                {[
                  { label: "Customer chats this month", used: detail.usage.currentMonth, limit: limits.conversations },
                  { label: "Information files", used: detail.stats.totalDocuments, limit: limits.documents },
                  { label: "Information collections", used: detail.stats.totalKnowledgeBases, limit: limits.knowledgeBases },
                  { label: "Team Members", used: detail.teamMembers.length, limit: limits.teamMembers },
                ].map(({ label, used, limit }) => (
                  <div key={label}>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="text-muted-foreground">{label}</span>
                      <span className="tabular-nums">{used.toLocaleString()} / {limit.toLocaleString()}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          usagePercent(used, limit) > 90 ? "bg-error-300" : usagePercent(used, limit) > 70 ? "bg-warning-300" : "bg-primary",
                        )}
                        style={{ width: Math.min(usagePercent(used, limit), 100) + "%" }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-2xl border border-hairline bg-surface-2 p-4">
            <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <TrendingUp className="size-4 text-primary" /> How they are using BurFlow
            </h4>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[
                { icon: <MessageSquare className="size-4" />, label: "Customer chats in total", value: stats.totalConversations },
                { icon: <MessageSquare className="size-4" />, label: "Chats active now", value: stats.activeConversations },
                { icon: <Users className="size-4" />, label: "Leads captured", value: stats.totalLeads },
                { icon: <FileText className="size-4" />, label: "Information files", value: stats.totalDocuments },
                { icon: <Users className="size-4" />, label: "Team Members", value: stats.teamMembers },
                { icon: <Key className="size-4" />, label: "Developer keys", value: stats.apiKeys },
              ].map(({ icon, label, value }) => (
                <div key={label} className="rounded-xl border border-hairline bg-surface p-3 text-center">
                  <span className="mb-1 flex justify-center text-muted-foreground">{icon}</span>
                  <p className="font-display text-lg font-bold tabular-nums">{value.toLocaleString()}</p>
                  <p className="text-xs uppercase tracking-wider text-muted-foreground">{label}</p>
                </div>
              ))}
            </div>
          </div>

          {detail.teamMembers.length > 0 && (
            <div className="rounded-2xl border border-hairline bg-surface-2 p-4">
              <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Users className="size-4 text-primary" /> Team Members
              </h4>
              <div className="space-y-2">
                {detail.teamMembers.map((m) => (
                  <div key={m.id} className="flex items-center justify-between rounded-xl border border-hairline bg-surface p-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-bold text-primary">
                        {m.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{m.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                      </div>
                    </div>
                    <span className={cn(
                      "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                      m.role === "owner" ? "bg-warning-300/20 text-warning-300 border-warning-300/30" :
                      m.role === "admin" ? "bg-info-300/20 text-info-300 border-info-300/30" :
                      "bg-surface-2 text-muted-foreground border-hairline"
                    )}>
                      {humanise(m.role)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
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
    localStorage.removeItem("owner_token");
    setOwnerUser(null);
  };

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="text-center">
          <div className="mx-auto mb-4 size-8 animate-spin rounded-full border-2 border-hairline border-t-warning-300" />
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
