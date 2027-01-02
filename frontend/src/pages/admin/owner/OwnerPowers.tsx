import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Eye, RefreshCw, Search } from 'lucide-react';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { DayBars, HBar } from '../../../components/dash/charts';
import { ownerVisitorFunnelRows } from '../../../lib/business-kind-core';
import { ownerVisitorDetailSections, ownerBoughtNote, ownerVisitorSourceRows, ownerVisitorTopPathRows, ownerVisitorTopPathNote, ownerVisitorSourceNote, ownerUsageCoverageNote, ownerTenantsQuery, mergeOwnerPickerTenants, manualBillingTenantCoverageNote, type OwnerPickerTenant } from '../../../lib/owner-powers-core';
import { visitorTruncationNote, visitorDailyChart } from '../../../lib/visitor-insights-core';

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

export default function OwnerPowers({ notify, initialTenants, onShowPastDue, section = 'all' }: {
  /** Owner page split: health tiles / visitor+usage / unmatched payments. */
  section?: 'all' | 'health' | 'usage' | 'plans';
  notify: (msg: string, kind: 'success' | 'error') => void;
  /** Jump to the business list filtered to payment-overdue. */
  onShowPastDue?: () => void;
  // dash2353: the parent already loaded the unfiltered newest-100
  // list for its charts before this section mounts; seeding the
  // pickers with it skips an identical mount fetch (the same
  // /tenants?limit=100 scan over every tenant, twice per page
  // load). Null when that load failed — the pickers then fetch
  // for themselves. Never the main list's filtered page (dash2253).
  initialTenants?: { tenants: OwnerPickerTenant[]; total: number | null } | null;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [unmatched, setUnmatched] = useState<Unmatched[] | null>(null);
  const [unmatchedTotal, setUnmatchedTotal] = useState<number | null>(null);
  const [unmatchedError, setUnmatchedError] = useState(false);
  const [usage, setUsage] = useState<UsageItem[] | null>(null);
  // dash0553-dec29: total/near/over over every business, beside the
  // 8-row page — dropping them hid over-limit businesses past the cut.
  const [usageMeta, setUsageMeta] = useState<{ total?: number; nearLimit?: number; overLimit?: number } | null>(null);
  const [usageError, setUsageError] = useState(false);
  const [usagePlan, setUsagePlan] = useState<Record<string, string>>({});
  const [resolveTenant, setResolveTenant] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [visitorTenant, setVisitorTenant] = useState('');
  const [visitors, setVisitors] = useState<any>(null);
  const [visitorsError, setVisitorsError] = useState<string | null>(null);
  const [visitorsLoading, setVisitorsLoading] = useState(false);
  // dash2253: both tenant pickers (visitors + payment matching) run
  // their own server search over every business. They used to
  // inherit the main list's page — newest 100, or narrower still
  // when its search/filter was applied — so an older business was
  // absent from both selects while this section claimed "any
  // business". A chosen business stays in the options when a later
  // search narrows past it (mergeOwnerPickerTenants).
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerApplied, setPickerApplied] = useState('');
  const [pickerTenants, setPickerTenants] = useState<OwnerPickerTenant[]>(() => initialTenants?.tenants ?? []);
  const [pickerTotal, setPickerTotal] = useState<number | null>(() => initialTenants?.total ?? null);
  const [pickerLoading, setPickerLoading] = useState(!initialTenants);
  const [pickerError, setPickerError] = useState(false);
  const [pickerKnown, setPickerKnown] = useState<Record<string, string>>(() => {
    const known: Record<string, string> = {};
    for (const t of initialTenants?.tenants ?? []) known[t.id] = t.name;
    return known;
  });
  const pickerSeq = useRef(0);
  // Consumed by the first typed search: clearing the search after
  // that refetches the unfiltered list instead of reusing the seed.
  const pickerSeededRef = useRef(Boolean(initialTenants));

  const loadPickerTenants = useCallback(async (term: string) => {
    const seq = ++pickerSeq.current;
    setPickerLoading(true);
    try {
      const res = await ownerFetch<{ tenants: OwnerPickerTenant[]; total: number }>(
        ownerTenantsQuery({ search: term }),
      );
      if (seq !== pickerSeq.current) return;
      const rows = (res.tenants || []).map((t) => ({ id: t.id, name: t.name }));
      setPickerTenants(rows);
      setPickerTotal(typeof res.total === 'number' ? res.total : null);
      setPickerApplied(term);
      setPickerError(false);
      setPickerKnown((prev) => {
        const next = { ...prev };
        for (const t of rows) next[t.id] = t.name;
        return next;
      });
    } catch {
      if (seq !== pickerSeq.current) return;
      // A failed search is incomplete choices, never "no businesses".
      setPickerError(true);
    } finally {
      if (seq === pickerSeq.current) setPickerLoading(false);
    }
  }, []);

  useEffect(() => {
    const term = pickerSearch.trim();
    // Seeded with the parent's identical unfiltered list — the
    // mount fetch would only repeat it (dash2353).
    if (!term && pickerSeededRef.current) return;
    if (term) pickerSeededRef.current = false;
    const timer = setTimeout(() => { void loadPickerTenants(term); }, term ? 300 : 0);
    return () => clearTimeout(timer);
  }, [pickerSearch, loadPickerTenants]);

  const pickerSelected: OwnerPickerTenant[] = [
    ...(visitorTenant ? [{ id: visitorTenant, name: pickerKnown[visitorTenant] || visitorTenant }] : []),
    ...Object.values(resolveTenant)
      .filter(Boolean)
      .map((id) => ({ id, name: pickerKnown[id] || id })),
  ];
  const pickerOptions = mergeOwnerPickerTenants(pickerTenants, pickerSelected);
  const pickerCoverageNote = !pickerLoading && !pickerError
    ? manualBillingTenantCoverageNote(pickerTenants.length, pickerTotal, Boolean(pickerApplied))
    : null;

  const load = useCallback(async () => {
    const [h, u, us] = await Promise.allSettled([
      ownerFetch<Health>('/platform-health'),
      ownerFetch<{ items: Unmatched[]; total?: number }>('/billing/unmatched'),
      ownerFetch<{ items: UsageItem[]; total?: number; nearLimit?: number; overLimit?: number }>('/usage?limit=8'),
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
    if (us.status === 'fulfilled') { setUsage(us.value.items || []); setUsageMeta({ total: us.value.total, nearLimit: us.value.nearLimit, overLimit: us.value.overLimit }); setUsageError(false); }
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

  // dash0253: sequence guard like pickerSeq above — without it a
  // slow business A's summary landing after business B was chosen
  // overwrote B's panel, showing A's visits/pages/cart/bought
  // under B's name in the select. Clearing the selection bumps
  // the seq too, so an in-flight load cannot resurrect it.
  const visitorsSeq = useRef(0);
  const loadVisitors = async (tenantId: string) => {
    const seq = ++visitorsSeq.current;
    setVisitorTenant(tenantId);
    setVisitors(null);
    setVisitorsError(null);
    if (!tenantId) { setVisitorsLoading(false); return; }
    setVisitorsLoading(true);
    try {
      // Viewer's timezone so the daily chart buckets by local
      // calendar day, matching the tenant dashboard (dash2153).
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const summary = await ownerFetch(`/tenants/${tenantId}/visitors?days=30${tz ? `&tz=${encodeURIComponent(tz)}` : ''}`);
      if (seq !== visitorsSeq.current) return;
      setVisitors(summary);
    } catch (err: any) {
      if (seq !== visitorsSeq.current) return;
      setVisitorsError(err.message || 'Visitor activity could not be loaded');
    } finally {
      if (seq === visitorsSeq.current) setVisitorsLoading(false);
    }
  };

  // Rows follow the server-gated summary: Bought (order feed +
  // recorded sales) and booking/demo appear only where that
  // business type actually has them — never cross-vertical.
  const funnel = visitors ? ownerVisitorFunnelRows(visitors) : [];
  const funnelMax = Math.max(...funnel.map((r) => r.value), 1);
  // Same labelled 14-day chart window as the tenant panel
  // (dash0453-dec29) — bare bars under "visits in 30 days" read
  // as the whole month.
  const chart = visitorDailyChart(visitors?.dailySessions);

  return (
    <section aria-label="Owner powers" className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-[15px] font-bold tracking-tight">
          <Activity className="size-5 text-primary" /> {section === 'usage' ? 'Visitor activity & usage' : section === 'plans' ? 'Payments that need matching' : 'Platform health & powers'}
        </h2>
        <button type="button" onClick={load}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-hairline px-4 text-sm font-semibold">
          <RefreshCw className="size-4" /> Refresh
        </button>
      </div>

      {(section === 'all' || section === 'health') && (healthError ? (
        <p className="mt-4 text-sm text-muted-foreground">Health could not be loaded — not shown as zero.</p>
      ) : health ? (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([
            ['Businesses', num(health.businesses), () => document.getElementById('owner-businesses')?.scrollIntoView({ behavior: 'smooth' })],
            ['Users', num(health.users), null],
            ['Chats · 24h', num(health.chats24h), null],
            ['Visitor events · 24h', num(health.visitorEvents24h), null],
            ['New signups · 24h', num(health.signups24h), () => { window.location.href = '/owner/signups'; }],
            ['New leads · 24h', num(health.leads24h), null],
            ['Failed files', num(health.failedDocuments), () => document.getElementById('owner-businesses')?.scrollIntoView({ behavior: 'smooth' })],
            ['Payment overdue', num(health.pastDue), onShowPastDue ?? null],
            ['Unmatched payments', num(health.unmatchedBilling), () => document.getElementById('owner-unmatched')?.scrollIntoView({ behavior: 'smooth' })],
            ['Paid checkout', health.checkoutConfigured ? 'On' : 'Off (postponed)', null],
          ] as [string, string, (() => void) | null][]).map(([label, value, onClick]) => {
            const body = (<>
              <p className="text-[13px] text-muted-foreground">{label}</p>
              <p className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</p>
            </>);
            return onClick ? (
              <button key={label} type="button" onClick={onClick} aria-label={`${label}: ${value}. Open.`}
                className="min-h-11 rounded-2xl bg-surface-2 p-4 text-start transition hover:bg-surface-2/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {body}
              </button>
            ) : (
              <div key={label} className="rounded-2xl bg-surface-2 p-4">{body}</div>
            );
          })}
        </div>
      ) : (
        <div className="mt-5 h-24 animate-pulse rounded-2xl bg-surface-2" aria-label="Loading platform health" />
      ))}

      {/* Any business's visitors */}
      {(section === 'all' || section === 'usage') && (<div className="mt-8">
        <h3 className="flex items-center gap-2 text-sm font-bold">
          <Eye className="size-4 text-primary" /> See any business's visitors
        </h3>
        <div className="mt-3 flex max-w-sm items-center gap-2">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <label htmlFor="owner-powers-tenant-search" className="sr-only">
            Search businesses by name, email, or ID
          </label>
          <input
            id="owner-powers-tenant-search"
            dir="auto"
            type="search"
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            placeholder="Search businesses by name, email, or ID…"
            className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm"
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          This search covers every business and also sets the choices when matching a payment below.
        </p>
        {pickerError ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Business search could not be loaded — the choices below may be incomplete, not empty.{' '}
            <button type="button" onClick={() => void loadPickerTenants(pickerSearch.trim())}
              className="font-semibold text-primary hover:underline">Retry</button>
          </p>
        ) : pickerCoverageNote ? (
          <p className="mt-2 text-xs text-muted-foreground">{pickerCoverageNote}</p>
        ) : !pickerLoading && pickerApplied && pickerTenants.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            No businesses match this search — every business was searched. Try a different name, email, or ID.
          </p>
        ) : null}
        <select
          value={visitorTenant}
          onChange={(e) => loadVisitors(e.target.value)}
          aria-label="Choose a business to see its visitors"
          className="mt-3 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm sm:max-w-sm"
        >
          <option value="">{pickerLoading ? 'Loading businesses…' : 'Choose a business…'}</option>
          {pickerOptions.map((t) => <option key={t.id} value={t.id} dir="auto">{t.name}</option>)}
        </select>
        {visitorsError && (
          <p className="mt-3 text-sm text-destructive">
            {visitorsError}{' '}
            <button type="button" onClick={() => loadVisitors(visitorTenant)} className="font-semibold text-primary hover:underline">Retry</button>
          </p>
        )}
        {visitorsLoading && (
          <div className="mt-5 h-24 animate-pulse rounded-2xl bg-surface-2" aria-label="Loading visitor activity" />
        )}
        {visitors && (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-muted-foreground">
              {(visitors.totalSessions ?? 0).toLocaleString()} visits in 30 days
              {visitors.comparison ? ` · ${visitors.comparison.previous.totalSessions.toLocaleString()} before` : ''}
            </p>
            {chart && (
              <div>
                <h4 className="mb-3 text-sm font-bold">{chart.heading}</h4>
                <DayBars data={chart.days.map((d) => d.sessions)}
                  labels={chart.days.map((d, i) => (i === chart.days.length - 1 ? 'Today' : d.date.slice(8)))}
                  height={120} emptyText="No visits in the last 14 days." />
              </div>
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
      </div>)}

      {/* Usage — closest to their chat limit first, with plan override */}
      {(section === 'all' || section === 'usage') && (<div id="owner-usage" className="mt-8 scroll-mt-24">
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
                  <p className="font-semibold"><bdi>{item.name}</bdi> · {item.plan} plan{item.subscriptionStatus ? ` · ${item.subscriptionStatus.replace(/_/g, ' ')}` : ''}</p>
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
        {usage && ownerUsageCoverageNote(usage.length, usageMeta?.total, usageMeta?.nearLimit, usageMeta?.overLimit) && (
          <p className="mt-3 text-xs text-muted-foreground">
            {ownerUsageCoverageNote(usage.length, usageMeta?.total, usageMeta?.nearLimit, usageMeta?.overLimit)}
          </p>
        )}
      </div>)}

      {/* Unmatched billing */}
      {(section === 'all' || section === 'plans') && (<>
      {section === 'plans' && (
        <div className="mt-4 flex max-w-sm items-center gap-2">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <label htmlFor="owner-powers-payment-search" className="sr-only">Search businesses by name, email, or ID</label>
          <input id="owner-powers-payment-search" dir="auto" type="search" value={pickerSearch} onChange={(e) => setPickerSearch(e.target.value)} placeholder="Search businesses for matching…" className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm" />
        </div>
      )}
      {unmatchedError && (
        <p className="mt-8 text-sm text-muted-foreground">
          Payments needing matching could not be loaded — that does not mean none are waiting.{' '}
          <button type="button" onClick={load} className="font-semibold text-primary hover:underline">Retry</button>
        </p>
      )}
      {unmatched && unmatched.length === 0 && !unmatchedError && (
        <div id="owner-unmatched" className="mt-8 scroll-mt-24">
          <h3 className="text-sm font-bold">Payments that need matching</h3>
          <p className="mt-2 text-sm text-muted-foreground">None waiting — every payment BurFlow received has been matched to a business.</p>
        </div>
      )}
      {unmatched && unmatched.length > 0 && (
        <div id="owner-unmatched" className="mt-8 scroll-mt-24">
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
                  <option value="">{pickerLoading ? 'Loading businesses…' : 'Choose business…'}</option>
                  {pickerOptions.map((t) => <option key={t.id} value={t.id} dir="auto">{t.name}</option>)}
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
      </>)}
    </section>
  );
}
