import { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DashboardLayout,
  DashboardContent,
  DashboardSection,
  DashboardConversationChartSection,
  DashboardAiHealthSection,
  DashboardKnowledgeHealthSection,
  DashboardActivityTimelineSection,
  DashboardRecommendationsSection,
  DashboardUsageBillingSection,
} from '../../../components/dashboard';
import { useSessions, useAnalytics, useVisitorFunnel } from '../../../hooks/useConversationIntelligence';
import { useOnboarding } from '../../../hooks/useOnboarding';
import type { MetricCardData } from '../../../components/dashboard';
import { PageHead, DashButton, EmptyState, ErrorBanner, Chip, Panel, PanelHead, StatCard, Skeleton } from '../../../components/dash/ui';
import { useAuth } from '../../../lib/auth-context';
import { useBusinessKind } from '../../../lib/business-kind';
import { fetchWithAuth } from '../../../lib/api-client';
import VisitorInsights from '../../../components/dash/VisitorInsights';
import { visitorHasRecordedActivity, conversationScanCoverageNote, type VisitorWindowDays } from '../../../lib/visitor-insights-core';
import { canViewVisitorFunnel } from '../../../lib/owner-powers-core';
import { scoreToMetricVariant } from '../../../types/conversation-intelligence';
import { rateOrNull, coverageOrNull, healthScoreOrNull, countOrNull, stuckDocumentsOrNull, knowledgeSourceStatusOrNull, planNameOrNull, billingPeriodOrNull, billingNoticeOrNull } from './dashboardMetrics';
import { MessageSquare, Target, BookOpen, RefreshCw, Activity, Zap, Shield } from 'lucide-react';

