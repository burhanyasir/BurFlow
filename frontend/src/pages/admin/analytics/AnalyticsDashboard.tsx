import { useState, useMemo, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import type { NavItem } from '../../../components/dashboard';
import { useAuth } from '../../../lib/auth-context';
import { useAnalytics, useSessions, useVisitorFunnel } from '../../../hooks/useConversationIntelligence';
import { funnelLabel } from '../../../types/conversation-intelligence';
import { cn } from '../../../utils/cn';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { BarChart3, MessageSquare, CheckCircle2, Target, ArrowRight, AlertTriangle, RefreshCw, MousePointerClick, Wallet } from 'lucide-react';
import { apiClient } from '../../../lib/api-client';

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics', active: true },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Widget', href: '/dashboard/widget' },
  { label: 'Billing', href: '/dashboard/billing' },
  { label: 'Onboarding', href: '/dashboard/onboarding' },
];

const FUNNEL_LABELS: Record<string, string> = {
  page_view: 'Page views',
  page_exit: 'Page exits',
  product_view: 'Product views',
  cart_view: 'Cart views',
  add_to_cart: 'Add to cart',
  checkout_view: 'Checkout views',
  hesitation: 'Hesitation',
  exit_intent: 'Exit intent',
  proactive_shown: 'Proactive shown',
  proactive_clicked: 'Proactive clicked',
  proactive_dismissed: 'Proactive dismissed',
  widget_open: 'Widget opened',
  message_sent: 'First message',
  lead: 'Lead captured',
  booking: 'Leads with booking request',
  purchase: 'Leads with recorded revenue',
};

const SOURCE_LABELS: Record<string, string> = {
  direct: 'Direct',
  google: 'Google',
  bing: 'Bing',
  duckduckgo: 'DuckDuckGo',
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  x: 'X',
  linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp',
  email: 'Email',
  newsletter: 'Newsletter',
  search: 'Other search',
  social: 'Other social',
  campaign: 'Campaign',
  referral: 'Other referral',
  unknown: 'Unknown',
};

