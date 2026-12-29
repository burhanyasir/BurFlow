import { useCallback, useEffect, useState } from 'react';
import { Activity, Eye, RefreshCw } from 'lucide-react';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { DayBars, HBar } from '../../../components/dash/charts';
import { ownerVisitorFunnelRows } from '../../../lib/business-kind-core';
import { ownerVisitorDetailSections, ownerBoughtNote, ownerVisitorSourceRows, ownerVisitorTopPathRows, ownerVisitorTopPathNote, ownerVisitorSourceNote } from '../../../lib/owner-powers-core';
import { visitorTruncationNote } from '../../../lib/visitor-insights-core';

/**
 * Owner powers: platform health at a glance, any business's visitor
 * activity, and unmatched billing payments with resolve. Every action
 * hits the owner-only API; nothing here is decorative.
 */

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

interface Health {
  businesses: number | null; users: number | null; chats24h: number | null;
  visitorEvents24h: number | null; signups24h?: number | null; leads24h?: number | null;
  failedDocuments: number | null;
  unmatchedBilling: number | null; pastDue: number | null;
  checkoutConfigured: boolean;
}

interface UsageItem {
  tenantId: string; name: string; plan: string; subscriptionStatus: string;
  chatsThisMonth: number; chatLimit: number; percentUsed: number | null;
}

const PLAN_OPTIONS = [
  { id: 'free', label: 'Free' },
  { id: 'starter', label: 'Starter' },
  { id: 'pro', label: 'Pro' },
  { id: 'advanced', label: 'Advanced' },
];

interface Unmatched {
  id: string; eventType: string; reason: string; customerEmail: string;
  planId: string | null; amount: number | null; createdAt: string;
}

const num = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString());

