import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, MessageSquare } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, EmptyState, ErrorBanner, Skeleton } from '../../../components/dash/ui';
import { UsageBar } from '../../../components/dash/charts';
import { useAuth } from '../../../lib/auth-context';
import { useSessions, useAnalytics, useVisitorFunnel, fetchActionInbox, fetchLeads, type ActionInbox } from '../../../hooks/useConversationIntelligence';
import { isAdmin } from '../../../lib/rbac';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { useBusinessKind, shouldShowBookingRow, peopleNoun, inboxTruncatedOlderPhrase } from '../../../lib/business-kind';
import { apiClient, fetchWithAuth } from '../../../lib/api-client';
import { countOrNull, loadedWindowCoversSince } from './dashboardMetrics';
import CommandCentre from '../../../components/dash/CommandCentre';
import type { CommandLiveChat, CommandRecentOutcome, CommandKnowledgeGap } from '../../../lib/command-centre-core';
import { visitorHasRecordedActivity, conversationScanCoverageNote, formatRecordedMoney } from '../../../lib/visitor-insights-core';
import { canViewVisitorFunnel } from '../../../lib/owner-powers-core';

/**
 * Owner Command centre (design: BurFlow_dashboards.pdf pp.1-3).
 * Needs-you first, then the design panels — every figure from the
 * existing hooks/APIs below (visitor funnel 7d, analytics, sessions,
 * conversations, leads, bookings, unanswered clusters, action
 * inbox). Unavailable data renders "—" / "not connected", never a
 * made-up zero or sample row. Per-kind signals only: a store never
 * sees booking wording/counts, a clinic/SaaS owner never sees
 * cart/bought. The full visitor report lives in Analytics.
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

interface ConversationRow {
  sessionId: string;
  startedAt: string;
  status: string;
  lastMessage?: string;
}

interface BookingRow {
  id: string;
  status: string;
  name: string | null;
  date: string | null;
  time: string | null;
  service: string | null;
  requestedAt: string;
}

const BOOKING_STATUS_LABEL: Record<string, string> = {
  requested: 'Requested', confirmed: 'Confirmed', declined: 'Declined',
  cancelled: 'Cancelled', completed: 'Completed', no_show: 'No-show',
};

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user, tenant } = useAuth();
  const { kind } = useBusinessKind();
  const admin = isAdmin(user);
  const { data: analyticsData, loading: analyticsLoading, error: analyticsError, reload: reloadAnalytics } = useAnalytics();
  const { data: sessionsData, loading: sessionsLoading, error: sessionsError, reload: reloadSessions } = useSessions(200, 0);
  const { dashboard, loading: onboardingLoading, error: onboardingError, refresh: refreshOnboarding } = useOnboarding();
  // Design window is the last 7 days (p.1 "Last 7 days"); the
  // comparison payload powers the Visitors delta honestly.
  const canViewVisitor = canViewVisitorFunnel(user?.role);
  const visitor = useVisitorFunnel(7, true, canViewVisitor);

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
  // Recorded-data rule: unknown kind shows booking signals only when
  // requests were actually recorded; a store never does.
  const bookingVisible = shouldShowBookingRow(kind, inbox?.counts.booking ?? 0);

  const [monitoring, setMonitoring] = useState<any>(null);
  const [subscription, setSubscription] = useState<any>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadExternal = useCallback(async () => {
    setExternalError(null);
    // A non-2xx response is a load failure, not data: treating its
    // error body as monitoring rendered fake zeros. Billing only
    // supplies display names here, so its failure falls back silently.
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

  // ── Live chats + active count (existing conversations API) ──
  const [liveChats, setLiveChats] = useState<CommandLiveChat[]>([]);
  const [liveChatsState, setLiveChatsState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [activeChats, setActiveChats] = useState<number | null>(null);
  const loadLiveChats = useCallback(async () => {
    try {
      const [recent, active, escalated] = await Promise.all([
        apiClient.get<{ conversations: ConversationRow[] }>('/conversations?page=1&limit=8'),
        apiClient.get<{ total: number }>('/conversations?page=1&limit=1&status=active'),
        // Needs-you chats first even when they are not among the
        // most recent eight (lost sales must not sink off the panel).
        apiClient.get<{ conversations: ConversationRow[] }>('/conversations?page=1&limit=4&status=escalated')
          .catch(() => ({ conversations: [] as ConversationRow[] })),
      ]);
      const merged = [...(escalated.conversations || []), ...(recent.conversations || [])]
        .filter((c, i, all) => all.findIndex((x) => x.sessionId === c.sessionId) === i);
      setLiveChats(merged.map((c) => ({
        id: c.sessionId,
        label: 'Visitor',
        snippet: c.lastMessage?.trim() ? c.lastMessage.trim() : null,
        status: c.status === 'escalated' ? 'needs-you' as const
          : c.status === 'ended' || c.status === 'completed' ? 'ended' as const
            : 'active' as const,
        at: c.startedAt,
        href: c.status === 'escalated' ? '/agent' : `/dashboard/conversations/${encodeURIComponent(c.sessionId)}`,
      })));
      setActiveChats(typeof active.total === 'number' ? active.total : null);
      setLiveChatsState('ready');
    } catch {
      setLiveChatsState('error');
      setActiveChats(null);
    }
  }, []);
  useEffect(() => { loadLiveChats(); }, [loadLiveChats]);

  // ── Recent orders/bookings + CRM lead total ──
  // Store: recorded sales on leads (the order feed is totals-only,
  // no order list API exists). Booking/SaaS: real booking/demo
  // requests. A store never fetches bookings.
  const [recentOutcomes, setRecentOutcomes] = useState<CommandRecentOutcome[]>([]);
  const [recentState, setRecentState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [leadsTotal, setLeadsTotal] = useState<number | null>(null);
  const [outcomeDates, setOutcomeDates] = useState<string[]>([]);
  const loadRecent = useCallback(async () => {
    try {
      const leadsRes = await fetchLeads(20, 0);
      setLeadsTotal(typeof leadsRes.total === 'number' ? leadsRes.total : null);
      let bookings: BookingRow[] = [];
      if (kind !== 'store') {
        try {
          const res = await apiClient.get<{ bookings: BookingRow[] }>('/leads/bookings');
          bookings = res.bookings || [];
        } catch {
          // Bookings failing must not hide recorded sales/leads for
          // an unknown kind; for booking/SaaS it is the panel data.
          if (kind === 'booking' || kind === 'saas') throw new Error('bookings failed');
        }
      }
      if (bookings.length > 0 && kind !== 'store') {
        setOutcomeDates(bookings.map((b) => b.requestedAt));
        setRecentOutcomes(bookings.slice(0, 4).map((b) => ({
          id: b.id,
          label: b.name?.trim() ? b.name.trim() : 'Visitor',
          detail: [b.service, b.date, b.time].filter(Boolean).join(' · ') || null,
          amountLabel: null,
          statusLabel: BOOKING_STATUS_LABEL[b.status] || b.status,
          href: '/dashboard/leads?view=orders',
        })));
      } else {
        setOutcomeDates([]);
        setRecentOutcomes((leadsRes.leads || [])
          .filter((l) => l.scoring?.value?.basis === 'recorded_revenue')
          .slice(0, 4)
          .map((l) => ({
            id: l.leadId || l.sessionId,
            label: l.name?.trim() || l.email?.trim() || 'Customer',
            detail: `Recorded sale · ${new Date(l.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`,
            amountLabel: l.scoring?.value
              ? formatRecordedMoney(l.scoring.value.amount, l.scoring.value.currency)
              : null,
            statusLabel: 'Recorded',
            href: '/dashboard/leads?view=orders',
          })));
      }
      setRecentState('ready');
    } catch {
      setRecentState('error');
    }
  }, [kind]);
  useEffect(() => { loadRecent(); }, [loadRecent]);

  // ── Knowledge gaps (unanswered clusters; admin surface) ──
  const [gapRows, setGapRows] = useState<CommandKnowledgeGap[]>([]);
  const [gapsState, setGapsState] = useState<'loading' | 'error' | 'ready' | 'no-access'>('loading');
  const loadGaps = useCallback(async () => {
    if (!admin) { setGapsState('no-access'); return; }
    try {
      const res = await fetchWithAuth('/api/admin/unanswered/clusters');
      if (!res.ok) throw new Error(`clusters failed (${res.status})`);
      const data = await res.json();
      const clusters = Array.isArray(data) ? data : (data.clusters || []);
      setGapRows(clusters.map((c: any) => ({
        question: String(c.questionPattern || c.topic || 'Unanswered question'),
        askedTimes: typeof c.occurrenceCount === 'number' ? c.occurrenceCount : null,
      })));
      setGapsState('ready');
    } catch {
      setGapsState('error');
    }
  }, [admin]);
  useEffect(() => { loadGaps(); }, [loadGaps]);

  const isBusy = loading || analyticsLoading || sessionsLoading || onboardingLoading;

  const sessions = useMemo(() => sessionsData?.sessions || [], [sessionsData]);
  const totalSessions = sessionsData?.total || 0;
  const sessionsKnown = !sessionsError || sessions.length > 0;

  // null = monitoring unavailable, distinct from a real 0 documents.
  const indexedDocs = countOrNull(monitoring?.indexedDocuments);
  const totalDocs = countOrNull(monitoring?.totalDocuments);

  // Grounded rate: API ships null when not measured; out-of-range
  // legacy values refuse too (never capped into a fabricated %).
  const groundedRate = totalSessions > 0
    && typeof dashboard?.groundedAnswerRate === 'number'
    && Number.isFinite(dashboard.groundedAnswerRate)
    && dashboard.groundedAnswerRate >= 0
    && dashboard.groundedAnswerRate <= 100
    ? Math.round(dashboard.groundedAnswerRate)
    : null;

  const workspaceName = subscription?.companyName || subscription?.workspaceName || tenant?.name || 'your business';

  // ── Chats this week, from session dates (floor-honest) ──
  const last7Days = useMemo(() => getLast7Days(), []);
  const dailyCounts = useMemo(
    () => last7Days.map((day) => sessions.filter((s) => new Date(s.createdAt).toDateString() === day).length),
    [sessions, last7Days],
  );
  const chatsThisWeek = dailyCounts.reduce((sum, n) => sum + n, 0);
  const oldestLoadedMs = useMemo(
    () => (sessions.length === 0
      ? null
      : Math.min(...sessions.map((s) => new Date(s.createdAt).getTime()))),
    [sessions],
  );
  const thisWeekComplete = loadedWindowCoversSince(
    totalSessions, sessions.length, oldestLoadedMs, startOfDayOffset(6),
  );

  // ── Setup progress, shown only while setup is unfinished ──
  const setupStepsDone = ((totalDocs ?? 0) > 0 ? 1 : 0) + (dashboard?.widgetInstalled ? 1 : 0) + (totalSessions > 0 ? 1 : 0);
  const setupComplete = totalDocs !== null && totalDocs > 0 && !!dashboard?.widgetInstalled;
  const nextSetupStep = !(totalDocs !== null && totalDocs > 0)
    ? { label: 'Add your business info', href: '/dashboard/knowledge' }
    : !dashboard?.widgetInstalled
      ? { label: 'Put chat on your website', href: '/dashboard/widget' }
      : { label: 'Open setup guide', href: '/dashboard/onboarding' };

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

  // Recorded visitor/bought activity is data too: a store with
  // reported orders but no chats/docs must see the panels, not a
  // fresh-start screen. Only call it "empty" when the loads that
  // would prove otherwise actually succeeded.
  const hasData = totalSessions > 0 || (totalDocs !== null && totalDocs > 0)
    || visitorHasRecordedActivity(visitor.data)
    || (leadsTotal ?? 0) > 0;
  const showEmpty = !isBusy && !hasData && !sessionsError && !analyticsError
    && totalDocs !== null && !visitor.loading && !visitor.error;

  const knowledgeReadyLabel = totalDocs === null
    ? null
    : totalDocs === 0
      ? 'No business info added yet — add some so answers stay accurate.'
      : `Business info: ${indexedDocs ?? '—'} of ${totalDocs} document${totalDocs === 1 ? '' : 's'} ready for answers.`;

  return (
    <DashboardLayout>
      <PageHead
        variant="plain"
        title="Command centre"
        sub={`\u2068${workspaceName}\u2069, last 7 days`}
        actions={
          <DashButton variant="ghost" onClick={() => navigate('/dashboard/analytics')} ariaLabel="Last 7 days — change the window in Analytics">
            Last 7 days
          </DashButton>
        }
      />

      {(analyticsError || sessionsError || onboardingError || externalError || visitor.error) && !isBusy && (
        <ErrorBanner
          className="mb-6"
          message="Some dashboard data could not be loaded, so figures below may be incomplete. Unavailable values show as — rather than zero."
          onRetry={() => { reloadAnalytics(); reloadSessions(); refreshOnboarding(); loadExternal(); loadInbox(); visitor.reload(); loadLiveChats(); loadRecent(); loadGaps(); }}
        />
      )}

      {isBusy ? (
        <div className="space-y-4" aria-label="Loading your dashboard">
          <Skeleton className="h-28 rounded-3xl border border-hairline" />
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-32 rounded-3xl border border-hairline" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-3xl border border-hairline" />
        </div>
      ) : showEmpty ? (
        <div className="space-y-4">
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
        <div className="owner-home space-y-4">
          <CommandCentre
            kind={kind}
            visitor={visitor.data}
            visitorState={!canViewVisitor ? 'no-access' : visitor.loading && !visitor.data ? 'loading' : visitor.error && !visitor.data ? 'error' : 'ready'}
            analytics={analyticsData}
            sessions={sessions}
            sessionsState={sessionsLoading && sessions.length === 0 ? 'loading' : sessionsError && sessions.length === 0 ? 'error' : 'ready'}
            groundedRate={groundedRate}
            unanswered={inbox ? inbox.counts.unanswered : null}
            handoffWaiting={inbox ? inbox.counts.handoff : null}
            widgetInstalled={onboardingLoading ? null : !!dashboard?.widgetInstalled}
            activeChats={activeChats}
            liveChats={liveChats}
            liveChatsState={liveChatsState}
            recentOutcomes={recentOutcomes}
            recentState={recentState}
            knowledgeGapRows={gapRows}
            knowledgeGapsState={gapsState}
            inboxAlerts={inbox ? inbox.items : []}
            inboxState={inboxError && !inbox ? 'error' : inbox ? 'ready' : 'loading'}
            inboxTruncatedNote={inbox?.truncated === true
              ? `Counts cover your newest leads only — ${inboxTruncatedOlderPhrase(kind, bookingVisible)} past the scan limit may not be included, so booking/follow-up counts are at least the numbers shown.`
              : null}
            outcomeDates={outcomeDates}
            leadsTotal={leadsTotal}
            chatsThisWeek={sessionsKnown ? chatsThisWeek : null}
            chatsThisWeekIsFloor={!thisWeekComplete}
            dailyChats={dailyCounts}
            knowledgeReadyLabel={knowledgeReadyLabel}
            canTeach={admin}
          />
          {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page') && (
            <p role="status" className="text-xs text-muted-foreground">
              {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page')}
            </p>
          )}
          {setupPanel}
        </div>
      )}
    </DashboardLayout>
  );
}
