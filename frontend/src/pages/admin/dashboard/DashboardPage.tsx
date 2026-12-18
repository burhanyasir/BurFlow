import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  Clock,
  HelpCircle,
  MessageSquare,
  Rocket,
  Target,
  TrendingUp,
  UserRound,
  Users,
} from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, PanelHead, StatCard, EmptyState, ErrorBanner, Chip, Skeleton } from '../../../components/dash/ui';
import { useAuth } from '../../../lib/auth-context';
import { useSessions, useAnalytics, fetchActionInbox, type ActionInbox, type ActionKind } from '../../../hooks/useConversationIntelligence';
import { isAdmin } from '../../../lib/rbac';
import { funnelLabel } from '../../../types/conversation-intelligence';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { fetchWithAuth } from '../../../lib/api-client';
import { cn } from '../../../utils/cn';
import { rateOrNull, coverageOrNull, countOrNull } from './dashboardMetrics';

interface KnowledgeSource {
  name: string;
  citationCount?: number;
  status: 'indexed' | 'failed' | 'processing';
}

interface TopicStat {
  topic: string;
  count: number;
  percentage: number;
}

interface Recommendation {
  id: string;
  message: string;
  href: string;
  severity: 'info' | 'warning' | 'error';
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

function countByDay(sessions: { createdAt: string }[], days: string[]): number[] {
  return days.map(day => sessions.filter(s => new Date(s.createdAt).toDateString() === day).length);
}

function avgConfidenceByDay(sessions: any[], days: string[]): Array<number | null> {
  return days.map(day => {
    const measured = sessions.filter(s => new Date(s.createdAt).toDateString() === day && typeof s.confidence === 'number');
    if (measured.length === 0) return null; // not measured that day — never 0%
    return Math.round(measured.reduce((sum: number, s: any) => sum + s.confidence, 0) / measured.length);
  });
}

function BarChart({ data, label, max, height = 120 }: { data: number[]; label: string; max: number; height?: number }) {
  if (max === 0) max = 1;
  return (
    <div className="flex items-end justify-between gap-1.5" style={{ height }} aria-label={label}>
      {data.map((val, i) => (
        <div
          key={i}
          className="flex-1 rounded-md bg-gradient-to-t from-primary/25 to-primary/60 transition-all duration-300"
          style={{ height: `${(val / max) * 100}%`, minHeight: val > 0 ? '4px' : '0' }}
          aria-label={`Day ${i + 1}: ${val}`}
        />
      ))}
    </div>
  );
}

function ProgressIndicators({ data, days }: { data: Array<number | null>; days: string[] }) {
  return (
    <div className="space-y-2.5" aria-label="How sure answers were, per day">
      {data.map((val, i) => (
        <div key={i} className="flex items-center gap-2.5">
          <span className="w-8 shrink-0 text-[11px] text-muted-foreground">{days[i].slice(0, 3)}</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-300',
                val === null ? 'bg-surface-2' : val >= 70 ? 'bg-success' : val >= 40 ? 'bg-warning-500' : 'bg-error-500',
              )}
              style={{ width: `${val ?? 0}%` }}
              aria-label={val === null ? `${days[i].slice(0, 3)}: not measured` : `${days[i].slice(0, 3)}: ${val}%`}
            />
          </div>
          <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">{val === null ? '—' : `${val}%`}</span>
        </div>
      ))}
    </div>
  );
}

