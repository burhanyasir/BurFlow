import { useState, useMemo, useEffect, useCallback } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { useAnalytics, useSessions, useVisitorFunnel } from '../../../hooks/useConversationIntelligence';
import { PageHead, DashButton, Panel, EmptyState, PanelHead } from '../../../components/dash/ui';
import { BigNumber, DayBars, HBar, Donut, UsageBar, TrendChip } from '../../../components/dash/charts';
import { useBusinessKind, shouldShowBookingRow, readyToActLabel, bookingRequestsLabel, customerStageShortLabel, recordedRevenueLabel, recordedDealNoun, recordDealActionLabel, type BusinessKind } from '../../../lib/business-kind';
import { rateOrNull } from '../dashboard/dashboardMetrics';
import { apiClient } from '../../../lib/api-client';
import { BarChart3, AlertTriangle, RefreshCw } from 'lucide-react';
import VisitorInsights from '../../../components/dash/VisitorInsights';
import { analyticsNothingYet, conversationScanCoverageNote, formatRecordedMoney, revenueScanCoverageNote, visitorListCoverageNote, type VisitorWindowDays } from '../../../lib/visitor-insights-core';
import { useAuth } from '../../../lib/auth-context';
import { canViewVisitorFunnel } from '../../../lib/owner-powers-core';

/**
 * Results — one calm page, visual first.
 * Four big numbers, chats per day, how far visitors get, where chats
 * end up, and the main concerns. Everything shown is real recorded
 * data; missing data says so instead of showing a made-up zero.
 */