function getLast7Days(): Date[] {
  const days: Date[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  return days;
}

export default function ExecutiveDashboard() {
  const navigate = useNavigate();
  const { user, tenant } = useAuth();
  const { kind } = useBusinessKind();
  const { data: sessionsData, loading: sessionsLoading, error: sessionsError, reload: reloadSessions } = useSessions(200, 0);
  const { data: analyticsData, loading: analyticsLoading, error: analyticsError, reload: reloadAnalytics } = useAnalytics();
  const { loading: onboardingLoading } = useOnboarding();
  // Visitor/bought activity for the empty-state gate below. The
  // VisitorInsights panel fetches the same summary; the short
  // server cache absorbs the double fetch (same as Home/Results).
  const canViewVisitor = canViewVisitorFunnel(user?.role);
  const [visitorDays, setVisitorDays] = useState<VisitorWindowDays>(30);
  const visitor = useVisitorFunnel(visitorDays, true, canViewVisitor);
  // Bumped on Refresh so the self-fetching panel remounts and its
  // visitor/bought figures reload with the rest of the page.
  const [visitorRefresh, setVisitorRefresh] = useState(0);

  const [monitoring, setMonitoring] = useState<any>(null);
  const [kbStatus, setKbStatus] = useState<any>(null);
  const [subscription, setSubscription] = useState<any>(null);
  const [monLoading, setMonLoading] = useState(true);
  // Partial failure (monitoring/billing) is NOT a full-page error and
  // NOT zeros: affected figures render "—" under a banner. The old
  // code treated a non-2xx error body as data (fake 0 docs, fake
  // "Free" plan) and swallowed rejections entirely.
  const [externalError, setExternalError] = useState<string | null>(null);

  const loadExternal = useCallback(async () => {
    setMonLoading(true);
    setExternalError(null);
    const loadJson = async (path: string) => {
      const res = await fetchWithAuth(path);
      if (!res.ok) throw new Error(`${path} failed (${res.status})`);
      return res.json();
    };
    // kb-status (ops-1632) is the only surface that knows about
    // documents stuck in-progress past 30min, whose chunks retrieval
    // never serves; without it Knowledge Health can read healthy
    // while a document silently serves nothing. Tenant-scoped to the
    // signed-in tenant; a failure leaves stuck unknown (null), never
    // a fake "none stuck".
    const tenantId = tenant?.id;
    const [monRes, subRes, kbRes] = await Promise.allSettled([
      loadJson('/api/admin/knowledge/monitoring'),
      loadJson('/api/billing/current'),
      tenantId
        ? loadJson(`/api/tenants/${encodeURIComponent(tenantId)}/kb-status`)
        : Promise.reject(new Error('no tenant for kb-status')),
    ]);
    if (monRes.status === 'fulfilled') setMonitoring(monRes.value);
    if (subRes.status === 'fulfilled') setSubscription(subRes.value);
    setKbStatus(kbRes.status === 'fulfilled' ? kbRes.value : null);
    if (monRes.status === 'rejected' || subRes.status === 'rejected') {
      setExternalError('Some dashboard data could not be loaded.');
    }
    setMonLoading(false);
  }, [tenant?.id]);

  useEffect(() => { loadExternal(); }, [loadExternal]);

  const loading = sessionsLoading || analyticsLoading || onboardingLoading || monLoading;
  const error = sessionsError || analyticsError;

  const sessions = sessionsData?.sessions || [];
  const totalSessions = sessionsData?.total || 0;

  // Session summaries carry no confidence field today, so this is null
  // (not measured — render —) rather than a fabricated 0%.
  const avgConfidence = useMemo<number | null>(() => {
    const measured = sessions.filter((s: any) => typeof s.confidence === 'number');
    if (measured.length === 0) return null;
    return Math.round(measured.reduce((sum: number, s: any) => sum + s.confidence, 0) / measured.length);
  }, [sessions]);

  // These analytics fields are already 0-100 percentages per the
  // AnalyticsResponse contract; multiplying by 100 inflated them 100x.
  // Rates are null (render —) when analytics is absent or computed
  // over zero sessions; a measured 0% stays 0%.
  const resolutionRate = rateOrNull(analyticsData?.qualificationCompletionRate, analyticsData?.totalSessions);
  const handoffRate = rateOrNull(analyticsData?.handoffRate, analyticsData?.totalSessions);
  // avgConversationScore is the average lead score, NOT satisfaction.
  const leadScoreValue = analyticsData?.avgLeadScore ?? analyticsData?.avgConversationScore;
  const avgLeadScore = analyticsData && (analyticsData.leadScoreCount ?? 0) > 0 && typeof leadScoreValue === 'number'
    ? Math.round(leadScoreValue)
    : null;

  // null = monitoring unavailable, distinct from a real 0 documents.
  const indexedDocs = countOrNull(monitoring?.indexedDocuments);
  const totalDocs = countOrNull(monitoring?.totalDocuments);
  const failedDocs = countOrNull(monitoring?.failedDocuments);
  // Still-ingesting documents (backend processing bucket already
  // includes queued): without this, coverage % had no explanation
  // and an all-processing KB showed an empty source list.
  const processingDocs = countOrNull(monitoring?.processingDocuments);
  const knowledgeCoverage = coverageOrNull(indexedDocs, totalDocs);

  // Composite of MEASURED components only, renormalised to 100. The old
  // formula granted a free 20 points with no documents and always scored
  // confidence as 0, so the ring was neither earned nor comparable.
  const healthScore = useMemo(() => healthScoreOrNull([
    { value: knowledgeCoverage, weight: 40 },
    { value: avgConfidence, weight: 30 },
    { value: resolutionRate, weight: 20 },
    { value: totalSessions > 0 ? Math.min(totalSessions / 100, 1) * 100 : null, weight: 10 },
  ]), [knowledgeCoverage, avgConfidence, resolutionRate, totalSessions]);

  // No fallback to the all-time session total (that is not monthly
  // usage) and no invented "Free" plan when billing failed to load.
  const usageThisMonth = countOrNull(subscription?.conversationsUsed);
  const usageLimit = countOrNull(subscription?.conversationsLimit);
  const planName: string | null = planNameOrNull(subscription);
  const planTrial = subscription?.onTrial || false;
  const workspaceName = subscription?.companyName || subscription?.workspaceName || tenant?.name || 'Workspace';
  // The API sends currentPeriodStart/currentPeriodEnd; the old
  // periodStart/periodEnd reads were always undefined. Scheduled
  // cancellation / past-due state must not read as plain active.
  const { start: periodStart, end: periodEnd } = billingPeriodOrNull(subscription);
  const billingNotice = billingNoticeOrNull(subscription);

  const last7Days = useMemo(() => getLast7Days(), []);
  const dailyCounts = useMemo(() => {
    return last7Days.map((day) => {
      const dayStr = day.toDateString();
      return sessions.filter((s: any) => new Date(s.createdAt).toDateString() === dayStr).length;
    });
  }, [sessions, last7Days]);
  const dailySeries = useMemo(() => last7Days.map((d, i) => ({ date: d.toISOString(), value: dailyCounts[i] })), [last7Days, dailyCounts]);

  const knowledgeSources = useMemo(() => {
    if (monitoring?.documents?.length > 0) {
      // Unknown statuses are dropped, never rendered "Indexed".
      return monitoring.documents.slice(0, 5).flatMap((d: any) => {
        const status = knowledgeSourceStatusOrNull(d.status);
        return status === null ? [] : [{
          name: d.name || d.filename || 'Untitled',
          citationCount: typeof d.citationCount === 'number' ? d.citationCount : undefined,
          status,
        }];
      });
    }
    const sources: Array<{ name: string; citationCount?: number; status: 'indexed' | 'failed' | 'processing' }> = [];
    // No citation count here: sessions-with-intel is not citations.
    if (indexedDocs !== null && indexedDocs > 0) sources.push({ name: `${indexedDocs} indexed documents`, status: 'indexed' });
    if (processingDocs !== null && processingDocs > 0) sources.push({ name: `${processingDocs} documents still processing`, status: 'processing' });
    if (failedDocs !== null && failedDocs > 0) sources.push({ name: `${failedDocs} failed documents`, status: 'failed' });
    return sources;
  }, [monitoring, indexedDocs, processingDocs, failedDocs]);

  const recommendations = useMemo(() => {
    const items: Array<{ id: string; message: string; href?: string; onClick?: () => void; severity: 'info' | 'warning' | 'error' }> = [];
    if (totalDocs !== null && totalDocs < 3) items.push({ id: 'upload-docs', message: `Add ${3 - totalDocs} more business-info document${3 - totalDocs > 1 ? 's' : ''} so answers stay accurate`, onClick: () => navigate('/dashboard/knowledge'), severity: 'info' });
    if (knowledgeCoverage !== null && knowledgeCoverage < 50) items.push({ id: 'coverage-low', message: 'Less than half your business info is ready — review failed or missing documents', onClick: () => navigate('/dashboard/knowledge'), severity: 'warning' });
    if (avgConfidence !== null && avgConfidence > 0 && avgConfidence < 60) items.push({ id: 'low-confidence', message: 'Answers look unsure — add more business info to improve them', onClick: () => navigate('/dashboard/analytics'), severity: 'warning' });
    if (items.length === 0 && totalSessions > 0 && !externalError) items.push({ id: 'all-clear', message: 'No issues flagged from the data loaded — no recommendations at this time', onClick: () => navigate('/dashboard'), severity: 'info' });
    return items;
  }, [totalDocs, knowledgeCoverage, avgConfidence, totalSessions, externalError, navigate]);

  // Recorded visitor/bought activity is data too: a store with
  // reported orders/revenue (or visits/leads/bookings) but no chats
  // or business docs yet must see the visitor panel, not a
  // fresh-start screen that hides bought entirely. Only call it
  // "empty" once the visitor load actually succeeded — a loading or
  // failed load shows the panel's own loading/error + retry instead.
  const hasData = totalSessions > 0 || (totalDocs !== null && totalDocs > 0)
    || visitorHasRecordedActivity(visitor.data);
  const showEmpty = !hasData && !visitor.loading && !visitor.error;

  const kpiMetrics = useMemo((): MetricCardData[] => [
    { id: 'conversations', icon: <MessageSquare className="h-4 w-4" />, label: 'Chats', value: totalSessions.toLocaleString(), onClick: () => navigate('/dashboard/conversations'), variant: 'default' },
    { id: 'resolution', icon: <Target className="h-4 w-4" />, label: kind === 'booking' ? 'Booking-ready rate' : kind === 'saas' ? 'Demo-ready rate' : 'Chats qualified', value: resolutionRate === null ? '\u2014' : `${resolutionRate}%`, variant: resolutionRate === null ? 'default' : scoreToMetricVariant(resolutionRate), onClick: () => navigate('/dashboard/analytics') },
    { id: 'confidence', icon: <Activity className="h-4 w-4" />, label: 'Answer confidence', value: avgConfidence === null ? '—' : `${avgConfidence}%`, variant: avgConfidence === null ? 'default' : scoreToMetricVariant(avgConfidence), onClick: () => navigate('/dashboard/analytics') },
    { id: 'coverage', icon: <BookOpen className="h-4 w-4" />, label: 'Business info ready', value: knowledgeCoverage === null ? '\u2014' : `${knowledgeCoverage}%`, variant: knowledgeCoverage === null ? 'default' : knowledgeCoverage >= 80 ? 'success' : knowledgeCoverage >= 50 ? 'warning' : 'error', onClick: () => navigate('/dashboard/knowledge') },
    { id: 'handoff', icon: <RefreshCw className="h-4 w-4" />, label: 'Needed a person', value: handoffRate === null ? '\u2014' : `${handoffRate}%`, variant: handoffRate === null ? 'default' : handoffRate <= 20 ? 'success' : handoffRate <= 50 ? 'warning' : 'error', onClick: () => navigate('/dashboard/analytics') },
    { id: 'lead-score', icon: <Zap className="h-4 w-4" />, label: kind === 'store' ? 'Avg customer score' : 'Avg lead score', value: avgLeadScore !== null ? `${avgLeadScore}` : '\u2014', variant: avgLeadScore !== null ? scoreToMetricVariant(avgLeadScore) : 'default', onClick: () => navigate('/dashboard/analytics') },
  ], [totalSessions, resolutionRate, avgConfidence, knowledgeCoverage, handoffRate, avgLeadScore, navigate, kind]);

  // Measured components only — unmeasured ones are omitted, not 0%.
  const aiHealthMetrics = useMemo(() => [
    ...(knowledgeCoverage === null ? [] : [{ id: 'coverage', label: 'Knowledge', value: knowledgeCoverage, variant: scoreToMetricVariant(knowledgeCoverage) }]),
    ...(avgConfidence === null ? [] : [{ id: 'confidence', label: 'Confidence', value: avgConfidence, variant: scoreToMetricVariant(avgConfidence) }]),
    ...(resolutionRate === null ? [] : [{ id: 'qualification', label: 'Qualification', value: resolutionRate, variant: scoreToMetricVariant(resolutionRate) }]),
  ], [knowledgeCoverage, avgConfidence, resolutionRate]);

  const pageHead = (
    <PageHead
      title="Overview"
      sub={workspaceName}
      actions={
        <>
          <Chip tone="primary">{planName ? `${planTrial ? 'Trial' : planName} plan` : 'Plan unavailable'}</Chip>
          <DashButton
            variant="ghost"
            onClick={() => { reloadSessions(); reloadAnalytics(); loadExternal(); visitor.reload(); setVisitorRefresh((n) => n + 1); }}
          >
            <RefreshCw className="size-4" /> Refresh
          </DashButton>
        </>
      }
    />
  );

  if (loading) {
    return (
      <DashboardLayout>
        {pageHead}
        <div className="space-y-4" aria-label="Loading overview">
          <Skeleton className="h-28 rounded-3xl border border-hairline" />
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-32 rounded-3xl border border-hairline" />)}
          </div>
          <Skeleton className="h-72 rounded-3xl border border-hairline" />
        </div>
      </DashboardLayout>
    );
  }

  if (error) {
    return (
      <DashboardLayout>
        {pageHead}
        <DashboardContent>
          <ErrorBanner message={error} onRetry={() => { reloadSessions(); reloadAnalytics(); loadExternal(); visitor.reload(); setVisitorRefresh((n) => n + 1); }} />
        </DashboardContent>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      {pageHead}
      <DashboardContent className="space-y-4">
        {externalError && (
          <DashboardSection className="mb-6">
            <ErrorBanner
              message="Some dashboard data could not be loaded, so figures below may be incomplete or unavailable. Unavailable values show as — rather than zero."
              onRetry={() => loadExternal()}
            />
          </DashboardSection>
        )}
        {showEmpty ? (
          <DashboardSection>
            <EmptyState
              icon={<Shield className="size-6" />}
              title="Your results will appear here"
              body={externalError
                ? 'Your metrics could not be loaded just now. Retry above, or continue with setup below.'
                : kind === 'booking' ? 'Add your business info and put chat on your website. Chats, leads and bookings will appear here.' : kind === 'saas' ? 'Add your business info and put chat on your website. Chats, leads and demo requests will appear here.' : 'Add your business info and put chat on your website. Chats, customers and sales will appear here.'}
              actions={
                <>
                  <DashButton onClick={() => navigate('/dashboard/knowledge')}>Add business info</DashButton>
                  <DashButton variant="ghost" onClick={() => navigate('/dashboard/widget')}>Put chat on my website</DashButton>
                </>
              }
            />
          </DashboardSection>
        ) : !hasData ? (
          // No chats/docs and the visitor load is still running or
          // failed: the panel shows its loading/error + retry, never
          // a welcome screen claiming nothing has happened yet.
          <DashboardSection>
            <VisitorInsights key={visitorRefresh} kind={kind} compact days={visitorDays} onDaysChange={setVisitorDays} />
          </DashboardSection>
        ) : (
          <>
            {/* Visitors first: the core product, at a glance. Per-type
                rows (cart/bought for a store, booking/demo for a
                service, never cross-type) are gated inside the
                panel, same as Home/Results. */}
            <DashboardSection>
              <VisitorInsights key={visitorRefresh} kind={kind} compact days={visitorDays} onDaysChange={setVisitorDays} />
            </DashboardSection>

            {/* Section 1: KPI / Metric Cards */}
            <DashboardSection>
              <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
                {kpiMetrics.map((m) => (
                  <StatCard key={m.id} icon={m.icon} label={m.label} value={String(m.value)} onClick={m.onClick} />
                ))}
              </div>
              {/* dash1032: qualification/confidence/handoff/lead-score
                  KPIs come from the bounded newest-5,000 conversation
                  scan — past it they are not full totals. */}
              {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page') && (
                <p role="status" className="mt-3 text-xs text-muted-foreground">
                  {conversationScanCoverageNote(analyticsData, 'Chat numbers on this page')}
                </p>
              )}
            </DashboardSection>

            {/* Section 2: Charts row */}
            <DashboardSection>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <div className="xl:col-span-1">
                  <DashboardConversationChartSection
                    data={dailySeries}
                    label={totalSessions > sessions.length ? `Last 7 days \u00b7 latest ${sessions.length} of ${totalSessions} conversations` : 'Last 7 Days'}
                    loading={false}
                    empty={totalSessions === 0}
                  />
                </div>
                <DashboardAiHealthSection
                  score={healthScore}
                  metrics={aiHealthMetrics}
                  loading={false}
                  empty={!hasData}
                />
                <DashboardUsageBillingSection
                  plan={{ name: planTrial ? 'Trial' : planName, onTrial: planTrial, usageThisMonth, usageLimit, periodStart: periodStart ?? undefined, periodEnd: periodEnd ?? undefined, notice: billingNotice }}
                  totalConversations={totalSessions}
                  avgConfidence={avgConfidence ?? undefined}
                  resolutionRate={resolutionRate ?? undefined}
                  loading={false}
                  empty={!hasData}
                  onUpgrade={() => navigate('/dashboard/billing')}
                  onBilling={() => navigate('/dashboard/billing')}
                />
              </div>
            </DashboardSection>

            {/* Section 3: Activity + Recommendations */}
            <DashboardSection>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <DashboardActivityTimelineSection
                  kind={kind}
                  sessions={sessions.slice(0, 5).map((s: any) => ({
                    sessionId: s.sessionId,
                    persona: s.persona,
                    funnelStage: s.funnelStage,
                    buyingIntentDetected: s.buyingIntentDetected,
                    createdAt: s.createdAt,
                    stateMachine: s.stateMachine,
                  }))}
                  loading={false}
                  empty={sessions.length === 0}
                  onSessionClick={(id) => navigate(`/dashboard/conversations/${id}`)}
                  onViewAll={() => navigate('/dashboard/conversations')}
                />
                <div className="flex flex-col gap-4">
                  <DashboardRecommendationsSection
                    recommendations={recommendations}
                    loading={false}
                    empty={recommendations.length === 0}
                  />
                </div>
              </div>
            </DashboardSection>

            {/* Section 4: Knowledge Health */}
            <DashboardSection>
              <DashboardKnowledgeHealthSection
                sources={knowledgeSources}
                totalDocs={totalDocs}
                indexedDocs={indexedDocs}
                failedDocs={failedDocs}
                processingDocs={processingDocs}
                stuckDocs={stuckDocumentsOrNull(kbStatus)}
                coverage={knowledgeCoverage}
                loading={false}
                empty={false}
                onSourceClick={() => navigate('/dashboard/knowledge')}
              />
            </DashboardSection>
          </>
        )}
      </DashboardContent>
    </DashboardLayout>
  );
}