function RecommendationRow({ recommendation, onClick }: { recommendation: Recommendation; onClick: () => void }) {
  const colors = {
    info: 'bg-ember-soft text-foreground',
    warning: 'bg-warning-300/25 text-foreground',
    error: 'bg-error-300/25 text-foreground',
  };
  return (
    <div
      className={cn(
        'flex cursor-pointer items-center gap-3 rounded-xl border border-hairline p-3 transition-all duration-200 hover:-translate-y-px hover:shadow-soft',
        colors[recommendation.severity],
      )}
      onClick={onClick}
      role="button"
      tabIndex={0}
      aria-label={`Recommendation: ${recommendation.message}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onClick(); }}
    >
      <p className="text-sm">{recommendation.message}</p>
      <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
    </div>
  );
}

function SetupStep({ done, label, to, onNavigate, index }: { done: boolean; label: string; to: string; onNavigate: (to: string) => void; index: number }) {
  return (
    <button
      onClick={() => onNavigate(to)}
      className="flex w-full items-center gap-3 rounded-xl border border-hairline bg-surface-2/60 px-4 py-3 text-left transition hover:-translate-y-px hover:shadow-soft"
    >
      {done ? (
        <CheckCircle2 className="size-5 shrink-0 text-success" />
      ) : (
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-ember-soft text-[11px] font-bold text-foreground">
          {index + 1}
        </span>
      )}
      <span className={cn('text-sm font-medium', done ? 'text-muted-foreground line-through' : 'text-foreground')}>
        {label}
      </span>
      {!done && <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />}
    </button>
  );
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user, tenant } = useAuth();
  const { data: analyticsData, loading: analyticsLoading, error: analyticsError, reload: reloadAnalytics } = useAnalytics();
  const { data: sessionsData, loading: sessionsLoading, error: sessionsError, reload: reloadSessions } = useSessions(200, 0);
  const { progress, dashboard, loading: onboardingLoading, error: onboardingError, refresh: refreshOnboarding } = useOnboarding();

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

  const [monitoring, setMonitoring] = useState<any>(null);
  const [subscription, setSubscription] = useState<any>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadExternal = useCallback(async () => {
    setExternalError(null);
    // A non-2xx response is a load failure, not data: treating its error
    // body as monitoring/subscription rendered fake zeros and a fake
    // "Free" plan.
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
    if (monRes.status === 'rejected' || subRes.status === 'rejected') {
      setExternalError('Some dashboard data could not be loaded.');
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadExternal(); }, [loadExternal]);

  const isBusy = loading || analyticsLoading || sessionsLoading || onboardingLoading;

  const sessions = sessionsData?.sessions || [];
  const totalSessions = sessionsData?.total || 0;

  // Session summaries carry no confidence field today, so this is null
  // (not measured — render —) rather than a fabricated 0%.
  const avgConfidence = useMemo<number | null>(() => {
    const measured = sessions.filter((s: any) => typeof s.confidence === 'number');
    if (measured.length === 0) return null;
    return Math.round(measured.reduce((sum: number, s: any) => sum + s.confidence, 0) / measured.length);
  }, [sessions]);

  // qualificationCompletionRate is already a 0-100 percentage (matches the
  // AnalyticsResponse contract); multiplying by 100 inflated it 100x.
  // Null (render —) when analytics is absent or the rate was computed
  // over zero sessions; a measured 0% stays 0%.
  const resolutionRate = rateOrNull(analyticsData?.qualificationCompletionRate, analyticsData?.totalSessions);

  // null = monitoring unavailable, distinct from a real 0 documents.
  const indexedDocs = countOrNull(monitoring?.indexedDocuments);
  const totalDocs = countOrNull(monitoring?.totalDocuments);
  const knowledgeCoverage = coverageOrNull(indexedDocs, totalDocs);

  const usageThisMonth = subscription?.conversationsUsed ?? null;
  const usageLimit = subscription?.conversationsLimit ?? null;
  const workspaceName = subscription?.companyName || subscription?.workspaceName || tenant?.name || 'Workspace';
  const planName = subscription ? (subscription.planName || 'Free') : null;
  const planTrial = subscription?.onTrial || false;

  const last7Days = useMemo(() => getLast7Days(), []);
  const dailyCounts = useMemo(() => countByDay(sessions, last7Days), [sessions, last7Days]);
  const dailyConfidence = useMemo(() => avgConfidenceByDay(sessions, last7Days), [sessions, last7Days]);
  const maxDailyCount = Math.max(...dailyCounts, 1);

  const knowledgeSources: KnowledgeSource[] = useMemo(() => {
    if (monitoring?.documents?.length > 0) {
      return monitoring.documents.slice(0, 5).map((d: any) => ({
        name: d.name || d.filename || 'Untitled',
        citationCount: typeof d.citationCount === 'number' ? d.citationCount : undefined,
        status: (d.status === 'failed' ? 'failed' : d.status === 'processing' ? 'processing' : 'indexed') as KnowledgeSource['status'],
      }));
    }
    const sources: KnowledgeSource[] = [];
    if (indexedDocs !== null && indexedDocs > 0) {
      sources.push({ name: `${indexedDocs} document${indexedDocs === 1 ? '' : 's'} ready`, status: 'indexed' });
    }
    if (monitoring?.failedDocuments > 0) {
      sources.push({ name: `${monitoring.failedDocuments} document${monitoring.failedDocuments === 1 ? '' : 's'} could not be read`, status: 'failed' });
    }
    return sources;
  }, [monitoring, indexedDocs, sessions]);

  const topTopics: TopicStat[] = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      const stage = s.funnelStage || 'Unknown';
      map.set(stage, (map.get(stage) || 0) + 1);
    }
    const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const total = sessions.length || 1;
    return sorted.map(([topic, count]) => ({ topic, count, percentage: Math.round((count / total) * 100) }));
  }, [sessions]);

  // What needs the owner comes first, then setup/quality suggestions.
  // The panel always says something honest — it never renders blank.
  const recommendations: Recommendation[] = useMemo(() => {
    const items: Recommendation[] = [];
    if (inbox) {
      const c = inbox.counts;
      if (c.booking > 0) items.push({
        id: 'attention-booking',
        message: `${c.booking} booking request${c.booking === 1 ? '' : 's'} waiting — review and confirm`,
        href: '/dashboard/leads', severity: 'error',
      });
      if (c.handoff > 0) items.push({
        id: 'attention-handoff',
        message: `${c.handoff} customer${c.handoff === 1 ? ' is' : 's are'} waiting to talk to a person`,
        href: '/agent', severity: 'error',
      });
      if (c.unanswered > 0 && isAdmin(user)) items.push({
        id: 'attention-unanswered',
        message: `${c.unanswered} question${c.unanswered === 1 ? '' : 's'} your agent couldn't answer — add the answer so it knows next time`,
        href: '/dashboard/unanswered', severity: 'warning',
      });
      if (c.followup > 0 && isAdmin(user)) items.push({
        id: 'attention-followup',
        message: `${c.followup} follow-up${c.followup === 1 ? '' : 's'} due with interested customers`,
        href: '/dashboard/followups', severity: 'warning',
      });
    }
    if (totalDocs !== null && totalDocs < 3) {
      items.push({
        id: 'upload-docs',
        message: `Add ${3 - totalDocs} more document${3 - totalDocs > 1 ? 's' : ''} about your business so answers stay accurate`,
        href: '/dashboard/knowledge',
        severity: 'info',
      });
    }
    if (knowledgeCoverage !== null && knowledgeCoverage < 50) {
      items.push({
        id: 'coverage-low',
        message: 'Less than half your business info is ready to use — check for documents that could not be read',
        href: '/dashboard/knowledge',
        severity: 'warning',
      });
    }
    if (avgConfidence !== null && avgConfidence > 0 && avgConfidence < 60) {
      items.push({
        id: 'low-confidence',
        message: 'Recent answers look unsure — adding more business info usually fixes this',
        href: '/dashboard/knowledge',
        severity: 'warning',
      });
    }
    if (dashboard?.firstUnansweredQuestion && !items.some((i) => i.id === 'attention-unanswered')) {
      items.push({
        id: 'unanswered',
        message: `Customers are asking about "${dashboard.firstUnansweredQuestion}" — add that answer to your business info`,
        href: '/dashboard/unanswered',
        severity: 'error',
      });
    }
    if (items.length === 0) {
      const loadFailed = inboxError || analyticsError || sessionsError || onboardingError || externalError;
      items.push(loadFailed
        ? {
            id: 'incomplete',
            message: 'Some data could not be loaded, so this list may be incomplete — try refreshing',
            href: '/dashboard',
            severity: 'warning',
          }
        : {
            id: 'all-clear',
            message: 'Nothing needs fixing right now. New leads, bookings and questions will show up here.',
            href: '/dashboard/leads',
            severity: 'info',
          });
    }
    return items;
  }, [inbox, inboxError, user, totalDocs, knowledgeCoverage, avgConfidence, dashboard, analyticsError, sessionsError, onboardingError, externalError]);

  const hasData = totalSessions > 0 || (totalDocs !== null && totalDocs > 0);

  const businessProfile = progress?.businessProfile as Record<string, any> | undefined;
  const businessProfileSummary = useMemo(() => {
    const companyName = (businessProfile?.businessName as string) || workspaceName;
    const infoLabel = totalDocs === null
      ? 'business info counts are unavailable right now'
      : totalDocs > 0
        ? `${indexedDocs ?? '—'} of ${totalDocs} document${totalDocs === 1 ? '' : 's'} of business info ready`
        : 'no business info added yet';
    const websiteLabel = dashboard?.widgetInstalled ? 'chat is live on your website' : 'chat is not on your website yet';
    const conversationLabel = totalSessions > 0
      ? `${totalSessions} customer chat${totalSessions === 1 ? '' : 's'} so far`
      : 'waiting for the first customer chat';
    return `${companyName}: ${infoLabel}, ${websiteLabel}, and ${conversationLabel}.`;
  }, [dashboard?.widgetInstalled, businessProfile?.businessName, totalDocs, indexedDocs, totalSessions, workspaceName]);

  const recommendedNextAction = useMemo(() => {
    if (!dashboard?.widgetInstalled) return {
      text: 'Put chat on your website so visitors can talk to your agent and leave their details.',
      button: 'Put chat on your website',
      href: '/dashboard/widget',
    };
    if (totalSessions === 0) return {
      text: 'Chat is live on your website. Share your website link so customers start using it — their chats, leads and bookings will appear here.',
      button: 'Check chat on your website',
      href: '/dashboard/widget',
    };
    return {
      text: 'Look over the newest customer chats and add answers for the questions people ask most.',
      button: 'See customer chats',
      href: '/dashboard/conversations',
    };
  }, [dashboard?.widgetInstalled, totalSessions]);

  const isOnboardingComplete = progress?.onboardingStatus === 'completed';
  const setupStepsDone = ((totalDocs ?? 0) > 0 ? 1 : 0) + (dashboard?.widgetInstalled ? 1 : 0) + (totalSessions > 0 ? 1 : 0);
  // Hide once the owner has done their part (business info added + chat on
  // the website). The first customer chat is not in their control, so it
  // must not keep "Finish setup" on screen forever. Unknown doc counts
  // (null) never hide the panel.
  const setupComplete = totalDocs !== null && totalDocs > 0 && !!dashboard?.widgetInstalled;

  // Needs-your-attention tiles: exact per-kind counts from the same
  // action inbox as the shell bell. Admin-only pages are only linked for
  // users who can open them (same rule as the nav).
  const allAttentionTiles: Array<{ kind: ActionKind; label: string; href: string; icon: React.ReactNode; adminOnly?: boolean }> = [
    { kind: 'handoff', label: 'Waiting for you', href: '/agent', icon: <UserRound className="size-4" /> },
    { kind: 'booking', label: 'Booking requests', href: '/dashboard/leads', icon: <CalendarCheck className="size-4" /> },
    { kind: 'unanswered', label: "Questions it couldn't answer", href: '/dashboard/unanswered', icon: <HelpCircle className="size-4" />, adminOnly: true },
    { kind: 'followup', label: 'Follow-ups due', href: '/dashboard/followups', icon: <Clock className="size-4" />, adminOnly: true },
  ];
  const attentionTiles = allAttentionTiles.filter((t) => !t.adminOnly || isAdmin(user));
  const attentionTotal = inbox ? attentionTiles.reduce((sum, t) => sum + inbox.counts[t.kind], 0) : null;

  const groundedRate = dashboard?.groundedAnswerRate != null
    ? Math.min(100, Math.round(dashboard.groundedAnswerRate))
    : null;
  const usageUnlimited = usageLimit !== null && usageLimit >= 999999;
  const confidenceMeasured = dailyConfidence.some((v) => v !== null);

  const welcomeName = subscription?.contactName || user?.name?.split(' ')[0];

  const finishSetupPanel = setupComplete ? null : (
    <Panel>
      <PanelHead
        title="Finish setup"
        sub="Two things only you can do — then your agent can start bringing in customers."
        actions={
          <Chip tone="primary">
            <Rocket className="size-3.5" /> {isOnboardingComplete ? 'Guide complete' : `${setupStepsDone} of 3 done`}
          </Chip>
        }
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <SetupStep done={(totalDocs ?? 0) > 0} label="Add your business info" to="/dashboard/knowledge" onNavigate={navigate} index={0} />
        <SetupStep done={!!dashboard?.widgetInstalled} label="Put chat on your website" to="/dashboard/widget" onNavigate={navigate} index={1} />
        <SetupStep done={totalSessions > 0} label="Share your website link" to="/dashboard/widget" onNavigate={navigate} index={2} />
      </div>
      <p className="mt-4 text-sm leading-6 text-muted-foreground">{businessProfileSummary}</p>
    </Panel>
  );

  return (
    <DashboardLayout>
      <PageHead
        title={welcomeName ? `Welcome back, ${welcomeName}` : 'Welcome back'}
        sub={`${workspaceName} — what your customers need, and how your agent is doing`}
        actions={
          <>
            <Chip tone="primary">
              {planName ? `${planTrial ? 'Trial' : planName} plan` : 'Plan unavailable'}
            </Chip>
            <DashButton onClick={() => navigate('/dashboard/leads')}>
              <Users className="size-4" /> Leads &amp; bookings
            </DashButton>
          </>
        }
      />

      {/* ── Needs your attention: first thing on the page ── */}
      <Panel className="mb-6">
        <PanelHead
          title="Needs your attention"
          sub={
            inboxError && !inbox
              ? 'Could not check what needs you right now.'
              : !inbox
                ? 'Checking what needs you…'
                : attentionTotal === 0
                  ? 'All caught up — nothing needs you right now.'
                  : `${attentionTotal} item${attentionTotal === 1 ? '' : 's'} waiting for you.`
          }
          actions={inboxError ? (
            <DashButton variant="ghost" onClick={loadInbox}>Retry</DashButton>
          ) : undefined}
          className="mb-0"
        />
        {inbox ? (
          <div className="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            {attentionTiles.map((tile) => {
              const count = inbox.counts[tile.kind];
              return (
                <button
                  key={tile.kind}
                  type="button"
                  onClick={() => navigate(tile.href)}
                  aria-label={`${tile.label}: ${count}`}
                  className="rounded-2xl border border-hairline bg-surface-2/60 p-4 text-left transition hover:-translate-y-px hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <span className={count > 0 ? 'text-primary' : ''}>{tile.icon}</span>
                    {tile.label}
                  </span>
                  <span className="mt-2 block font-display text-3xl font-bold tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>
        ) : inboxError ? (
          <p className="mt-3 text-sm text-muted-foreground">
            We could not load your waiting customers, bookings and questions. Nothing is shown as zero — please retry.
          </p>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Loading what needs your attention">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 rounded-2xl border border-hairline" />
            ))}
          </div>
        )}
      </Panel>

      {(analyticsError || sessionsError || onboardingError || externalError) && !isBusy && (
        <ErrorBanner
          className="mb-6"
          message="Some dashboard data could not be loaded, so figures below may be incomplete or unavailable. Unavailable values show as — rather than zero."
          onRetry={() => { reloadAnalytics(); reloadSessions(); refreshOnboarding(); loadExternal(); }}
        />
      )}

      {isBusy ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          {[0, 1, 2, 3].map(i => (
            <Skeleton key={i} className="h-36 rounded-2xl border border-hairline" />
          ))}
        </div>
      ) : !hasData ? (
        <div className="space-y-6">
          {finishSetupPanel}
          <EmptyState
            icon={<MessageSquare className="size-6" />}
            title="Your results will appear here"
            body="Once chat is on your website and customers start using it, you will see their chats, leads and bookings here. Start with the next setup step below."
            actions={
              <>
                <DashButton onClick={() => navigate(recommendedNextAction.href)}>
                  {recommendedNextAction.button}
                </DashButton>
                <DashButton variant="ghost" onClick={() => navigate('/dashboard/onboarding')}>
                  Open setup guide
                </DashButton>
              </>
            }
          />
        </div>
      ) : (
        <div className="space-y-6">
          {finishSetupPanel}

          {/* ── Plain results ── */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <StatCard
              icon={<MessageSquare className="size-4" />}
              onClick={() => navigate('/dashboard/conversations')}
              label="Customer chats"
              value={totalSessions.toLocaleString()}
              hint="All time"
              help="Chats your agent has handled for visitors."
            />
            <StatCard
              icon={<Target className="size-4" />}
              onClick={() => navigate('/dashboard/leads')}
              label="Chats that became leads"
              value={resolutionRate === null ? '—' : `${resolutionRate}%`}
              hint={resolutionRate === null ? 'Not loaded yet' : 'Of all customer chats'}
              help="Share of chats where a lead was captured or the conversation went past a quick hello."
            />
            {groundedRate !== null && (
              <StatCard
                icon={<BookOpen className="size-4" />}
                onClick={() => navigate('/dashboard/knowledge')}
                label="Answers from your info"
                value={`${groundedRate}%`}
                hint="Of measured answers"
                help="Answers your agent based on the business info you gave it, instead of guessing."
              />
            )}
            <StatCard
              icon={<BookOpen className="size-4" />}
              onClick={() => navigate('/dashboard/knowledge')}
              label="Business info added"
              value={knowledgeCoverage === null ? '—' : `${knowledgeCoverage}%`}
              hint={totalDocs === null ? 'Document counts unavailable' : `${indexedDocs ?? '—'} of ${totalDocs} documents ready to use`}
              help="How much of the info you added your agent can already use in answers."
            />
            {avgConfidence !== null && (
              <StatCard
                icon={<TrendingUp className="size-4" />}
                onClick={() => navigate('/dashboard/analytics')}
                label="How sure answers were"
                value={`${avgConfidence}%`}
                hint="Average across measured chats"
                help="Higher means answers matched your business info more closely."
              />
            )}
            <StatCard
              icon={<Users className="size-4" />}
              onClick={() => navigate('/dashboard/billing')}
              label="Conversations used this month"
              value={
                usageThisMonth === null || usageLimit === null
                  ? '—'
                  : usageUnlimited
                    ? `${usageThisMonth}`
                    : `${usageThisMonth} of ${usageLimit}`
              }
              hint={
                usageThisMonth === null || usageLimit === null
                  ? 'Usage unavailable right now'
                  : usageUnlimited
                    ? 'Your plan has no monthly limit'
                    : `Your plan includes ${usageLimit} a month`
              }
              help="Customer conversations counted against your plan this month."
            />
          </div>

          {/* ── Recommended next move ── */}
          <Panel>
            <p className="text-xs uppercase tracking-wider text-muted-foreground">Recommended next move</p>
            <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="max-w-xl text-sm leading-7 text-foreground/85">{recommendedNextAction.text}</p>
              <DashButton onClick={() => navigate(recommendedNextAction.href)}>
                {recommendedNextAction.button}
                <ArrowRight className="size-4" />
              </DashButton>
            </div>
          </Panel>

          {/* ── Recommendations (attention items first, never blank) ── */}
          <Panel>
            <PanelHead
              title="What to do next"
              actions={<Chip tone="primary"><span className="tabular-nums">{recommendations.length}</span></Chip>}
            />
            <div className="grid gap-2.5">
              {recommendations.map(r => (
                <RecommendationRow key={r.id} recommendation={r} onClick={() => navigate(r.href)} />
              ))}
            </div>
          </Panel>

          {/* ── Charts + detail panels ── */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHead
                title="Customer chats — last 7 days"
                sub={totalSessions > sessions.length ? `Based on the latest ${sessions.length} of ${totalSessions} chats.` : undefined}
                className="mb-0"
              />
              <div className="mt-6">
                <BarChart data={dailyCounts} label="Customer chats per day" max={maxDailyCount} height={160} />
                <div className="mt-2 flex justify-between">
                  {last7Days.map((day, i) => (
                    <span key={i} className="text-[10px] text-muted-foreground">{day.slice(0, 3)}</span>
                  ))}
                </div>
              </div>
            </Panel>
            {confidenceMeasured && (
              <Panel>
                <PanelHead title="How sure answers were — last 7 days" className="mb-0" />
                <div className="mt-6">
                  <ProgressIndicators data={dailyConfidence} days={last7Days} />
                </div>
              </Panel>
            )}
            <Panel>
              <PanelHead
                title="Business info your agent uses most"
                actions={<Chip tone="primary"><span className="tabular-nums">{knowledgeSources.length} sources</span></Chip>}
                className="mb-0"
              />
              {knowledgeSources.length === 0 ? (
                <p className="mt-6 text-sm text-muted-foreground">{totalDocs === null ? 'Business info unavailable right now' : 'No business info ready yet'}</p>
              ) : (
                <div className="mt-4 space-y-2">
                  {knowledgeSources.map((source, i) => (
                    <div
                      key={i}
                      className="flex cursor-pointer items-center justify-between rounded-xl bg-surface-2/60 p-3 transition hover:-translate-y-px hover:shadow-soft"
                      onClick={() => navigate('/dashboard/knowledge')}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => { if (e.key === 'Enter') navigate('/dashboard/knowledge'); }}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={cn(
                          'size-2 shrink-0 rounded-full',
                          source.status === 'indexed' ? 'bg-success' : source.status === 'failed' ? 'bg-error-500' : 'bg-warning-500',
                        )} />
                        <span className="truncate text-sm">{source.name}</span>
                      </div>
                      <span className="ml-3 shrink-0 text-xs tabular-nums text-muted-foreground">
                        {source.citationCount === undefined
                          ? source.status === 'indexed' ? 'Ready' : source.status === 'failed' ? 'Could not be read' : 'Preparing'
                          : `used in ${source.citationCount} answer${source.citationCount !== 1 ? 's' : ''}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {totalDocs !== null && totalDocs > 0 && (
                <div className="mt-4 flex items-center justify-between border-t border-hairline pt-4 text-xs text-muted-foreground">
                  <span>{indexedDocs ?? '—'} of {totalDocs} documents ready</span>
                  <span>{knowledgeCoverage === null ? 'Share ready unavailable' : `${knowledgeCoverage}% ready to use`}</span>
                </div>
              )}
            </Panel>
            <Panel>
              <PanelHead
                title="Where customer chats got to"
                actions={<Chip tone="primary"><span className="tabular-nums">latest {sessions.length} chats</span></Chip>}
                className="mb-0"
              />
              {topTopics.length === 0 ? (
                <p className="mt-6 text-sm text-muted-foreground">No customer chats yet</p>
              ) : (
                <div className="mt-4 space-y-2">
                  {topTopics.map((topic, i) => (
                    <div
                      key={i}
                      className="flex cursor-pointer items-center justify-between rounded-xl bg-surface-2/60 p-3 transition hover:-translate-y-px hover:shadow-soft"
                      onClick={() => navigate('/dashboard/conversations')}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => { if (e.key === 'Enter') navigate('/dashboard/conversations'); }}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-ember-soft text-xs font-semibold text-foreground">
                          {i + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm">{funnelLabel(topic.topic)}</p>
                          <p className="text-[11px] text-muted-foreground">{topic.count} chat{topic.count !== 1 ? 's' : ''}</p>
                        </div>
                      </div>
                      <div className="ml-3 flex shrink-0 items-center gap-2">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-2">
                          <div className="h-full rounded-full bg-primary" style={{ width: `${topic.percentage}%` }} />
                        </div>
                        <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">{topic.percentage}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
