import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, EmptyState } from '../../../components/dash/ui';
import { isOwnerSessionError, clearOwnerSession } from '../../../lib/owner-session-core';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { manualBillingTenantCoverageNote } from '../../../lib/owner-powers-core';
import { useToast } from '../../../components/ui/Toast';
import { cn } from '../../../utils/cn';
import { CreditCard, Check, RefreshCw, Search, Users, AlertTriangle, X } from 'lucide-react';

const PLAN_OPTIONS = [
  { id: 'free', name: 'Free', price: '$0/mo' },
  { id: 'starter', name: 'Starter', price: '$29/mo' },
  { id: 'pro', name: 'Pro', price: '$49/mo' },
  { id: 'advanced', name: 'Advanced', price: '$99/mo' },
];

// Platform-owner surface: calls go to /api/owner/* with the owner-panel
// token, never the workspace token. The legacy /api/admin tenant list and
// plan activation endpoints are owner-gated server-side as well.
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

interface OwnerTenant {
  id: string;
  name: string;
  ownerEmail: string;
  plan: string;
  subscriptionStatus: string;
  currentPeriodEnd: string;
}

interface TenantInfo {
  tenantId: string;
  tenantName: string;
  ownerEmail: string;
  plan: string;
  status: string;
  currentPeriodEnd: string;
}

