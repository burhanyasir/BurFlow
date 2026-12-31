import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CalendarCheck,
  Clock,
  HelpCircle,
  MessageSquare,
  UserRound,
  Users,
} from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, PanelHead, EmptyState, ErrorBanner, Skeleton } from '../../../components/dash/ui';
import { BigNumber, DayBars, HBar, Donut, UsageBar, TrendChip } from '../../../components/dash/charts';
import { useAuth } from '../../../lib/auth-context';
import { useSessions, useAnalytics, useVisitorFunnel, fetchActionInbox, type ActionInbox, type ActionKind } from '../../../hooks/useConversationIntelligence';
import { isAdmin } from '../../../lib/rbac';
import { funnelLabel } from '../../../types/conversation-intelligence';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { useBusinessKind, shouldShowBookingRow, customersLabel, readyToActLabel, customerStageLabel, peopleNoun, personNoun, waitingPeopleLabel, inboxTruncatedOlderPhrase, type BusinessKind } from '../../../lib/business-kind';
import { fetchWithAuth } from '../../../lib/api-client';
import { rateOrNull, coverageOrNull, countOrNull, loadedWindowCoversSince, floorCountLabel } from './dashboardMetrics';
import VisitorInsights from '../../../components/dash/VisitorInsights';
import CommandCentre from '../../../components/dash/CommandCentre';
import { visitorHasRecordedActivity, conversationScanCoverageNote } from '../../../lib/visitor-insights-core';
import { canViewVisitorFunnel } from '../../../lib/owner-powers-core';

/**
 * Owner home, kept to what can be read in five seconds:
 * greeting + one status sentence, what needs the owner (only when
 * something does), four big numbers, one chart, where chats got to,
 * how much business info is ready, and setup progress while setup is
 * unfinished. Booking numbers/wording appear only for appointment
 * businesses (or unknown kind with recorded requests); a store
 * sees customers and questions.
 * Every figure comes from the existing hooks/APIs below — unavailable
 * data renders "—", never a made-up zero.
 */

function startOfDayOffset(daysAgo: number): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.getTime();
}

function getLast7Days(): string[] {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toDateString());
  }
  return days;
}

const STAGE_ORDER = [
  'greeting', 'discovery', 'interest', 'evaluation',
  'objection', 'purchase_intent', 'customer', 'support',
];