function plainStage(stage: string, kind: BusinessKind): string {
  const map: Record<string, string> = {
    greeting: 'Just started', discovery: 'Asking questions', interest: 'Interested',
    evaluation: 'Comparing options', objection: 'Has concerns',
    purchase_intent: readyToActLabel(kind), customer: customerStageShortLabel(kind), support: 'Needs help',
  };
  if (map[stage]) return map[stage];
  const words = stage.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface RevenueAttribution {
  truncated: boolean;
  scannedLeads?: number | null;
  totalLeads?: number | null;
  funnel: {
    leads: number; salesQualified: number; salesQualifiedPct: number | null;
    bookings: { requested: number; confirmed: number; declined: number };
    bookingConfirmPct: number | null; recordedDeals: number; revenueCoveragePct: number | null;
  };
  currencies: { currency: string; assistedRevenue: number; recordedDeals: number; averageDeal: number }[];
  bySource: { source: string; leads: number; recordedDeals: number }[];
}

interface ResolutionAnalytics {
  totalConversations: number; resolvedConversations: number; openConversations: number;
  resolutionRatePercentage: number; aiResolved: number; humanResolved: number;
  aiResolutionRatePercentage: number;
  medianResolutionMinutes: number | null; p90ResolutionMinutes: number | null;
  medianFirstResponseMinutes: number | null;
  backlog: { unassigned: number; snoozed: number; escalated: number; urgent: number };
  sampled: boolean;
}

function minutesLabel(mins: number | null): string {
  if (mins == null) return '—';
  if (mins < 1) return '<1 min';
  if (mins < 60) return `${Math.round(mins)} min`;
  return `${(mins / 60).toFixed(1)} h`;
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <Panel padding="sm">
      <PanelHead title={title} sub={sub} />
      {children}
    </Panel>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 text-[13px] text-muted-foreground">{children}</p>;
}

export default function AnalyticsDashboard() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { kind } = useBusinessKind();
  const store = kind === 'store';

  const { data, loading, error, reload } = useAnalytics(15000);
  const { data: sessionsData } = useSessions(200, 0, 15000);
  const canViewVisitor = canViewVisitorFunnel(user?.role);
  // One window for the visitor panel and the visits headline below,
  // so the page never shows two windows' totals side by side.
  const [visitorDays, setVisitorDays] = useState<VisitorWindowDays>(30);
  const visitor = useVisitorFunnel(visitorDays, true, canViewVisitor);

  const [revenue, setRevenue] = useState<RevenueAttribution | null>(null);
  const [revenueError, setRevenueError] = useState(false);
  // Recorded-data rule: unknown kind mentions bookings only when some
  // were recorded; a store never does, even with a stray count.
  const booking = shouldShowBookingRow(kind,
    (revenue?.funnel.bookings.requested ?? 0)
    + (revenue?.funnel.bookings.confirmed ?? 0)
    + (revenue?.funnel.bookings.declined ?? 0));
  const loadRevenue = useCallback(async () => {
    setRevenueError(false);
    try {
      setRevenue(await apiClient.get<RevenueAttribution>('/leads/revenue-attribution'));
    } catch {
      setRevenueError(true);
    }
  }, []);
  useEffect(() => { loadRevenue(); }, [loadRevenue]);

  const [resolution, setResolution] = useState<ResolutionAnalytics | null>(null);
  const [resolutionError, setResolutionError] = useState(false);
  const loadResolution = useCallback(async () => {
    setResolutionError(false);
    try {
      setResolution(await apiClient.get<ResolutionAnalytics>('/analytics/resolution'));
    } catch {
      setResolutionError(true);
    }
  }, []);
  useEffect(() => { loadResolution(); }, [loadResolution]);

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
  const usefulPct = rateOrNull(data?.qualificationCompletionRate, data?.totalSessions);
  const handoffPct = rateOrNull(data?.handoffRate, data?.totalSessions);

  // One visitor funnel only: VisitorInsights below owns "how far
  // visitors got". This page used to render a second funnel from
  // the same endpoint with different steps and counts — two
  // different truths on one page. Only the visits headline is
  // read here; the short server cache absorbs the double fetch.
  const visits = visitor.data?.totalSessions
    ?? visitor.data?.comparison?.current.totalSessions;
  const prevVisits = visitor.data?.comparison?.previous.totalSessions;

  const stages = [...(data?.stageDistribution || [])].sort((a, b) => b.count - a.count).slice(0, 6);
  const stageTotal = (data?.stageDistribution || []).reduce((s, d) => s + d.count, 0);
  const concernsAll = [...(data?.topObjections || [])].filter((o) => o.count > 0).sort((a, b) => b.count - a.count);
  const concerns = concernsAll.slice(0, 5);
  const ctaAll = [...(data?.topCtaClicks || [])].filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
  const ctaClicks = ctaAll.slice(0, 5);
  // dash1153: the backend caps concerns at 5 of 6 possible kinds and
  // this page slices again — disclose the cut from the shipped
  // distinct total (shared note, silent when complete, no invented
  // total on legacy payloads) instead of reading as the whole list.
  const topicRows = concerns.length > 0
    ? { title: `“\u2068${concerns[0].name}\u2069” comes up most`, sub: 'Concerns people raised in chats', rows: concerns, note: visitorListCoverageNote(concerns.length, concernsAll.length, data?.topObjectionsTotal, 'concerns') }
    : ctaClicks.length > 0
      ? { title: `People tap “\u2068${ctaClicks[0].name}\u2069” most`, sub: 'Buttons tapped in chats', rows: ctaClicks, note: visitorListCoverageNote(ctaClicks.length, ctaAll.length, data?.topCtaClicksTotal, 'buttons') }
      : null;
  const topCurrency = revenue?.currencies[0];
  const salesBySource = (revenue?.bySource || []).filter((r) => r.recordedDeals > 0);

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-4" aria-label="Loading results">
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
        <PageHead title="Analytics" sub={kind === 'booking' ? 'How chats are turning into leads and bookings.' : kind === 'saas' ? 'How chats are turning into leads and demos.' : 'How chats are turning into customers and sales.'} />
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

  // "Nothing yet" only when chats, visitor/bought activity AND
  // revenue attribution all loaded and recorded nothing — a store
  // with reported orders/revenue but no chats/visits yet must see
  // its bought numbers, not a fresh-start screen.
  const nothingYet = analyticsNothingYet({
    totalChats,
    visitorLoading: visitor.loading,
    visitorError: !!visitor.error,
    visitor: visitor.data,
    revenue,
    revenueError,
  });

  return (
    <DashboardLayout>
      <PageHead
        title="Analytics"
        sub={store
          ? 'How chats are turning into customers, sign-ups and sales.'
          : booking
            ? `How chats are turning into leads and ${kind === 'saas' ? 'demos' : 'bookings'}.`
            : 'How chats are turning into customers and sales.'}
      />

      {nothingYet ? (
        <EmptyState
          icon={<BarChart3 className="size-6" />}
          title="No results yet"
          body={store
            ? 'Once visitors start chatting on your website, you will see the numbers here — chats, customers and sales.'
            : booking
              ? `Once visitors start chatting on your website, you will see the numbers here — chats, leads and ${kind === 'saas' ? 'demo requests' : 'bookings'}.`
              : 'Once visitors start chatting on your website, you will see the numbers here — chats, customers and sales.'}
          actions={
            <>
              <DashButton onClick={() => navigate('/dashboard/widget')}>Check website chat</DashButton>
              {/* Refresh must reload every source this empty state
                  is gated on — chats, visitor funnel and revenue —
                  or first visits never clear "No results yet". */}
              <DashButton variant="ghost" onClick={() => { reload(); visitor.reload(); loadRevenue(); }}>
                <RefreshCw className="size-4" /> Refresh
              </DashButton>
            </>
          }
        />
      ) : (
        <div className="space-y-4">
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm">
            <strong>{totalChats.toLocaleString()} chats</strong>
            {visits != null ? <> · <strong>{visits.toLocaleString()}</strong> website visits in {visitor.data?.days ?? visitorDays} days</> : null}
            {revenue ? <> · <strong>{revenue.funnel.leads.toLocaleString()}</strong> {store ? 'customers & sign-ups' : 'new leads'}</> : null}
            {topCurrency ? <> · <strong>{formatRecordedMoney(topCurrency.assistedRevenue, topCurrency.currency)}</strong> recorded</> : null}
            <span className="block text-xs text-muted-foreground">Visitor journey first below. To record a sale, open the lead in CRM and use its Value section.</span>
          </div>
          {conversationScanCoverageNote(data, 'Chat-quality numbers below') && (
            <div role="alert" className="rounded-2xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm font-medium text-warning-600">
              {conversationScanCoverageNote(data, 'Chat-quality numbers below')}
            </div>
          )}
          {/* dash1053-dec29: leads/revenue aggregates cover the
              newest 10,000 leads only past that cap — name the
              cut with the tiles, not only under sales-by-source
              (absent when no loaded lead has a recorded deal). */}
          {revenueScanCoverageNote(revenue) && (
            <div role="alert" className="rounded-2xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm font-medium text-warning-600">
              {revenueScanCoverageNote(revenue)}
            </div>
          )}
          {/* Visitors first — core product */}
          <VisitorInsights kind={kind} days={visitorDays} onDaysChange={setVisitorDays} />

          {/* The four numbers that matter */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <BigNumber
              label="Chats"
              value={totalChats.toLocaleString()}
              trend={!capped ? <TrendChip current={last7} previous={prev7} /> : undefined}
            >
              <Sub>{last7} in the last 7 days{capped ? ` · from the most recent ${sessions.length} loaded` : ''}</Sub>
            </BigNumber>
            <BigNumber
              label={store ? 'Customers & sign-ups' : 'New leads'}
              value={revenue ? `${revenue.funnel.leads.toLocaleString()}${revenue.truncated ? '+' : ''}` : '—'}
            >
              <Sub>
                {revenue
                  ? `${revenue.funnel.salesQualified} ${readyToActLabel(kind).toLowerCase()}${booking ? ` · ${revenue.funnel.bookings.confirmed} ${bookingRequestsLabel(kind).toLowerCase().replace(' requests', 's')} confirmed` : ''}`
                  : revenueError ? 'Could not be loaded' : 'Loading…'}
              </Sub>
            </BigNumber>
            <BigNumber
              label={recordedRevenueLabel(kind)}
              value={topCurrency ? `${formatRecordedMoney(topCurrency.assistedRevenue, topCurrency.currency)}${revenue?.truncated ? '+' : ''}` : '—'}
            >
              <Sub>
                {revenueError
                  ? 'Could not be loaded'
                  : revenue && revenue.funnel.recordedDeals > 0
                    ? `${revenue.funnel.recordedDeals} ${recordedDealNoun(kind, revenue.funnel.recordedDeals)}${revenue.funnel.revenueCoveragePct != null ? ` · ${revenue.funnel.revenueCoveragePct}% of ${store ? 'customers' : 'leads'}` : ''}${revenue.currencies.length > 1 ? ` · plus ${revenue.currencies.slice(1).map((c) => formatRecordedMoney(c.assistedRevenue, c.currency)).join(', ')}` : ''}`
                    : revenue?.truncated
                      ? `None recorded in the newest leads loaded — older leads are not included · record it from the lead's Value section in CRM`
                      : `None recorded yet — record it from the lead's Value section in CRM`}
              </Sub>
              {revenueError && (
                <button type="button" onClick={loadRevenue} className="mt-1 inline-flex min-h-6 items-center text-[13px] font-semibold underline underline-offset-2">
                  Retry
                </button>
              )}
            </BigNumber>
          </div>

          {/* Resolution analytics (Intercom-style): only chats with
              an explicit resolve stamp count — quiet chats do not
              inflate the rate. */}
          <details className="rounded-3xl border border-hairline bg-surface p-4">
            <summary className="flex min-h-11 cursor-pointer items-center text-[15px] font-bold tracking-tight">Chat quality &amp; resolution</summary>
          <Section
            title="Chats resolved"
            sub={resolution?.sampled ? 'From the most recent 5,000 chats' : 'Closed by your agent or your team'}
          >
            {resolutionError ? (
              <p className="text-sm text-muted-foreground">
                Resolution numbers could not be loaded.{' '}
                <button type="button" onClick={loadResolution} className="font-semibold underline underline-offset-2">Retry</button>
              </p>
            ) : !resolution ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                <BigNumber label="Resolution rate" value={`${resolution.resolutionRatePercentage}%`}>
                  <Sub>{resolution.resolvedConversations} of {resolution.totalConversations} chats resolved · {resolution.openConversations} still open</Sub>
                </BigNumber>
                <BigNumber label="Resolved by agent" value={`${resolution.aiResolutionRatePercentage}%`}>
                  <Sub>{resolution.aiResolved} by agent · {resolution.humanResolved} by your team</Sub>
                </BigNumber>
                <BigNumber label="Median time to resolve" value={minutesLabel(resolution.medianResolutionMinutes)}>
                  <Sub>{resolution.p90ResolutionMinutes != null ? `90% within ${minutesLabel(resolution.p90ResolutionMinutes)}` : 'No resolved chats yet'}</Sub>
                </BigNumber>
                <BigNumber label="Median first reply" value={minutesLabel(resolution.medianFirstResponseMinutes)}>
                  <Sub>{resolution.backlog.unassigned} unassigned · {resolution.backlog.urgent} urgent · {resolution.backlog.snoozed} snoozed</Sub>
                </BigNumber>
              </div>
            )}
          </Section>

          </details>

          {/* Main chart */}
          <Section
            title={busiest.count > 0
              ? `Most chats came on ${busiest.date.toLocaleDateString(undefined, { weekday: 'long' })}`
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

          {/* Are chats going somewhere? (The one visitor funnel is
              inside VisitorInsights above — no second funnel here.) */}
          <Section title="Chats that went somewhere">
            <div className="mx-auto max-w-xl">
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
            </div>
          </Section>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Where chats ended up */}
            <Section
              title={stages.length > 0 ? `Most chats end at “${plainStage(stages[0].stage, kind).toLowerCase()}”` : 'Where chats ended up'}
              sub="Share of measured chats"
            >
              {stages.length > 0 ? (
                <div className="space-y-3.5">
                  {stages.map((item, i) => (
                    <HBar
                      key={item.stage}
                      label={plainStage(item.stage, kind)}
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
                  {topicRows.note && (
                    <p className="text-xs text-muted-foreground">{topicRows.note}</p>
                  )}
                </div>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No concerns raised in chats yet.
                </p>
              )}
            </Section>
          </div>

          {/* Where recorded revenue came from — only when there is some */}
          {salesBySource.length > 0 && (
            <details className="rounded-3xl border border-hairline bg-surface p-4">
              <summary className="flex min-h-11 cursor-pointer items-center text-[15px] font-bold tracking-tight">Revenue detail</summary>
            <Section title={`Where recorded ${recordedDealNoun(kind, 2)} came from`} sub="Recorded values only — nothing estimated">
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
            </Section>
            </details>
          )}

          <p className="text-xs text-muted-foreground">
            Totals only — no records of individual visitors. People who opt out of tracking are never counted.
          </p>
        </div>
      )}
    </DashboardLayout>
  );
}