export default function AdminManualBilling() {
  const navigate = useNavigate();
  const { addToast } = useToast();

  const [tenants, setTenants] = useState<TenantInfo[]>([]);
  const [tenantsTotal, setTenantsTotal] = useState<number | null>(null);
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const loadSeq = useRef(0);
  const [activating, setActivating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Search runs server-side (?search= scans every tenant, dash1753):
  // the list itself caps at the newest 100, so filtering the loaded
  // page in the browser made older businesses unreachable here and
  // reported a false "no match" for them (dash1253-dec29).
  const loadTenants = useCallback(async (term: string) => {
    const seq = ++loadSeq.current;
    setLoading(true); setError(null);
    try {
      const res = await ownerFetch<{ tenants: OwnerTenant[]; total: number }>(`/tenants?limit=100${term ? `&search=${encodeURIComponent(term)}` : ''}`);
      if (seq !== loadSeq.current) return;
      setAppliedSearch(term);
      setTenantsTotal(typeof res.total === 'number' ? res.total : null);
      setTenants((res.tenants || []).map(t => ({
        tenantId: t.id,
        tenantName: t.name,
        ownerEmail: t.ownerEmail,
        plan: t.plan,
        status: t.subscriptionStatus,
        currentPeriodEnd: t.currentPeriodEnd,
      })));
    } catch (err: any) {
      if (seq !== loadSeq.current) return;
      if (isOwnerSessionError(err)) { clearOwnerSession(); navigate('/owner'); return; }
      setError(err.message || 'Failed to load tenants');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    const term = search.trim();
    const timer = setTimeout(() => { void loadTenants(term); }, term ? 300 : 0);
    return () => clearTimeout(timer);
  }, [search, loadTenants]);

  const handleActivate = async (tenant: TenantInfo, plan: (typeof PLAN_OPTIONS)[number]) => {
    // Plan changes take effect immediately — always confirm first.
    if (!window.confirm(`Change \u2068${tenant.tenantName}\u2069 (\u2068${tenant.ownerEmail}\u2069) from the ${tenant.plan} plan to ${plan.name} (${plan.price})? This takes effect immediately.`)) return;
    setActivating(`${tenant.tenantId}:${plan.id}`); setError(null);
    try {
      await ownerFetch(`/tenants/${tenant.tenantId}/plan`, { method: 'POST', body: JSON.stringify({ plan: plan.id }) });
      addToast(`Plan updated to ${plan.id} — subscription active`, 'success');
      await loadTenants(appliedSearch);
    } catch (err: any) {
      if (isOwnerSessionError(err)) { clearOwnerSession(); navigate('/owner'); return; }
      setError(err.message || 'Failed to activate plan');
      addToast(err.message || 'Activation failed', 'error');
    } finally {
      setActivating(null);
    }
  };

  const coverageNote = !loading && !error
    ? manualBillingTenantCoverageNote(tenants.length, tenantsTotal, Boolean(appliedSearch))
    : null;

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="Manual Billing"
          sub="Platform owner only — activate or change a customer's plan by hand. Their new period starts today and their payment state becomes Active."
          actions={<>
            <a href="/owner" className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">Owner panel</a>
            <a href="/owner/signups" className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">New signups</a>
            <DashButton variant="ghost" onClick={() => void loadTenants(search.trim())}><RefreshCw className="size-4" /> Refresh</DashButton>
          </>}
        />

        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/30 bg-error-300/20 px-4 py-3">
            <AlertTriangle className="size-5 shrink-0 text-error-500" />
            <p className="min-w-0 flex-1 text-sm text-foreground">{error}</p>
            <button type="button" onClick={() => setError(null)} className="min-h-11 rounded-full px-3 text-sm font-medium text-muted-foreground hover:text-foreground">Dismiss</button>
          </div>
        )}

        <Panel>
          <div className="flex items-center gap-3">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <label htmlFor="manual-billing-search" className="sr-only">Search tenants by name, email, or tenant ID</label>
            <input
              id="manual-billing-search"
              dir="auto"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by name, email, or tenant ID…"
              className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            {search && (
              <button type="button" aria-label="Clear tenant search" onClick={() => setSearch('')} className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </div>
        </Panel>

        {coverageNote && (
          <p role="status" className="text-sm text-muted-foreground">{coverageNote}</p>
        )}

        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map(i => <div key={i} className="h-48 animate-pulse rounded-3xl border border-hairline bg-surface shadow-soft" />)}
          </div>
        ) : tenants.length === 0 ? (
          <EmptyState
            icon={<Users className="size-6" />}
            title={error ? 'Businesses could not be loaded' : appliedSearch ? 'No businesses match your search' : 'No businesses yet'}
            body={error ? 'This is a loading problem, not proof that there are no businesses. Retry before acting.' : appliedSearch ? 'Every business was searched — try a different search term.' : 'When someone signs up, their business appears here. You can also add one from the owner panel.'}
            actions={error
              ? <DashButton variant="ghost" onClick={() => void loadTenants(appliedSearch)}><RefreshCw className="size-4" /> Retry</DashButton>
              : appliedSearch
                ? <DashButton variant="ghost" onClick={() => setSearch('')}>Clear search</DashButton>
                : <a href="/owner" className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Go to owner panel</a>}
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {tenants.map(t => (
              <article key={t.tenantId} className="space-y-4 rounded-3xl border border-hairline bg-surface p-5 shadow-soft">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="break-words font-display text-base font-bold text-foreground">{t.tenantName}</h3>
                    <p className="mt-0.5 break-all text-xs text-muted-foreground">{t.ownerEmail}</p>
                  </div>
                  <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold', t.status === 'active' ? 'bg-success-300/25 text-success-500' : t.status === 'trialing' ? 'bg-info-300/25 text-info-500' : 'bg-surface-2 text-muted-foreground')}>
                    {t.status.replace(/_/g, ' ')}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <CreditCard className="size-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">Current plan: <span className="font-semibold capitalize text-foreground">{t.plan}</span></span>
                </div>

                {t.currentPeriodEnd && (
                  <p className="text-xs text-muted-foreground">Period ends: {new Date(t.currentPeriodEnd).toLocaleDateString()}</p>
                )}

                <div className="flex flex-wrap gap-2" role="group" aria-label={`Change plan for \u2068${t.tenantName}\u2069`}>
                  {PLAN_OPTIONS.map(p => {
                    const isCurrent = t.plan === p.id;
                    const isBusy = activating === `${t.tenantId}:${p.id}`;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={isCurrent}
                        aria-busy={isBusy}
                        title={isCurrent ? `${p.name} is the current plan` : `Change to ${p.name} (${p.price}) — you will be asked to confirm`}
                        onClick={() => handleActivate(t, p)}
                        disabled={activating !== null || isCurrent}
                        className={cn(
                          'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition',
                          isCurrent
                            ? 'cursor-default border-success-500/40 bg-success-300/25 text-success-500'
                            : 'border-hairline bg-surface-2 text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                          activating !== null && !isBusy && 'cursor-not-allowed opacity-50',
                        )}
                      >
                        {isCurrent && <Check className="size-4" />}
                        {isBusy ? 'Updating…' : <>{p.name} <span className="text-xs font-medium opacity-80">{p.price}</span></>}
                      </button>
                    );
                  })}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