export default function OwnerPowers({ tenants, notify }: {
  tenants: { id: string; name: string }[];
  notify: (msg: string, kind: 'success' | 'error') => void;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [unmatched, setUnmatched] = useState<Unmatched[] | null>(null);
  const [unmatchedTotal, setUnmatchedTotal] = useState<number | null>(null);
  const [unmatchedError, setUnmatchedError] = useState(false);
  const [usage, setUsage] = useState<UsageItem[] | null>(null);
  const [usageError, setUsageError] = useState(false);
  const [usagePlan, setUsagePlan] = useState<Record<string, string>>({});
  const [resolveTenant, setResolveTenant] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [visitorTenant, setVisitorTenant] = useState('');
  const [visitors, setVisitors] = useState<any>(null);
  const [visitorsError, setVisitorsError] = useState<string | null>(null);
  const [visitorsLoading, setVisitorsLoading] = useState(false);

  const load = useCallback(async () => {
    const [h, u, us] = await Promise.allSettled([
      ownerFetch<Health>('/platform-health'),
      ownerFetch<{ items: Unmatched[]; total?: number }>('/billing/unmatched'),
      ownerFetch<{ items: UsageItem[] }>('/usage?limit=8'),
    ]);
    if (h.status === 'fulfilled') { setHealth(h.value); setHealthError(false); }
    else setHealthError(true);
    // A failed load must not look like "no payments waiting".
    if (u.status === 'fulfilled') {
      setUnmatched(u.value.items || []);
      // dash1753: heading count is the server total, not the page
      // length — past the page limit it undercounted the queue.
      setUnmatchedTotal(typeof u.value.total === 'number' ? u.value.total : (u.value.items || []).length);
      setUnmatchedError(false);
    }
    else setUnmatchedError(true);
    if (us.status === 'fulfilled') { setUsage(us.value.items || []); setUsageError(false); }
    else setUsageError(true);
  }, []);
  useEffect(() => { load(); }, [load]);

  const resolve = async (item: Unmatched) => {
    const tenantId = resolveTenant[item.id];
    if (!tenantId) { notify('Choose the business this payment belongs to first', 'error'); return; }
    if (!window.confirm('Apply this payment to the chosen business? Their plan will change straight away.')) return;
    setBusy(item.id);
    try {
      await ownerFetch(`/billing/unmatched/${item.id}/resolve`, {
        method: 'POST', body: JSON.stringify({ tenantId }),
      });
      notify('Payment applied to the business', 'success');
      await load();
    } catch (err: any) {
      notify(err.message || 'Could not apply this payment', 'error');
    } finally { setBusy(null); }
  };

  const applyPlan = async (item: UsageItem) => {
    const plan = usagePlan[item.tenantId];
    if (!plan || plan === item.plan) { notify('Choose a different plan first', 'error'); return; }
    if (!window.confirm(`Move \u2068${item.name}\u2069 to the ${plan} plan now? Their limits change straight away.`)) return;
    setBusy(`plan-${item.tenantId}`);
    try {
      await ownerFetch(`/tenants/${item.tenantId}/plan`, {
        method: 'POST', body: JSON.stringify({ plan }),
      });
      notify(`\u2068${item.name}\u2069 is now on the ${plan} plan`, 'success');
      await load();
    } catch (err: any) {
      notify(err.message || 'Plan could not be changed', 'error');
    } finally { setBusy(null); }
  };

  const loadVisitors = async (tenantId: string) => {
    setVisitorTenant(tenantId);
    setVisitors(null);
    setVisitorsError(null);
    if (!tenantId) { setVisitorsLoading(false); return; }
    setVisitorsLoading(true);
    try {
      // Viewer's timezone so the daily chart buckets by local
      // calendar day, matching the tenant dashboard (dash2153).
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setVisitors(await ownerFetch(`/tenants/${tenantId}/visitors?days=30${tz ? `&tz=${encodeURIComponent(tz)}` : ''}`));
    } catch (err: any) {
      setVisitorsError(err.message || 'Visitor activity could not be loaded');
    } finally { setVisitorsLoading(false); }
  };

  // Rows follow the server-gated summary: Bought (order feed +
  // recorded sales) and booking/demo appear only where that
  // business type actually has them — never cross-vertical.
  const funnel = visitors ? ownerVisitorFunnelRows(visitors) : [];
  const funnelMax = Math.max(...funnel.map((r) => r.value), 1);
  const daily = (visitors?.dailySessions || []).slice(-14);

  return (
    <section aria-label="Owner powers" className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-lg font-bold tracking-tight">
          <Activity className="size-5 text-primary" /> Platform health & powers
        </h2>
        <button type="button" onClick={load}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-hairline px-4 text-sm font-semibold">
          <RefreshCw className="size-4" /> Refresh
        </button>
      </div>

      {healthError ? (
        <p className="mt-4 text-sm text-muted-foreground">Health could not be loaded — not shown as zero.</p>
      ) : health ? (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Businesses', num(health.businesses)],
            ['Users', num(health.users)],
            ['Chats · 24h', num(health.chats24h)],
            ['Visitor events · 24h', num(health.visitorEvents24h)],
            ['New signups · 24h', num(health.signups24h)],
            ['New leads · 24h', num(health.leads24h)],
            ['Failed files', num(health.failedDocuments)],
            ['Payment overdue', num(health.pastDue)],
            ['Unmatched payments', num(health.unmatchedBilling)],
            ['Paid checkout', health.checkoutConfigured ? 'On' : 'Off (postponed)'],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl bg-surface-2 p-4">
              <p className="text-[13px] text-muted-foreground">{label}</p>
              <p className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-5 h-24 animate-pulse rounded-2xl bg-surface-2" aria-label="Loading platform health" />
      )}

      {/* Any business's visitors */}
      <div className="mt-8">
        <h3 className="flex items-center gap-2 text-sm font-bold">
          <Eye className="size-4 text-primary" /> See any business's visitors
        </h3>
        <select
          value={visitorTenant}
          onChange={(e) => loadVisitors(e.target.value)}
          aria-label="Choose a business to see its visitors"
          className="mt-3 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm sm:max-w-sm"
        >
          <option value="">Choose a business…</option>
          {tenants.map((t) => <option key={t.id} value={t.id} dir="auto">{t.name}</option>)}
        </select>
        {visitorsError && <p className="mt-3 text-sm text-destructive">{visitorsError}</p>}
        {visitorsLoading && (
          <div className="mt-5 h-24 animate-pulse rounded-2xl bg-surface-2" aria-label="Loading visitor activity" />
        )}
        {visitors && (
          <div className="mt-5 space-y-6">
            <p className="text-sm text-muted-foreground">
              {(visitors.totalSessions ?? 0).toLocaleString()} visits in 30 days
              {visitors.comparison ? ` · ${visitors.comparison.previous.totalSessions.toLocaleString()} before` : ''}
            </p>
            {daily.length > 0 && (
              <DayBars data={daily.map((d: any) => d.sessions)}
                labels={daily.map((d: any, i: number) => (i === daily.length - 1 ? 'Today' : d.date.slice(8)))}
                height={120} emptyText="No visits in the last 14 days." />
            )}
            <div className="space-y-3">
              {funnel.map((row, i) => (
                <HBar key={row.label} label={row.label} value={row.value} max={funnelMax} muted={i > 0} />
              ))}
              {/* Same bought/order-feed disclosure the tenant owner
                  sees — an empty feed must not read as no sales. */}
              {ownerBoughtNote(visitors) && (
                <p className="pt-1 text-xs text-muted-foreground">{ownerBoughtNote(visitors)}</p>
              )}
            </div>
            {/* Human labels identical to the tenant panel — never the
                raw source bucket or raw home path. */}
            {ownerVisitorTopPathRows(visitors).length > 0 && (
              <div className="space-y-3">
                <h4 className="text-sm font-bold">Pages they opened most</h4>
                {ownerVisitorTopPathRows(visitors).map((row, i, rows) => (
                  <HBar key={`${row.label}-${i}`} label={row.label} value={row.value}
                    max={Math.max(...rows.map((r) => r.value), 1)} muted={i > 0}
                    display={row.display} pathLabel />
                ))}
              </div>
            )}
            {ownerVisitorTopPathNote(visitors) && (
              <p className="-mt-3 text-xs text-muted-foreground">{ownerVisitorTopPathNote(visitors)}</p>
            )}
            {ownerVisitorSourceRows(visitors).length > 0 && (
              <div className="space-y-3">
                <h4 className="text-sm font-bold">Where they came from</h4>
                {ownerVisitorSourceRows(visitors).map((row, i, rows) => (
                  <HBar key={`${row.label}-${i}`} label={row.label} value={row.value}
                    max={Math.max(...rows.map((r) => r.value), 1)} muted={i > 0}
                    display={row.display} />
                ))}
              </div>
            )}
            {ownerVisitorSourceNote(visitors) && (
              <p className="-mt-3 text-xs text-muted-foreground">{ownerVisitorSourceNote(visitors)}</p>
            )}
            {/* Same page-from/to, time-stayed and journey signals the
                tenant owner sees — the route already returns them. */}
            {ownerVisitorDetailSections(visitors).map((section) => (
              <div key={section.title} className="space-y-3">
                <h4 className="text-sm font-bold">{section.title}</h4>
                {section.rows.map((row, i) => (
                  <HBar key={`${row.label}-${i}`} label={row.label} value={row.value}
                    max={Math.max(...section.rows.map((r) => r.value), 1)} muted={i > 0}
                    display={row.display} pathLabel={section.path} />
                ))}
                {section.note && (
                  <p className="text-xs text-muted-foreground">{section.note}</p>
                )}
              </div>
            ))}
            {visitorTruncationNote(visitors) && (
              <p className="text-xs text-muted-foreground">
                {visitorTruncationNote(visitors)}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Usage — closest to their chat limit first, with plan override */}
      <div className="mt-8">
        <h3 className="text-sm font-bold">Usage — closest to their limit</h3>
        {usageError ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Usage could not be loaded — not shown as zero.{' '}
            <button type="button" onClick={load} className="font-semibold text-primary hover:underline">Retry</button>
          </p>
        ) : usage === null ? (
          <div className="mt-3 h-16 animate-pulse rounded-2xl bg-surface-2" aria-label="Loading usage" />
        ) : usage.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No businesses yet, so there is no usage to show.</p>
        ) : (
          <div className="mt-3 space-y-3">
            {usage.map((item) => (
              <div key={item.tenantId} className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-2 p-4">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold"><bdi>{item.name}</bdi> · {item.plan} plan</p>
                  <p className="text-muted-foreground">
                    {item.chatsThisMonth.toLocaleString()} of {item.chatLimit.toLocaleString()} chats this month
                    {item.percentUsed != null ? ` (${item.percentUsed}%)` : ''}
                    {(item.percentUsed ?? 0) >= 100 ? ' — over the limit' : (item.percentUsed ?? 0) >= 80 ? ' — close to the limit' : ''}
                  </p>
                </div>
                <select
                  value={usagePlan[item.tenantId] || item.plan}
                  onChange={(e) => setUsagePlan((prev) => ({ ...prev, [item.tenantId]: e.target.value }))}
                  aria-label={`New plan for \u2068${item.name}\u2069`}
                  className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm"
                >
                  {PLAN_OPTIONS.map((pl) => <option key={pl.id} value={pl.id}>{pl.label}</option>)}
                </select>
                <button type="button" disabled={busy === `plan-${item.tenantId}`} onClick={() => applyPlan(item)}
                  className="min-h-11 rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary disabled:opacity-50">
                  {busy === `plan-${item.tenantId}` ? 'Changing…' : 'Change plan'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Unmatched billing */}
      {unmatchedError && (
        <p className="mt-8 text-sm text-muted-foreground">
          Payments needing matching could not be loaded — that does not mean none are waiting.{' '}
          <button type="button" onClick={load} className="font-semibold text-primary hover:underline">Retry</button>
        </p>
      )}
      {unmatched && unmatched.length > 0 && (
        <div className="mt-8">
          <h3 className="text-sm font-bold">Payments that need matching ({unmatchedTotal ?? unmatched.length}){unmatchedTotal !== null && unmatchedTotal > unmatched.length ? <span className="font-normal text-muted-foreground"> — showing the newest {unmatched.length}</span> : null}</h3>
          <div className="mt-3 space-y-3">
            {unmatched.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-2 p-4">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{item.customerEmail || 'Unknown customer'}{item.amount != null ? ` · ${item.amount}` : ''}</p>
                  <p className="text-muted-foreground">{item.eventType} · {item.reason} · {new Date(item.createdAt).toLocaleDateString()}</p>
                </div>
                <select
                  value={resolveTenant[item.id] || ''}
                  onChange={(e) => setResolveTenant((p) => ({ ...p, [item.id]: e.target.value }))}
                  aria-label="Business this payment belongs to"
                  className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm"
                >
                  <option value="">Choose business…</option>
                  {tenants.map((t) => <option key={t.id} value={t.id} dir="auto">{t.name}</option>)}
                </select>
                <button type="button" disabled={busy === item.id} onClick={() => resolve(item)}
                  className="min-h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                  {busy === item.id ? 'Applying…' : 'Apply payment'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