function JourneyList({ title, rows, empty }: {
  title: string;
  rows: { label: string; sessions: number; detail?: string }[];
  empty: string;
}) {
  return (
    <div className="rounded-xl border border-hairline bg-surface-2/60 p-4">
      <p className="text-sm font-semibold">{title}</p>
      {rows.length > 0 ? (
        <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
          {rows.map((r) => (
            <li key={r.label} className="flex justify-between gap-3">
              <span className="truncate">{r.label}</span>
              <span className="shrink-0 tabular-nums">
                {r.sessions} sessions{r.detail ? ` \u00b7 ${r.detail}` : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

function DeltaBadge({ pct, delta, days }: { pct: number | null; delta: number; days: number }) {
  if (delta === 0) {
    return <span className="text-xs text-muted-foreground">No change vs previous {days} days</span>;
  }
  const up = delta > 0;
  return (
    <span className={`text-xs font-semibold ${up ? 'text-emerald-600' : 'text-red-600'}`}>
      {up ? '▲' : '▼'} {pct != null ? `${Math.abs(pct)}%` : `${up ? '+' : ''}${delta}`}
      {' '}vs previous {days} days
    </span>
  );
}

function VisitorFunnelPanel({ days, compare }: { days: number; compare: boolean }) {
  const { data, loading, error } = useVisitorFunnel(days, compare);
  const stages = data?.stages || [];
  const maxSessions = Math.max(...stages.map((s) => s.sessions), 1);
  const hasData = stages.some((s) => s.events > 0);
  return (
    <Panel>
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <MousePointerClick className="size-5" /> Visitor Funnel
        </h2>
        <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">
          Last {days} days
        </span>
      </div>
      {loading ? (
        <div className="mt-5 h-40 animate-pulse rounded-2xl border border-hairline bg-surface" />
      ) : error ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Visitor funnel unavailable right now.</p>
      ) : !hasData ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No visitor behavior yet. Once the widget is live on your site, page, product and cart
          views, hesitation and proactive-help results will appear here in aggregate.
        </p>
      ) : (
        <>
          <p className="mt-3 text-xs text-muted-foreground">
            Stage totals count any session reaching that stage — they are not a
            sequential conversion funnel. Percentages compare against page-view
            sessions and are hidden when a stage has more sessions than page views.
          </p>
          <div className="mt-5 space-y-3">
            {stages.map((stage) => (
              <div key={stage.type} className="flex flex-col gap-2 rounded-xl border border-hairline bg-surface-2/60 p-3 sm:flex-row sm:items-center sm:gap-3">
                <span className="text-sm font-medium sm:w-36 sm:shrink-0">{FUNNEL_LABELS[stage.type] || stage.type}</span>
                <div className="h-1.5 w-full flex-1 overflow-hidden rounded-full bg-surface-2">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-primary/25 to-primary/60 transition-all duration-500"
                    style={{ width: `${Math.round((stage.sessions / maxSessions) * 100)}%` }}
                  />
                </div>
                <span className="text-xs tabular-nums text-muted-foreground sm:w-48 sm:shrink-0 sm:text-right">
                  {stage.sessions} sessions {'\u00b7'} {stage.events} events
                  {stage.conversionFromPageViewPct != null ? ` \u00b7 ${stage.conversionFromPageViewPct}% vs page-view sessions` : ''}
                </span>
              </div>
            ))}
          </div>
          {(data!.sequentialFunnel || []).length > 0 && (
            <div className="mt-5 rounded-xl border border-hairline bg-surface-2/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Sequential funnel</p>
                {compare && data!.comparison && (
                  <DeltaBadge
                    pct={data!.comparison.totalSessionsDeltaPct}
                    delta={data!.comparison.totalSessionsDelta}
                    days={days}
                  />
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Sessions only count at a step after completing every earlier step in order.
                {data!.sequentialTruncated ? ' This window hit the event scan cap, so counts may undercount.' : ''}
              </p>
              <ol className="mt-3 space-y-2">
                {data!.sequentialFunnel!.map((step, i) => (
                  <li key={step.type} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                    <span className="text-sm font-medium sm:w-36 sm:shrink-0">
                      {i + 1}. {FUNNEL_LABELS[step.type] || step.type}
                    </span>
                    <div className="h-1.5 w-full flex-1 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-primary/40 to-primary transition-all duration-500"
                        style={{ width: `${step.conversionFromFirstPct ?? 0}%` }}
                      />
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground sm:w-64 sm:shrink-0 sm:text-right">
                      {step.sessions} sessions
                      {step.conversionFromPreviousPct != null ? ` · ${step.conversionFromPreviousPct}% of previous step` : ''}
                      {step.conversionFromFirstPct != null ? ` · ${step.conversionFromFirstPct}% of page views` : ''}
                    </span>
                  </li>
                ))}
              </ol>
              {compare && data!.comparison && (
                <ul className="mt-3 space-y-1 border-t border-hairline pt-3 text-sm text-muted-foreground">
                  {data!.comparison.stageDeltas
                    .filter((d) => ['page_view', 'product_view', 'add_to_cart', 'checkout_view', 'proactive_clicked'].includes(d.type))
                    .map((d) => (
                      <li key={d.type} className="flex flex-wrap justify-between gap-2">
                        <span>{FUNNEL_LABELS[d.type] || d.type} sessions</span>
                        <DeltaBadge pct={d.sessionsDeltaPct} delta={d.sessionsDelta} days={days} />
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}
          {data!.engagementFunnel && (
            <div className="mt-5 rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-sm font-semibold">Engagement funnel</p>
              <p className="mt-1 text-xs text-muted-foreground">{data!.engagementFunnel.note}</p>
              <ol className="mt-3 space-y-2">
                {data!.engagementFunnel.stages.map((step, i) => (
                  <li key={step.type} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                    <span className="text-sm font-medium sm:w-44 sm:shrink-0">
                      {i + 1}. {FUNNEL_LABELS[step.type] || step.type}
                    </span>
                    <div className="h-1.5 w-full flex-1 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-primary/40 to-primary transition-all duration-500"
                        style={{ width: `${step.conversionFromFirstPct ?? 0}%` }}
                      />
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground sm:w-72 sm:shrink-0 sm:text-right">
                      {step.count} {step.unit === 'leads' ? 'leads' : step.unit === 'leads_with_booking' ? 'leads' : step.unit === 'leads_with_recorded_revenue' ? 'leads' : step.basis === 'recorded' ? 'recorded' : 'sessions'}
                      {step.conversionFromPreviousPct != null ? ` · ${step.conversionFromPreviousPct}% of previous step` : ''}
                      {step.basis === 'recorded' ? ' · not session-joined' : ''}
                    </span>
                  </li>
                ))}
              </ol>
              {data!.engagementFunnel.recordedTruncated && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Recorded stages scanned the most recent leads only and may undercount.
                </p>
              )}
            </div>
          )}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-sm font-semibold">Proactive help</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Shown {data!.proactive.shown} {'\u00b7'} clicked {data!.proactive.clicked} {'\u00b7'} dismissed {data!.proactive.dismissed}
                {data!.proactive.clickRatePct != null ? ` \u00b7 ${data!.proactive.clickRatePct}% click rate` : ''}
              </p>
              {(data!.proactive.variants || []).length > 0 && (
                <div className="mt-3 border-t border-hairline pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Playbook A/B
                  </p>
                  <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
                    {data!.proactive.variants!.map((v) => (
                      <li key={v.variant} className="flex flex-wrap justify-between gap-2">
                        <span className="font-medium text-foreground">
                          {v.variant === 'unassigned'
                            ? 'Before A/B'
                            : `Variant ${v.variant.toUpperCase()}${v.variant === 'a' ? ' (control)' : ' (benefit-led)'}`}
                          {data!.proactive.leadingVariant === v.variant && (
                            <span className="ml-2 rounded-full bg-ember-soft px-2 py-0.5 text-[11px] font-semibold">
                              leading
                            </span>
                          )}
                        </span>
                        <span className="tabular-nums">
                          {v.shown} shown {'\u00b7'} {v.clicked} clicked
                          {v.clickRatePct != null ? ` \u00b7 ${v.clickRatePct}%` : ''}
                          {v.dismissRatePct != null ? ` \u00b7 ${v.dismissRatePct}% dismissed` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {!data!.proactive.leadingVariant && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      No leader named yet — each variant needs at least{' '}
                      {data!.proactive.minShownForLeader ?? 30} shown prompts before the
                      click rates mean anything.
                    </p>
                  )}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-sm font-semibold">Top pages</p>
              {data!.topPaths.length > 0 ? (
                <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
                  {data!.topPaths.slice(0, 5).map((t) => (
                    <li key={`${t.path}-${t.pageType}`} className="flex justify-between gap-3">
                      <span className="truncate">{t.path}</span>
                      <span className="shrink-0 tabular-nums">
                        {t.views} views{t.sessions != null ? ` \u00b7 ${t.sessions} sessions` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">No page views recorded yet.</p>
              )}
            </div>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <JourneyList
              title="Traffic sources"
              empty="No source data yet."
              rows={(data!.sources || []).slice(0, 6).map((s) => ({
                label: SOURCE_LABELS[s.source] || s.source,
                sessions: s.sessions,
                detail: s.sharePct != null ? `${s.sharePct}%` : undefined,
              }))}
            />
            <JourneyList
              title="Time on page (dwell)"
              empty="No page exits measured yet."
              rows={(data!.dwellBuckets || []).filter((d) => d.exits > 0).map((d) => ({
                label: d.bucket,
                sessions: d.sessions,
                detail: `${d.exits} exits${d.sharePct != null ? ` \u00b7 ${d.sharePct}%` : ''}`,
              }))}
            />
            <JourneyList
              title="Entry pages"
              empty="No entry pages yet."
              rows={(data!.entryPages || []).slice(0, 5).map((p) => ({
                label: p.path,
                sessions: p.sessions,
              }))}
            />
            <JourneyList
              title="Exit pages"
              empty="No page exits measured yet."
              rows={(data!.exitPages || []).slice(0, 5).map((p) => ({
                label: p.path,
                sessions: p.sessions,
              }))}
            />
          </div>
          {(data!.topJourneys || []).length > 0 && (
            <div className="mt-4">
              <JourneyList
                title="Top journeys"
                empty="No journeys yet."
                rows={(data!.topJourneys || []).slice(0, 5).map((j) => ({
                  label: j.journey,
                  sessions: j.sessions,
                }))}
              />
            </div>
          )}
        </>
      )}
      <p className="mt-4 text-xs text-muted-foreground">
        Aggregate only: coarse page types, sanitized paths and source buckets with hashed
        ephemeral sessions. No names, contacts, referrer URLs, fingerprints, replay, or
        per-visitor records. Visitors who opt out
        (Do Not Track or a denied consent flag) are never recorded.
      </p>
    </Panel>
  );
}


interface RevenueAttribution {
  truncated: boolean;
  funnel: {
    leads: number; salesQualified: number; salesQualifiedPct: number | null;
    bookings: { requested: number; confirmed: number; declined: number };
    bookingConfirmPct: number | null; recordedDeals: number; revenueCoveragePct: number | null;
  };
  currencies: { currency: string; assistedRevenue: number; recordedDeals: number; averageDeal: number; largestDeal: number }[];
  bySource: { source: string; leads: number; recordedDeals: number; assistedRevenueByCurrency: { currency: string; amount: number }[] }[];
  roi: null;
  roiNote: string;
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

function RoiCentrePanel() {
  const [data, setData] = useState<RevenueAttribution | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setData(await apiClient.get<RevenueAttribution>('/leads/revenue-attribution'));
    } catch (err: any) {
      setError(err?.message || 'Failed to load revenue attribution');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <Panel>
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <Wallet className="size-5" /> ROI centre \u2014 assisted revenue
        </h2>
        <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">
          Recorded values only
        </span>
      </div>
      {loading ? (
        <div className="mt-5 h-32 animate-pulse rounded-2xl border border-hairline bg-surface" aria-label="Loading revenue attribution" />
      ) : error ? (
        <div role="alert" className="py-6 text-center">
          <p className="text-sm text-muted-foreground">Revenue attribution unavailable: {error}</p>
          <button className="mt-2 text-sm font-medium hover:underline" onClick={load}>Retry</button>
        </div>
      ) : data && data.currencies.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No assisted revenue recorded yet. When a lead becomes a sale, record its value in
          Leads \u2192 Record assisted revenue and it will appear here. Nothing is estimated from
          conversations or bookings.
        </p>
      ) : data ? (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {data.currencies.map(c => (
              <div key={c.currency} className="rounded-xl border border-hairline bg-surface-2/60 p-4">
                <p className="text-xs font-medium text-muted-foreground">Assisted revenue ({c.currency})</p>
                <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">{money(c.assistedRevenue, c.currency)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {c.recordedDeals} recorded {c.recordedDeals === 1 ? 'deal' : 'deals'} \u00b7 avg {money(c.averageDeal, c.currency)} \u00b7 largest {money(c.largestDeal, c.currency)}
                </p>
              </div>
            ))}
            <div className="rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-xs font-medium text-muted-foreground">Coverage</p>
              <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
                {data.funnel.revenueCoveragePct != null ? `${data.funnel.revenueCoveragePct}%` : '\u2014'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.funnel.recordedDeals} of {data.funnel.leads} leads carry a recorded value
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-xs font-medium text-muted-foreground">Bookings</p>
              <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">{data.funnel.bookings.confirmed} confirmed</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.funnel.bookings.requested} awaiting decision \u00b7 {data.funnel.bookings.declined} declined
                {data.funnel.bookingConfirmPct != null ? ` \u00b7 ${data.funnel.bookingConfirmPct}% of decided` : ''}
              </p>
            </div>
          </div>
          {data.bySource.some(r => r.recordedDeals > 0) && (
            <div className="mt-4 rounded-xl border border-hairline bg-surface-2/60 p-4">
              <p className="text-sm font-semibold">By lead source</p>
              <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
                {data.bySource.filter(r => r.recordedDeals > 0).map(r => (
                  <li key={r.source} className="flex justify-between gap-3">
                    <span className="truncate capitalize">{r.source}</span>
                    <span className="shrink-0 tabular-nums">
                      {r.assistedRevenueByCurrency.map(t => money(t.amount, t.currency)).join(' + ')} \u00b7 {r.recordedDeals} of {r.leads} leads
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.truncated && (
            <p className="mt-3 text-xs text-muted-foreground">Based on the most recent leads loaded; older leads beyond the cap are not included.</p>
          )}
        </>
      ) : null}
      {data && <p className="mt-4 text-xs text-muted-foreground">{data.roiNote}</p>}
    </Panel>
  );
}

export default function AnalyticsDashboard() {
  const navigate = useNavigate(); const { user, tenant, logout } = useAuth();
  const { data, loading, error, reload } = useAnalytics(15000);
  const { data: sessionsData } = useSessions(200, 0, 15000);
  const workspaceName = tenant?.name || 'Conversation Engine';
  // This range drives the visitor funnel, sequential funnel and the
  // previous-period comparison; the panels below use the most recent
  // sessions the API returns, so it is labelled as such and offers no
  // fake "All time" option the funnel cannot honour.
  const DATE_RANGES = ['Last 7 days', 'Last 30 days', 'Last 90 days'];
  const [dateRange, setDateRange] = useState('Last 7 days');
  const [compare, setCompare] = useState(true);

  const sessions = sessionsData?.sessions || [];
  const intelSessions = sessions.filter(s => s.hasIntel);
  const measuredConfidence = intelSessions.filter(s => typeof (s as any).confidence === 'number');
  const avgConfidence = measuredConfidence.length > 0
    ? Math.round(measuredConfidence.reduce((sum, s) => sum + (s as any).confidence, 0) / measuredConfidence.length)
    : null; // not measured — render —, never a fabricated 0%

  const dailyVolume = useMemo(() => {
    return [...Array(7)].map((_, i) => {
      const date = new Date(Date.now() - (6 - i) * 86400000);
      const count = sessions.filter(s => new Date(s.createdAt).toDateString() === date.toDateString()).length;
      return { date: date.toLocaleDateString('en', { weekday: 'short' }), value: count };
    });
  }, [sessions]);
  const maxVolume = Math.max(...dailyVolume.map(d => d.value), 1);

  const layoutProps = {
    sidebarItems: NAV_ITEMS,
    onNavigate: (item: NavItem) => item.href && navigate(item.href),
    workspaceName,
    userName: user?.name,
    userEmail: user?.email,
    onLogout: logout,
    onSettings: () => navigate('/dashboard/settings'),
  };

  if (loading) {
    return (
      <DashboardLayout {...layoutProps}>
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {[0, 1, 2, 3].map(i => (
              <div key={i} className="h-36 animate-pulse rounded-2xl border border-hairline bg-surface" />
            ))}
          </div>
          <div className="h-72 animate-pulse rounded-3xl border border-hairline bg-surface" />
        </div>
      </DashboardLayout>
    );
  }

  if (error) {
    return (
      <DashboardLayout {...layoutProps}>
        <PageHead title="Analytics" sub="Intelligence metrics for your sales agent conversations." />
        <Panel className="text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">{error}</p>
          <div className="mt-5 flex justify-center">
            <DashButton variant="ghost" onClick={reload}>
              <RefreshCw className="size-4" /> Retry
            </DashButton>
          </div>
        </Panel>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout {...layoutProps}>
      <PageHead
        title="Analytics"
        sub="Intelligence metrics for your sales agent conversations."
        actions={
          <div className="grid w-full grid-cols-2 gap-1 rounded-3xl border border-hairline bg-surface p-1 sm:inline-flex sm:w-auto sm:flex-wrap sm:items-center sm:rounded-full" role="group" aria-label="Visitor funnel range">
            {DATE_RANGES.map(r => (
              <button
                key={r}
                onClick={() => setDateRange(r)}
                className={cn(
                  'rounded-full px-3 py-1 text-xs transition',
                  dateRange === r
                    ? 'inline-flex items-center gap-1 bg-ember-soft px-3 py-1 text-xs font-semibold'
                    : 'font-medium text-muted-foreground hover:text-foreground',
                )}
              >
                {r}
              </button>
            ))}
            <button
              onClick={() => setCompare((c) => !c)}
              aria-pressed={compare}
              className={cn(
                'rounded-full px-3 py-1 text-xs transition',
                compare
                  ? 'inline-flex items-center gap-1 bg-ember-soft px-3 py-1 text-xs font-semibold'
                  : 'font-medium text-muted-foreground hover:text-foreground',
              )}
            >
              Compare previous
            </button>
          </div>
        }
      />

      <div className="mb-6">
        <RoiCentrePanel />
      </div>

      <div className="mb-6">
        <VisitorFunnelPanel
          days={dateRange === 'Last 7 days' ? 7 : dateRange === 'Last 30 days' ? 30 : 90}
          compare={compare}
        />
        <p className="mt-2 text-xs text-muted-foreground">The range above applies to the visitor funnel, sequential funnel and previous-period comparison. Panels below cover the most recent {sessions.length} sessions loaded{sessionsData && sessionsData.total > sessions.length ? ` of ${sessionsData.total} total` : ''}; conversation volume always shows the last 7 days.</p>
      </div>

      {intelSessions.length === 0 ? (
        <EmptyState
          icon={<BarChart3 className="size-6" />}
          title="No analytics data yet"
          body="Analytics will appear once your sales agent has conversations with customers."
          actions={
            <>
              <DashButton onClick={() => navigate('/dashboard/widget')}>
                Install Widget
              </DashButton>
              <DashButton variant="ghost" onClick={reload}>
                <RefreshCw className="size-4" /> Refresh
              </DashButton>
            </>
          }
        />
      ) : (
        <div className="space-y-6">
          {/* Key metrics */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <StatCard
              icon={<MessageSquare className="size-4" />}
              label="Conversations"
              value={String(sessionsData?.total ?? sessions.length)}
              hint={intelSessions.length > 0 ? `${intelSessions.length} of the ${sessions.length} most recent have intelligence` : `Most recent ${sessions.length} loaded`}
            />
            <StatCard
              icon={<CheckCircle2 className="size-4" />}
              label="Avg Confidence"
              value={avgConfidence === null ? '—' : `${avgConfidence}%`}
              hint={avgConfidence === null ? 'Not measured yet' : 'Across measured sessions'}
            />
            <StatCard
              icon={<Target className="size-4" />}
              label="Qualification Rate"
              value={data?.qualificationCompletionRate != null ? `${data.qualificationCompletionRate}%` : '\u2014'}
              hint="Lead captured or 3+ turns"
            />
            <StatCard
              icon={<ArrowRight className="size-4" />}
              label="Handoff Rate"
              value={data?.handoffRate != null ? `${data.handoffRate}%` : '\u2014'}
              hint="Transferred to human agents"
            />
          </div>

          {/* Daily trend */}
          <Panel>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold tracking-tight">Conversation Volume</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">Last 7 days</span>
            </div>
            {sessions.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No data available</p>
            ) : (
              <div className="mt-6">
                <div className="flex h-36 items-end gap-1.5">
                  {dailyVolume.map((d, i) => (
                    <div key={i} className="flex h-full flex-1 flex-col items-center gap-1.5">
                      <span className="text-[10px] tabular-nums text-muted-foreground">{d.value}</span>
                      <div className="flex w-full flex-1 items-end rounded-md">
                        <div
                          className="w-full rounded-md bg-gradient-to-t from-primary/25 to-primary/60"
                          style={{ height: `${Math.max((d.value / maxVolume) * 100, 2)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-1.5 flex gap-1.5">
                  {dailyVolume.map((d, i) => (
                    <span key={i} className="min-w-0 flex-1 truncate text-center text-[10px] text-muted-foreground">{d.date}</span>
                  ))}
                </div>
              </div>
            )}
          </Panel>

          {/* Funnel stages */}
          <Panel>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold tracking-tight">Conversation Stage Distribution</h2>
              {data?.stageDistribution && data.stageDistribution.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">{data.stageDistribution.length} stages</span>
              )}
            </div>
            {data?.stageDistribution && data.stageDistribution.length > 0 ? (
              <>
              <p className="mt-2 text-xs text-muted-foreground">
                Share of measured conversations ending at each stage — not a conversion rate between stages.
              </p>
              <div className="mt-5 space-y-3">
                {(() => {
                  const t = data.stageDistribution.reduce((s, d) => s + d.count, 0);
                  return data.stageDistribution.map(item => {
                    const pct = t > 0 ? Math.round((item.count / t) * 100) : 0;
                    return (
                      <div key={item.stage} className="flex flex-col gap-2 rounded-xl border border-hairline bg-surface-2/60 p-3 sm:flex-row sm:items-center sm:gap-3">
                        <span className="text-sm font-medium sm:w-28 sm:shrink-0">{funnelLabel(item.stage)}</span>
                        <div className="h-1.5 w-full flex-1 overflow-hidden rounded-full bg-surface-2">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-primary/25 to-primary/60 transition-all duration-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs tabular-nums text-muted-foreground sm:w-20 sm:shrink-0 sm:text-right">{item.count} {'\u00b7'} {pct}%</span>
                      </div>
                    );
                  });
                })()}
              </div>
              </>
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">No stage distribution data available.</p>
            )}
          </Panel>

          {/* Top objections */}
          {data?.topObjections && data.topObjections.length > 0 && (
            <Panel>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold tracking-tight">Top Objections</h2>
                <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">{data.topObjections.length} topics</span>
              </div>
              <div className="mt-5 space-y-3">
                {(() => {
                  const t = data.topObjections.reduce((s, o) => s + (o.count ?? 0), 0);
                  return data.topObjections.map((o, i) => {
                    const pct = t > 0 ? Math.round(((o.count ?? 0) / t) * 100) : 0;
                    return (
                      <div key={i} className="flex items-start gap-3 rounded-xl border border-hairline bg-surface-2/60 p-3 sm:items-center">
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-ember-soft text-xs font-semibold text-foreground">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-3">
                            <p className="truncate text-sm font-medium">{o.name}</p>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{o.count ?? 0} sessions {'\u00b7'} {pct}% of objection mentions</span>
                          </div>
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-primary/25 to-primary/60 transition-all duration-500"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </Panel>
          )}
        </div>
      )}
    </DashboardLayout>
  );
}
