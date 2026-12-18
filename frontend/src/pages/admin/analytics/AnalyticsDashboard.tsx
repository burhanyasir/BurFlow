import { useState, useMemo, useEffect, useCallback } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { useAnalytics, useSessions, useVisitorFunnel } from '../../../hooks/useConversationIntelligence';
import { PageHead, DashButton, Panel, EmptyState } from '../../../components/dash/ui';
import { BigNumber, DayBars, HBar, Donut, UsageBar, TrendChip } from '../../../components/dash/charts';
import { useBusinessKind, showsBooking } from '../../../lib/business-kind';
import { apiClient } from '../../../lib/api-client';
import { BarChart3, AlertTriangle, RefreshCw } from 'lucide-react';
import VisitorInsights from '../../../components/dash/VisitorInsights';

/**
 * Results — one calm page, visual first.
 * Four big numbers, chats per day, how far visitors get, where chats
 * end up, and the main concerns. Everything shown is real recorded
 * data; missing data says so instead of showing a made-up zero.
 */

function plainStage(stage: string): string {
  const map: Record<string, string> = {
    greeting: 'Just started', discovery: 'Asking questions', interest: 'Interested',
    evaluation: 'Comparing options', objection: 'Has concerns',
    purchase_intent: 'Ready to buy', customer: 'Customer', support: 'Needs help',
  };
  if (map[stage]) return map[stage];
  const words = stage.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const FUNNEL_LABELS: Record<string, string> = {
  page_view: 'Visited a page',
  product_view: 'Looked at a product',
  cart_view: 'Looked at their cart',
  add_to_cart: 'Added to cart',
  checkout_view: 'Reached checkout',
  widget_open: 'Opened the chat',
  message_sent: 'Sent a message',
  lead: 'Shared their details',
  booking: 'Asked to book',
  purchase: 'Sale recorded',
};

interface RevenueAttribution {
  truncated: boolean;
  funnel: {
    leads: number; salesQualified: number; salesQualifiedPct: number | null;
    bookings: { requested: number; confirmed: number; declined: number };
    bookingConfirmPct: number | null; recordedDeals: number; revenueCoveragePct: number | null;
  };
  currencies: { currency: string; assistedRevenue: number; recordedDeals: number; averageDeal: number }[];
  bySource: { source: string; leads: number; recordedDeals: number }[];
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount).toLocaleString()}`;
  }
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <Panel>
      <h2 className="text-lg font-bold tracking-tight">{title}</h2>
      {sub ? <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p> : null}
      <div className="mt-5">{children}</div>
    </Panel>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 text-[13px] text-muted-foreground">{children}</p>;
}

export default function AnalyticsDashboard() {
  const navigate = useNavigate();
  const { kind } = useBusinessKind();
  const booking = showsBooking(kind);
  const store = kind === 'store';

  const { data, loading, error, reload } = useAnalytics(15000);
  const { data: sessionsData } = useSessions(200, 0, 15000);
  const visitor = useVisitorFunnel(30, true);

  const [revenue, setRevenue] = useState<RevenueAttribution | null>(null);
  const [revenueError, setRevenueError] = useState(false);
  const loadRevenue = useCallback(async () => {
    setRevenueError(false);
    try {
      setRevenue(await apiClient.get<RevenueAttribution>('/leads/revenue-attribution'));
    } catch {
      setRevenueError(true);
    }
  }, []);
  useEffect(() => { loadRevenue(); }, [loadRevenue]);

  const sessions = useMemo(() => sessionsData?.sessions || [], [sessionsData]);
  const totalChats = sessionsData?.total ?? sessions.length;
  const capped = totalChats > sessions.length;

  // Chats per day, last 14 days, from the real session list.
  const daily = useMemo(() => {
    return [...Array(14)].map((_, i) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (13 - i));
      const next = new Date(date);
      next.setDate(next.getDate() + 1);
      const count = sessions.filter((s) => {
        const t = new Date(s.createdAt).getTime();
        return t >= date.getTime() && t < next.getTime();
      }).length;
      return { date, count };
    });
  }, [sessions]);
  const last7 = daily.slice(7).reduce((s, d) => s + d.count, 0);
  const prev7 = daily.slice(0, 7).reduce((s, d) => s + d.count, 0);
  const busiest = daily.reduce((best, d) => (d.count > best.count ? d : best), daily[0]);

  const measured = sessions.filter((s) => typeof (s as any).confidence === 'number');
  const avgConfidence = measured.length > 0
    ? Math.round(measured.reduce((sum, s) => sum + (s as any).confidence, 0) / measured.length)
    : null;
  const usefulPct = typeof data?.qualificationCompletionRate === 'number' ? data.qualificationCompletionRate : null;
  const handoffPct = typeof data?.handoffRate === 'number' ? data.handoffRate : null;

  // Visitor funnel rows: prefer the visit-to-lead journey, then the
  // step-by-step journey, then plain stage totals.
  const funnelRows = useMemo(() => {
    const v = visitor.data;
    if (!v) return [];
    const keep = (type: string) => type !== 'booking' || booking;
    if (v.engagementFunnel?.stages?.length) {
      return v.engagementFunnel.stages.filter((s) => keep(s.type)).map((s) => ({
        type: s.type, label: FUNNEL_LABELS[s.type] || plainStage(s.type),
        value: s.count, pct: s.conversionFromFirstPct,
      }));
    }
    if (v.sequentialFunnel?.length) {
      return v.sequentialFunnel.filter((s) => keep(s.type)).map((s) => ({
        type: s.type, label: FUNNEL_LABELS[s.type] || plainStage(s.type),
        value: s.sessions, pct: s.conversionFromFirstPct,
      }));
    }
    const order = ['page_view', 'product_view', 'add_to_cart', 'checkout_view', 'widget_open', 'message_sent', 'lead'];
    return order
      .map((type) => v.stages.find((s) => s.type === type))
      .filter((s): s is NonNullable<typeof s> => !!s && s.sessions > 0)
      .map((s) => ({
        type: s.type, label: FUNNEL_LABELS[s.type] || plainStage(s.type),
        value: s.sessions, pct: s.conversionFromPageViewPct,
      }));
  }, [visitor.data, booking]);
  const funnelMax = Math.max(...funnelRows.map((r) => r.value), 1);
  const visits = visitor.data?.totalSessions
    ?? visitor.data?.comparison?.current.totalSessions
    ?? funnelRows[0]?.value;
  const prevVisits = visitor.data?.comparison?.previous.totalSessions;
  const sharedDetails = funnelRows.find((r) => r.type === 'lead')?.value;
  const funnelUndercounts = !!(visitor.data?.sequentialTruncated || visitor.data?.engagementFunnel?.recordedTruncated);

  const stages = [...(data?.stageDistribution || [])].sort((a, b) => b.count - a.count).slice(0, 6);
  const stageTotal = (data?.stageDistribution || []).reduce((s, d) => s + d.count, 0);
  const concerns = [...(data?.topObjections || [])].filter((o) => o.count > 0).sort((a, b) => b.count - a.count).slice(0, 5);
  const ctaClicks = [...(data?.topCtaClicks || [])].filter((c) => c.count > 0).sort((a, b) => b.count - a.count).slice(0, 5);
  const topicRows = concerns.length > 0
    ? { title: `“${concerns[0].name}” comes up most`, sub: 'Concerns people raised in chats', rows: concerns }
    : ctaClicks.length > 0
      ? { title: `People tap “${ctaClicks[0].name}” most`, sub: 'Buttons tapped in chats', rows: ctaClicks }
      : null;

  const topCurrency = revenue?.currencies[0];
  const salesBySource = (revenue?.bySource || []).filter((r) => r.recordedDeals > 0);

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-6" aria-label="Loading results">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-3xl border border-hairline bg-surface" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-3xl border border-hairline bg-surface" />
        </div>
      </DashboardLayout>
    );
  }

  if (error) {
    return (
      <DashboardLayout>
        <PageHead title="Results" sub="How chats are turning into customers and sales." />
        <Panel className="text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="mt-3 text-sm text-muted-foreground">
            Results could not be loaded — this is a loading failure, not zero activity.
          </p>
          <div className="mt-5 flex justify-center">
            <DashButton variant="ghost" onClick={reload}>
              <RefreshCw className="size-4" /> Retry
            </DashButton>
          </div>
        </Panel>
      </DashboardLayout>
    );
  }

  const nothingYet = totalChats === 0 && !visitor.loading && funnelRows.length === 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Results"
        sub={store
          ? 'How chats are turning into customers, sign-ups and sales.'
          : booking
            ? 'How chats are turning into leads, bookings and sales.'
            : 'How chats are turning into customers and sales.'}
      />

      {nothingYet ? (
        <EmptyState
          icon={<BarChart3 className="size-6" />}
          title="No results yet"
          body="Once visitors start chatting on your website, you will see the numbers here — chats, customers and sales."
          actions={
            <>
              <DashButton onClick={() => navigate('/dashboard/widget')}>Check website chat</DashButton>
              <DashButton variant="ghost" onClick={reload}>
                <RefreshCw className="size-4" /> Refresh
              </DashButton>
            </>
          }
        />
      ) : (
        <div className="space-y-6">
          {/* The four numbers that matter */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <BigNumber
              label="Chats"
              value={totalChats.toLocaleString()}
              trend={!capped ? <TrendChip current={last7} previous={prev7} /> : undefined}
            >
              <Sub>{last7} in the last 7 days{capped ? ` · from the most recent ${sessions.length} loaded` : ''}</Sub>
            </BigNumber>
            <BigNumber
              label="Website visits · 30 days"
              value={visits != null ? visits.toLocaleString() : '—'}
              trend={visits != null ? <TrendChip current={visits} previous={prevVisits} /> : undefined}
            >
              <Sub>{visitor.error ? 'Visit tracking unavailable right now' : 'People who came to your site'}</Sub>
            </BigNumber>
            <BigNumber
              label={store ? 'Customers & sign-ups' : 'New leads'}
              value={revenue ? revenue.funnel.leads.toLocaleString() : '—'}
            >
              <Sub>
                {revenue
                  ? `${revenue.funnel.salesQualified} ready to buy${booking ? ` · ${revenue.funnel.bookings.confirmed} bookings confirmed` : ''}`
                  : revenueError ? 'Could not be loaded' : 'Loading…'}
              </Sub>
            </BigNumber>
            <BigNumber
              label="Sales recorded"
              value={topCurrency ? money(topCurrency.assistedRevenue, topCurrency.currency) : '—'}
            >
              <Sub>
                {revenueError
                  ? 'Could not be loaded'
                  : revenue && revenue.funnel.recordedDeals > 0
                    ? `${revenue.funnel.recordedDeals} ${revenue.funnel.recordedDeals === 1 ? 'sale' : 'sales'}${revenue.funnel.revenueCoveragePct != null ? ` · ${revenue.funnel.revenueCoveragePct}% of ${store ? 'customers' : 'leads'}` : ''}${revenue.currencies.length > 1 ? ` · plus ${revenue.currencies.slice(1).map((c) => money(c.assistedRevenue, c.currency)).join(', ')}` : ''}`
                    : 'None recorded yet — add one in Leads → Record a sale'}
              </Sub>
              {revenueError && (
                <button type="button" onClick={loadRevenue} className="mt-1 text-[13px] font-semibold underline underline-offset-2">
                  Retry
                </button>
              )}
            </BigNumber>
          </div>

          {/* Visitors first — core product */}
          <VisitorInsights kind={kind} />

          {/* Main chart */}
          <Section
            title={busiest.count > 0
              ? `Most chats came on ${busiest.date.toLocaleDateString('en', { weekday: 'long' })}`
              : 'Chats each day'}
            sub={`Last 14 days${capped ? ` · counted from the most recent ${sessions.length} chats` : ''}`}
          >
            <DayBars
              data={daily.map((d) => d.count)}
              labels={daily.map((d) => String(d.date.getDate()))}
              height={180}
              emptyText="No chats in the last 14 days."
            />
          </Section>

          <div className="grid gap-6 lg:grid-cols-5">
            {/* How far visitors get */}
            <div className="lg:col-span-3">
              <Section
                title={sharedDetails != null && visits
                  ? `${sharedDetails} of ${visits.toLocaleString()} visits shared their details`
                  : 'How far visitors get'}
                sub="Last 30 days · each step counts visits that reached it"
              >
                {visitor.loading ? (
                  <div className="h-40 animate-pulse rounded-2xl border border-hairline bg-surface" aria-label="Loading visitor journey" />
                ) : visitor.error ? (
                  <div role="alert" className="py-4 text-center">
                    <p className="text-sm text-muted-foreground">
                      The visitor journey could not be loaded — this is a loading failure, not zero traffic.
                    </p>
                    <DashButton variant="ghost" className="mt-3" onClick={visitor.reload}>
                      <RefreshCw className="size-4" /> Retry
                    </DashButton>
                  </div>
                ) : funnelRows.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    No visitor activity recorded yet. Once chat is live on your website,
                    visits and product views will show here.
                  </p>
                ) : (
                  <div className="space-y-3.5">
                    {funnelRows.map((row, i) => (
                      <HBar
                        key={row.type}
                        label={row.label}
                        value={row.value}
                        max={funnelMax}
                        muted={i > 0}
                        display={row.pct != null && i > 0 ? `${row.value} · ${row.pct}%` : String(row.value)}
                      />
                    ))}
                    {funnelUndercounts && (
                      <p className="pt-1 text-xs text-muted-foreground">Busy period — these counts may undercount slightly.</p>
                    )}
                  </div>
                )}
              </Section>
            </div>

            {/* Are chats going somewhere? */}
            <div className="lg:col-span-2">
              <Section title="Chats that went somewhere">
                <Donut
                  percent={usefulPct}
                  label="Useful chats"
                  sub="Shared contact details or sent 3+ messages"
                />
                <div className="mt-6 space-y-4">
                  {handoffPct != null && (
                    <UsageBar label="Asked for a person" used={handoffPct} total={100} display={`${handoffPct}%`} />
                  )}
                  {avgConfidence != null && (
                    <UsageBar label="Answers matched your info" used={avgConfidence} total={100} display={`${avgConfidence}%`} />
                  )}
                </div>
              </Section>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Where chats ended up */}
            <Section
              title={stages.length > 0 ? `Most chats end at “${plainStage(stages[0].stage).toLowerCase()}”` : 'Where chats ended up'}
              sub="Share of measured chats"
            >
              {stages.length > 0 ? (
                <div className="space-y-3.5">
                  {stages.map((item, i) => (
                    <HBar
                      key={item.stage}
                      label={plainStage(item.stage)}
                      value={item.count}
                      max={stages[0].count}
                      muted={i > 0}
                      display={stageTotal > 0 ? `${item.count} · ${Math.round((item.count / stageTotal) * 100)}%` : String(item.count)}
                    />
                  ))}
                </div>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">Nothing measured yet.</p>
              )}
            </Section>

            {/* Main concerns / most-tapped buttons */}
            <Section
              title={topicRows ? topicRows.title : 'Main concerns'}
              sub={topicRows?.sub}
            >
              {topicRows ? (
                <div className="space-y-3.5">
                  {topicRows.rows.map((row, i) => (
                    <HBar
                      key={row.name}
                      label={row.name}
                      value={row.count}
                      max={topicRows.rows[0].count}
                      muted={i > 0}
                      display={String(row.count)}
                    />
                  ))}
                </div>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No concerns raised in chats yet.
                </p>
              )}
            </Section>
          </div>

          {/* Where recorded sales came from — only when there are sales */}
          {salesBySource.length > 0 && (
            <Section title="Where recorded sales came from" sub="Recorded values only — nothing estimated">
              <div className="space-y-3.5">
                {salesBySource.map((row, i) => (
                  <HBar
                    key={row.source}
                    label={row.source.charAt(0).toUpperCase() + row.source.slice(1)}
                    value={row.recordedDeals}
                    max={Math.max(...salesBySource.map((r) => r.recordedDeals), 1)}
                    muted={i > 0}
                    display={`${row.recordedDeals} of ${row.leads}`}
                  />
                ))}
              </div>
              {revenue?.truncated && (
                <p className="mt-3 text-xs text-muted-foreground">Based on the most recent leads loaded.</p>
              )}
            </Section>
          )}

          <p className="text-xs text-muted-foreground">
            Totals only — no records of individual visitors. People who opt out of tracking are never counted.
          </p>
        </div>
      )}
    </DashboardLayout>
  );
}