function plainStageLabel(stage: string, kind: BusinessKind): string {
  switch (stage) {
    case 'greeting': return 'Said hello';
    case 'discovery': return 'Asking questions';
    case 'interest': return 'Interested';
    case 'evaluation': return 'Comparing options';
    case 'objection': return 'Had concerns';
    case 'purchase_intent':
      return readyToActLabel(kind);
    case 'customer': return customerStageLabel(kind);
    case 'support': return 'Needed help';
    default: return funnelLabel(stage, kind);
  }
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user, tenant } = useAuth();
  const { kind } = useBusinessKind();
  const { data: analyticsData, loading: analyticsLoading, error: analyticsError, reload: reloadAnalytics } = useAnalytics();
  const { data: sessionsData, loading: sessionsLoading, error: sessionsError, reload: reloadSessions } = useSessions(200, 0);
  const { dashboard, loading: onboardingLoading, error: onboardingError, refresh: refreshOnboarding } = useOnboarding();
  // Visitor/bought activity for the empty-state gate below. The
  // VisitorInsights panel fetches the same summary; the short
  // server cache absorbs the double fetch (same as Results).
  const canViewVisitor = canViewVisitorFunnel(user?.role);
  const visitor = useVisitorFunnel(30, true, canViewVisitor);

  const [inbox, setInbox] = useState<ActionInbox | null>(null);
  const [inboxError, setInboxError] = useState(false);
  const loadInbox = useCallback(async () => {
    try {
      setInbox(await fetchActionInbox(20));
      setInboxError(false);
    } catch {
      setInboxError(true);
    }
  }, []);
  useEffect(() => { loadInbox(); }, [loadInbox]);
  // Same recorded-data rule as the visitor funnel: unknown kind shows
  // the booking tile only when requests were actually recorded, a
  // store never does — otherwise waiting requests were invisible on
  // Home for owners who never saved a business type.
  const bookingVisible = shouldShowBookingRow(kind, inbox?.counts.booking ?? 0);

  const [monitoring, setMonitoring] = useState<any>(null);
  const [subscription, setSubscription] = useState<any>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadExternal = useCallback(async () => {
    setExternalError(null);
    // A non-2xx response is a load failure, not data: treating its error
    // body as monitoring rendered fake zeros. Billing only supplies
    // display names here (plan/usage live in the shell), so its failure
    // falls back silently instead of flagging the whole page.
    const loadJson = async (path: string) => {
      const res = await fetchWithAuth(path);
      if (!res.ok) throw new Error(`${path} failed (${res.status})`);
      return res.json();
    };
    const [monRes, subRes] = await Promise.allSettled([
      loadJson('/api/admin/knowledge/monitoring'),
      loadJson('/api/billing/current'),
    ]);
    if (monRes.status === 'fulfilled') setMonitoring(monRes.value);
    if (subRes.status === 'fulfilled') setSubscription(subRes.value);
    if (monRes.status === 'rejected') {
      setExternalError('Some dashboard data could not be loaded.');
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadExternal(); }, [loadExternal]);

  const isBusy = loading || analyticsLoading || sessionsLoading || onboardingLoading;

  const sessions = useMemo(() => sessionsData?.sessions || [], [sessionsData]);
  const totalSessions = sessionsData?.total || 0;
  const sessionsKnown = !sessionsError || sessions.length > 0;

  // null = monitoring unavailable, distinct from a real 0 documents.
  const indexedDocs = countOrNull(monitoring?.indexedDocuments);
  const totalDocs = countOrNull(monitoring?.totalDocuments);
  const knowledgeCoverage = coverageOrNull(indexedDocs, totalDocs);

  // qualificationCompletionRate is already a 0-100 percentage: share of
  // chats that shared contact details or kept talking. Null (render —)
  // when analytics is absent or the rate was computed over zero chats.
  const usefulChatRate = rateOrNull(analyticsData?.qualificationCompletionRate, analyticsData?.totalSessions);

  // dash2253: the API ships null (not measured — no per-answer
  // grounded signal is stored). A legacy/corrupt out-of-range
  // value refuses too; capping it at 100% would fabricate the
  // same percent the backend stopped inventing (dash1953 rule).
  const groundedRate = totalSessions > 0
    && typeof dashboard?.groundedAnswerRate === 'number'
    && Number.isFinite(dashboard.groundedAnswerRate)
    && dashboard.groundedAnswerRate >= 0
    && dashboard.groundedAnswerRate <= 100
    ? Math.round(dashboard.groundedAnswerRate)
    : null;

  const workspaceName = subscription?.companyName || subscription?.workspaceName || tenant?.name || 'your business';
  const welcomeName = subscription?.contactName || user?.name?.split(' ')[0];

  // ── Chats this week vs the 7 days before, from session dates ──
  const last7Days = useMemo(() => getLast7Days(), []);
  const dailyCounts = useMemo(
    () => last7Days.map((day) => sessions.filter((s) => new Date(s.createdAt).toDateString() === day).length),
    [sessions, last7Days],
  );
  const chatsThisWeek = dailyCounts.reduce((sum, n) => sum + n, 0);
  const chatsPreviousWeek = useMemo(() => {
    const from = startOfDayOffset(13);
    const until = startOfDayOffset(6);
    return sessions.filter((s) => {
      const t = new Date(s.createdAt).getTime();
      return t >= from && t < until;
    }).length;
  }, [sessions]);
  // Sessions are capped at the latest 200. The week-over-week trend is
  // only honest if that window reaches back past 14 days (or holds
  // every chat); otherwise the previous week would be undercounted.
  const oldestLoadedMs = useMemo(
    () => (sessions.length === 0
      ? null
      : Math.min(...sessions.map((s) => new Date(s.createdAt).getTime()))),
    [sessions],
  );
  const windowComplete = useMemo(() => {
    if (totalSessions <= sessions.length) return true;
    if (oldestLoadedMs === null) return false;
    return oldestLoadedMs <= startOfDayOffset(13);
  }, [sessions.length, totalSessions, oldestLoadedMs]);
  // The weekly count itself is exact under a weaker condition than
  // the trend: every chat is loaded, or the oldest loaded chat
  // predates the 7-day window (then no this-week chat sits past
  // the 200 cap). Otherwise it is a floor — the status sentence
  // must not claim it exactly (dash0953-dec29).
  const thisWeekComplete = loadedWindowCoversSince(
    totalSessions, sessions.length, oldestLoadedMs, startOfDayOffset(6),
  );
  const chatsTodayFromServer = typeof dashboard?.conversationsToday === 'number';
  const chatsToday = chatsTodayFromServer
    ? dashboard.conversationsToday
    : sessionsKnown
      ? dailyCounts[6]
      : null;
  // The server count is exact; the capped-list fallback is a floor
  // when today's chats may sit past the loaded window.
  const chatsTodayIsFloor = !chatsTodayFromServer && chatsToday !== null
    && !loadedWindowCoversSince(
      totalSessions, sessions.length, oldestLoadedMs, startOfDayOffset(0),
    );

  // ── Where chats got to (analytics stages, else latest sessions) ──
  const funnel = useMemo(() => {
    const fromAnalytics = (analyticsData?.stageDistribution || [])
      .filter((s) => s.count > 0)
      .map((s) => ({ stage: s.stage, count: s.count }));
    let rows = fromAnalytics;
    if (rows.length === 0) {
      const map = new Map<string, number>();
      for (const s of sessions) {
        const stage = s.funnelStage || 'unknown';
        map.set(stage, (map.get(stage) || 0) + 1);
      }
      rows = [...map.entries()].map(([stage, count]) => ({ stage, count }));
    }
    const rank = (stage: string) => {
      const i = STAGE_ORDER.indexOf(stage);
      return i === -1 ? STAGE_ORDER.length : i;
    };
    return rows
      .sort((a, b) => rank(a.stage) - rank(b.stage) || b.count - a.count)
      .slice(0, 6);
  }, [analyticsData, sessions]);
  const funnelMax = Math.max(...funnel.map((f) => f.count), 0);

  // ── Needs your attention: only kinds with something waiting ──
  // Booking items only for appointment businesses; admin-only pages
  // only linked for users who can open them (same rule as the nav).
  const attentionTiles: Array<{ kind: ActionKind; label: string; href: string; icon: ReactNode; count: number }> = inbox
    ? [
        { kind: 'handoff' as ActionKind, label: waitingPeopleLabel(kind), href: '/agent', icon: <UserRound className="size-4" />, count: inbox.counts.handoff },
        ...(bookingVisible
          ? [{
              kind: 'booking' as ActionKind,
              label: kind === 'saas' ? 'Demo requests waiting' : 'Booking requests waiting',
              href: '/dashboard/leads',
              icon: <CalendarCheck className="size-4" />,
              count: inbox.counts.booking,
            }]
          : []),
        ...((inbox.counts.order ?? 0) > 0
          ? [{
              kind: 'order' as ActionKind,
              label: 'Order requests waiting',
              href: '/dashboard/leads',
              icon: <Clock className="size-4" />,
              count: inbox.counts.order,
            }]
          : []),
        ...(isAdmin(user)
          ? [
              { kind: 'unanswered' as ActionKind, label: "Questions it couldn't answer", href: '/dashboard/unanswered', icon: <HelpCircle className="size-4" />, count: inbox.counts.unanswered },
              { kind: 'followup' as ActionKind, label: 'Follow-ups due', href: '/dashboard/followups', icon: <Clock className="size-4" />, count: inbox.counts.followup },
            ]
          : []),
      ].filter((t) => t.count > 0)
    : [];
  const attentionTotal = inbox ? attentionTiles.reduce((sum, t) => sum + t.count, 0) : null;
  // Booking/followup counts are scan-bounded (hunt0553): past the
  // bound they cover the newest leads only, so totals read as
  // floors and the all-clear sentences stay qualified.
  const inboxTruncated = inbox?.truncated === true;
  const tileCapped = (tile: { kind: ActionKind }) =>
    inboxTruncated && (tile.kind === 'booking' || tile.kind === 'followup');

  // ── Setup progress, shown only while setup is unfinished ──
  // Hide once the owner has done their part (business info added + chat
  // on the website). The first customer chat is not in their control,
  // so it must not keep setup on screen forever. Unknown doc counts
  // (null) never hide it.
  const setupStepsDone = ((totalDocs ?? 0) > 0 ? 1 : 0) + (dashboard?.widgetInstalled ? 1 : 0) + (totalSessions > 0 ? 1 : 0);
  const setupComplete = totalDocs !== null && totalDocs > 0 && !!dashboard?.widgetInstalled;
  const nextSetupStep = !(totalDocs !== null && totalDocs > 0)
    ? { label: 'Add your business info', href: '/dashboard/knowledge' }
    : !dashboard?.widgetInstalled
      ? { label: 'Put chat on your website', href: '/dashboard/widget' }
      : { label: 'Open setup guide', href: '/dashboard/onboarding' };

  // Recorded visitor/bought activity is data too: a store with
  // reported orders/revenue (or visits/leads/bookings) but no
  // chats or business docs yet must see the visitor panel, not a
  // fresh-start screen that hides bought entirely.
  const hasData = totalSessions > 0 || (totalDocs !== null && totalDocs > 0)
    || visitorHasRecordedActivity(visitor.data);
  // Only call it "empty" when the loads that would prove otherwise
  // actually succeeded — a failed load shows "—" figures, not a
  // fresh-start screen.
  const showEmpty = !isBusy && !hasData && !sessionsError && !analyticsError
    && totalDocs !== null && !visitor.loading && !visitor.error;

  // One plain status sentence. It never claims "nothing needs you"
  // unless the inbox actually loaded and is clear for this kind.
  const statusSentence = attentionTotal !== null && attentionTotal > 0
    ? `${inboxTruncated ? `At least ${attentionTotal}` : attentionTotal} thing${attentionTotal === 1 ? '' : 's'} need${attentionTotal === 1 ? 's' : ''} you below — everything else is handled.`
    : inboxError
      ? `Here's how \u2068${workspaceName}\u2069 is doing this week.`
      : !dashboard?.widgetInstalled && !onboardingLoading
        ? `Put chat on your website so ${peopleNoun(kind)} can start talking to your agent.`
        : chatsThisWeek > 0
          ? `Your agent handled ${floorCountLabel(chatsThisWeek, thisWeekComplete)} chat${chatsThisWeek === 1 ? '' : 's'} this week${attentionTotal === 0 && !inboxTruncated ? ' and nothing needs you right now' : ''}.`
          : totalSessions > 0
            ? `No chats yet this week${attentionTotal === 0 && !inboxTruncated ? ' — and nothing needs you right now' : ''}.`
            : `Chat is live on your website and waiting for the first ${personNoun(kind)}.`;

  const attentionSection = inboxError && !inbox ? (
    <Panel className="mb-6">
      <PanelHead
        title="Needs your attention"
        sub="Could not check what needs you right now — nothing is shown as zero."
        actions={<DashButton variant="ghost" onClick={loadInbox}>Retry</DashButton>}
        className="mb-0"
      />
    </Panel>
  ) : attentionTiles.length > 0 ? (
    <section aria-label="Needs your attention" className="mb-6">
      <h2 className="mb-3 text-base font-bold tracking-tight sm:text-lg">Needs your attention</h2>
      <div className={`grid grid-cols-2 gap-3 ${attentionTiles.length > 2 ? 'xl:grid-cols-4' : 'sm:grid-cols-2'}`}>
        {attentionTiles.map((tile) => (
          <button
            key={tile.kind}
            type="button"
            onClick={() => navigate(tile.href)}
            aria-label={`${tile.label}: ${tileCapped(tile) ? `at least ${tile.count}` : tile.count}`}
            className="rounded-3xl border border-primary/30 bg-surface p-5 text-left shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
              <span className="text-primary">{tile.icon}</span>
              {tile.label}
              <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
            </span>
            <span className="mt-1 block font-display text-4xl font-bold tabular-nums tracking-tight">{tileCapped(tile) ? `${tile.count}+` : tile.count}</span>
          </button>
        ))}
      </div>
      {inboxTruncated && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          Counts cover your newest leads only — {inboxTruncatedOlderPhrase(kind, bookingVisible)} past the scan limit may not be included.
        </p>
      )}
    </section>
  ) : null;

  const setupPanel = setupComplete ? null : (
    <Panel>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <UsageBar
            label="Setup"
            used={setupStepsDone}
            total={3}
            display={`${setupStepsDone} of 3 done`}
          />
          <p className="mt-2 text-sm text-muted-foreground">
            Next: {nextSetupStep.label.toLowerCase()}.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <DashButton onClick={() => navigate(nextSetupStep.href)}>
            {nextSetupStep.label}
            <ArrowRight className="size-4" />
          </DashButton>
          {nextSetupStep.href !== '/dashboard/onboarding' && (
            <DashButton variant="ghost" onClick={() => navigate('/dashboard/onboarding')}>
              Setup guide
            </DashButton>
          )}
        </div>
      </div>
    </Panel>
  );

  return (
    <DashboardLayout>
      <PageHead
        title={welcomeName ? `Welcome back, \u2068${welcomeName}\u2069` : 'Welcome back'}
        sub={statusSentence}
        actions={
          <DashButton onClick={() => navigate('/dashboard/leads')}>
            <Users className="size-4" /> {customersLabel(kind)}
          </DashButton>
        }
      />

      {attentionSection}

      {(analyticsError || sessionsError || onboardingError || externalError || visitor.error) && !isBusy && (
        <ErrorBanner
          className="mb-6"
          message="Some dashboard data could not be loaded, so figures below may be incomplete. Unavailable values show as — rather than zero."
          onRetry={() => { reloadAnalytics(); reloadSessions(); refreshOnboarding(); loadExternal(); loadInbox(); visitor.reload(); }}
        />
      )}

      {isBusy ? (
        <div className="space-y-6" aria-label="Loading your dashboard">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32 rounded-3xl border border-hairline" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-3xl border border-hairline" />
        </div>
      ) : showEmpty ? (
        <div className="space-y-6">
          <EmptyState
            icon={<MessageSquare className="size-6" />}
            title="Your results will appear here"
            body={bookingVisible
              ? `Once chat is on your website and ${peopleNoun(kind)} start using it, you will see their chats, leads and ${kind === 'saas' ? 'demo requests' : 'bookings'} here.`
              : 'Once chat is on your website and customers start using it, you will see their chats, questions and sign-ups here.'}
            actions={
              <DashButton onClick={() => navigate(nextSetupStep.href)}>
                {nextSetupStep.label}
              </DashButton>
            }
          />
          {setupPanel}
        </div>
      ) : (
        <div className="owner-home space-y-6">
          {/* ── Visitors first: the core product, above chat numbers ── */}
          <VisitorInsights kind={kind} compact />

          {/* Command Centre (Burhan pick A): rich analytics from
              the same already-fetched data — revenue attribution,
              conversion, cohorts, busy hours, agent health, alerts. */}
          <CommandCentre
            kind={kind}
            visitor={visitor.data}
            analytics={analyticsData}
            sessions={sessions}
            sessionsState={sessionsLoading && sessions.length === 0 ? 'loading' : sessionsError && sessions.length === 0 ? 'error' : 'ready'}
            groundedRate={groundedRate}
            unanswered={inbox ? inbox.counts.unanswered : null}
            handoffWaiting={inbox ? inbox.counts.handoff : null}
          />

          {/* ── Four big numbers ── */}
          <div className="owner-kpis grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:gap-4 xl:grid-cols-4">
            <BigNumber
              label="Chats this week"
              value={sessionsKnown ? `${chatsThisWeek.toLocaleString()}${thisWeekComplete ? '' : '+'}` : '—'}
              trend={sessionsKnown && windowComplete
                ? <TrendChip current={chatsThisWeek} previous={chatsPreviousWeek} />
                : undefined}
              onClick={() => navigate('/dashboard/conversations')}
            >
              {sessionsKnown && !windowComplete && (
                <p className="mt-1.5 text-xs text-muted-foreground">From your latest {sessions.length} chats</p>
              )}
            </BigNumber>
            <BigNumber
              label={bookingVisible ? 'Chats that became leads' : 'Chats that left their details'}
              value={usefulChatRate === null ? '—' : `${usefulChatRate}%`}
              onClick={() => navigate('/dashboard/leads')}
            >
              <p className="mt-1.5 text-xs text-muted-foreground">
                {usefulChatRate === null
                  ? 'Not measured yet'
                  : 'Shared contact details or kept talking'}
              </p>
            </BigNumber>
            <BigNumber
              label="Answers from your info"
              value={groundedRate === null ? '—' : `${groundedRate}%`}
              onClick={() => navigate('/dashboard/knowledge')}
            >
              <p className="mt-1.5 text-xs text-muted-foreground">
                {groundedRate === null ? 'Not measured yet' : 'Of measured answers'}
              </p>
            </BigNumber>
            {bookingVisible ? (
              <BigNumber
                label={kind === 'saas' ? 'Demo requests waiting' : 'Booking requests waiting'}
                value={inbox ? `${inbox.counts.booking.toLocaleString()}${inboxTruncated ? '+' : ''}` : '—'}
                onClick={() => navigate('/dashboard/leads')}
              >
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {inbox ? (inboxTruncated ? 'Waiting for you to confirm — newest leads only' : 'Waiting for you to confirm') : 'Could not be loaded'}
                </p>
              </BigNumber>
            ) : (
              <BigNumber
                label="Chats today"
                value={chatsToday === null ? '—' : `${chatsToday.toLocaleString()}${chatsTodayIsFloor ? '+' : ''}`}
                onClick={() => navigate('/dashboard/conversations')}
              >
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {chatsTodayIsFloor
                    ? `Since midnight · from your latest ${sessions.length} chats`
                    : 'Since midnight'}
                </p>
              </BigNumber>
            )}
          </div>

          {/* dash1032: the lead-rate/funnel aggregates come from
              the bounded newest-5,000 conversation scan — past it
              they are not full totals and must say so here too,
              not only on Results. */}
          {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page') && (
            <p role="status" className="-mt-3 text-xs text-muted-foreground">
              {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page')}
            </p>
          )}

          {/* ── One main chart ── */}
          <Panel>
            <PanelHead
              title="Chats — last 7 days"
              sub={totalSessions > sessions.length
                ? `Based on your latest ${sessions.length} of ${totalSessions.toLocaleString()} chats.`
                : undefined}
              className="mb-0"
            />
            <div className="mt-6">
              {sessionsKnown ? (
                <DayBars
                  data={dailyCounts}
                  labels={last7Days.map((day, i) => (i === 6 ? 'Today' : day.slice(0, 3)))}
                  height={200}
                  emptyText="No chats in the last 7 days."
                />
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Chats could not be loaded right now.
                </p>
              )}
            </div>
          </Panel>

          {/* ── Where chats got to + business info ready ── */}
          <div className="owner-split grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHead title="Where chats got to" sub="How far each chat went" className="mb-0" />
              {funnel.length === 0 ? (
                <p className="mt-6 text-sm text-muted-foreground">
                  {sessionsKnown ? `No ${personNoun(kind)} chats yet.` : 'Chats could not be loaded right now.'}
                </p>
              ) : (
                <div className="mt-5 space-y-3.5">
                  {funnel.map((row) => (
                    <HBar
                      key={row.stage}
                      label={plainStageLabel(row.stage, kind)}
                      value={row.count}
                      max={funnelMax}
                      display={row.count.toLocaleString()}
                    />
                  ))}
                </div>
              )}
            </Panel>
            <Panel>
              <PanelHead title="Your business info" className="mb-0" />
              <div className="mt-4 flex justify-center">
                <Donut
                  percent={knowledgeCoverage}
                  label="ready for answers"
                  sub={
                    totalDocs === null
                      ? 'Business info counts are unavailable right now.'
                      : totalDocs === 0
                        ? 'No business info added yet — add some so answers stay accurate.'
                        : `${indexedDocs ?? '—'} of ${totalDocs} document${totalDocs === 1 ? '' : 's'} ready to use`
                  }
                />
              </div>
              <div className="mt-4 text-center">
                <DashButton variant="ghost" size="sm" onClick={() => navigate('/dashboard/knowledge')}>
                  Business info
                  <ArrowRight className="size-3.5" />
                </DashButton>
              </div>
            </Panel>
          </div>

          {setupPanel}
        </div>
      )}
    </DashboardLayout>
  );
}
