import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import type { NavItem } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { useAuth } from '../../../lib/auth-context';
import { apiClient } from '../../../lib/api-client';
import { useToast } from '../../../components/ui/Toast';
import { cn } from '../../../utils/cn';
import { progressAttrs } from '../../../hooks/progressCore';
import { Check, CreditCard, FileText, MessageSquare, RefreshCw, Zap, AlertTriangle, Clock, Send, Inbox } from 'lucide-react';
import { openWhopCheckout } from '../../../lib/whop';
import { planIntentFromSearchParams, planDisplayName } from '../../../lib/plan-intent';
import { scheduledBillingChangeOrNull } from '../dashboard/dashboardMetrics';
import { usageHistoryCoverageNote, paymentHistoryCoverageNote } from '../../../lib/visitor-insights-core';

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Results', href: '/dashboard/analytics' },
  { label: 'Business info', href: '/dashboard/knowledge' },
  { label: 'Website chat', href: '/dashboard/widget' },
  { label: 'Billing', href: '/dashboard/billing', active: true },
  { label: 'Setup guide', href: '/dashboard/onboarding' },
];

interface PlanLimits {
  conversations: number; documents: number; knowledgeBases: number; teamMembers: number;
  apiCalls: number; storageMb: number; widgets: number; analytics: boolean;
  customBranding: boolean; prioritySupport: boolean;
}

interface Plan {
  id: string; name: string; price: number; priceYearly: number; currency: string;
  interval: string; trialDays?: number;
  whopCheckoutUrls?: { monthly: string; yearly: string };
  features: string[]; limits: PlanLimits;
}
interface CurrentSubscription { planId: string; storedPlan?: string; entitled?: boolean; whopMembershipId?: string | null; planName: string; status: string; currentPeriodStart: string; currentPeriodEnd: string; trialEnd: string | null; cancelledAt: string | null; pastDueGraceEndsAt?: string | null; cancelAtPeriodEnd?: boolean; scheduledChangeAction?: string | null; scheduledChangeAt?: string | null; onTrial: boolean; daysLeftInTrial: number | null; conversationsLimit: number; conversationsUsed: number; documentsLimit: number; documentsUsed: number; teamMembers: number; features: string[]; }
interface UsageRecord { date: string; conversations: number; messages: number; documentsUploaded: number; }
interface PendingRequest { id: string; plan: string; billingPeriod: string; status: string; createdAt: string; }

type BillingPeriod = 'month' | 'year';

function usagePercent(used: number, limit: number) {
  return Math.round((used / Math.max(limit, 1)) * 100);
}

/** Legacy rows may carry monthly/yearly/annual; canonical is month/year. */
function normalizePeriod(value: string | undefined): BillingPeriod {
  return ['year', 'yearly', 'annual', 'annually', 'yr'].includes((value || '').trim().toLowerCase())
    ? 'year'
    : 'month';
}

type BillingSection = 'current' | 'plans' | 'usage' | 'pending' | 'tickets' | 'history';
interface PaymentHistory { invoices: Array<{ id: string; status: string; amount: number; currency: string; paidAt: string | null; periodStart?: string }>; payments: Array<{ id: string; status: string; amount: number; currency: string; method?: string; paidAt: string | null; createdAt?: string }>; invoicesTotal?: number; paymentsTotal?: number; }

function SectionError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/20 bg-error-300/25 px-4 py-3" role="alert">
      <AlertTriangle className="size-5 shrink-0 text-error-500" />
      <p className="flex-1 text-sm"><span className="font-semibold">{title}</span> — {message}</p>
      <DashButton variant="ghost" onClick={onRetry}><RefreshCw className="size-4" /> Retry</DashButton>
    </div>
  );
}

export default function BillingDashboard() {
  const navigate = useNavigate(); const { user, tenant, logout } = useAuth(); const { addToast } = useToast();
  const [searchParams] = useSearchParams();
  // Paid plan chosen before signup, carried through to here.
  const planIntent = planIntentFromSearchParams(searchParams);
  const workspaceName = tenant?.name || 'Conversation Engine';
  const [currentSub, setCurrentSub] = useState<CurrentSubscription | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [usage, setUsage] = useState<UsageRecord[]>([]);
  const [usageTotalMonths, setUsageTotalMonths] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  // Per-section load errors: one failed request must not blank the page
  // or masquerade as empty data (no subscription / no tickets / …).
  const [sectionErrors, setSectionErrors] = useState<Partial<Record<BillingSection, string>>>({});
  const [serverCheckoutConfigured, setServerCheckoutConfigured] = useState<boolean | null>(null);
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>(planIntent?.interval ?? 'month');
  const [pendingRequest, setPendingRequest] = useState<PendingRequest | null>(null);
  const [requestingPlan, setRequestingPlan] = useState<string | null>(null);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [history, setHistory] = useState<PaymentHistory | null>(null);
  const [billingAction, setBillingAction] = useState<string | null>(null);
  // Server-bound checkout only (trial/homepage batch): no static
  // frontend Whop link fallback, which could credit no workspace.
  const checkoutConfigured = serverCheckoutConfigured === true;

  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [sendingSupport, setSendingSupport] = useState(false);
  const [supportTickets, setSupportTickets] = useState<{ id: string; subject: string; status: string; created_at: string; updated_at: string }[]>([]);

  const loadData = useCallback(async () => {
    // Skeleton only on first load; retries/refresh keep sections visible
    // and report failures per section instead of blanking the page.
    const [currentRes, plansRes, usageRes, pendingRes, ticketsRes, historyRes] = await Promise.allSettled([
      apiClient.get<CurrentSubscription>('/billing/current'),
      apiClient.get<{ plans: Plan[]; checkoutConfigured?: boolean }>('/billing/plans'),
      apiClient.get<{ usage: UsageRecord[]; usageTotalMonths?: number }>('/billing/usage'),
      apiClient.get<{ request: PendingRequest | null }>('/billing/requests/pending'),
      apiClient.get<{ tickets: any[] }>('/support/tickets?status=all'),
      apiClient.get<PaymentHistory>('/billing/payment-history'),
    ]);
    const errors: Partial<Record<BillingSection, string>> = {};
    const fail = (section: BillingSection, res: PromiseRejectedResult, fallback: string) => {
      errors[section] = res.reason?.message || fallback;
    };
    if (currentRes.status === 'fulfilled') setCurrentSub(currentRes.value);
    else fail('current', currentRes, 'Failed to load your current plan');
    if (plansRes.status === 'fulfilled') {
      setPlans(plansRes.value.plans || []);
      if (typeof plansRes.value.checkoutConfigured === 'boolean') {
        setServerCheckoutConfigured(plansRes.value.checkoutConfigured);
      }
    } else fail('plans', plansRes, 'Failed to load plans');
    if (usageRes.status === 'fulfilled') { setUsage(usageRes.value.usage || []); setUsageTotalMonths(usageRes.value.usageTotalMonths); }
    else fail('usage', usageRes, 'Failed to load usage history');
    if (pendingRes.status === 'fulfilled') setPendingRequest(pendingRes.value.request);
    else fail('pending', pendingRes, 'Failed to check for a pending plan request');
    if (ticketsRes.status === 'fulfilled') setSupportTickets(ticketsRes.value.tickets || []);
    else fail('tickets', ticketsRes, 'Failed to load your support messages');
    if (historyRes.status === 'fulfilled') setHistory(historyRes.value);
    else fail('history', historyRes, 'Failed to load payment history');
    setSectionErrors(errors);
    setLoading(false);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    if (window.location.hash === '#support') {
      setTimeout(() => document.getElementById('support')?.scrollIntoView({ behavior: 'smooth' }), 300);
    }
  }, []);

  const handleRequestPlan = async (plan: Plan) => {
    if (plan.price === 0) { addToast('You are already on the free plan.', 'info'); return; }
    setRequestingPlan(plan.id);
    try {
      await apiClient.post('/billing/requests/request', { plan: plan.id, billingPeriod });
      addToast(`Request submitted for the ${plan.name} plan — the owner will review it shortly.`, 'success');
      await loadData();
    } catch (err: any) {
      addToast(err.message || 'Failed to submit plan request', 'error');
    } finally { setRequestingPlan(null); }
  };

  // Paid upgrades go through Whop-hosted checkout; the webhook activates
  // the plan server-side after payment. Ask the server for the checkout
  // URL first: when Whop API credentials are configured it returns a
  // tenant-bound checkout configuration (metadata tenant_id), so the
  // purchase credits this workspace even if paid with a different email.
  // There is no static-link fallback: unbound purchases can credit
  // no workspace, so unconfigured checkout means plan request only.
  const handleUpgrade = async (plan: Plan) => {
    setCheckoutPlan(plan.id);
    try {
      // A live Whop membership must switch variant on the SAME
      // membership — a fresh checkout would create a second renewing
      // membership and double-bill (server enforces this too).
      if (currentSub?.whopMembershipId && currentSub.planId !== 'free'
        && ['active', 'trialing'].includes(currentSub.status)) {
        const res = await apiClient.post<{ message?: string }>('/billing/change-plan', { plan: plan.id, interval: billingPeriod });
        setCheckoutPlan(null);
        addToast(res?.message || `Your plan is now ${plan.name}.`, 'success');
        await loadData();
        return;
      }
      const res = await apiClient.post<{ url?: string }>('/billing/checkout', { plan: plan.id, interval: billingPeriod });
      // Server URL is authoritative — no static fallback on a bad reply.
      if (!openWhopCheckout(plan.id, billingPeriod, res?.url, { allowEnvFallback: false })) {
        setCheckoutPlan(null);
        addToast('Checkout returned an invalid link. Please try again shortly.', 'error');
      }
    } catch (err: any) {
      const notConfigured = err?.code === 'checkout_not_configured' || err?.checkoutConfigured === false;
      if (notConfigured) {
        setCheckoutPlan(null);
        addToast('Online checkout is not configured yet — submit a plan request and the owner will activate it after review.', 'info');
        return;
      }
      // Permission refusals, provider failures and network errors must
      // not fall through to a static purchase link.
      setCheckoutPlan(null);
      addToast(
        err?.status === 403
          ? 'Your role cannot change billing. Ask the business owner.'
          : err?.message || 'Checkout is temporarily unavailable. Please try again shortly.',
        'error',
      );
    }
  };

  // Cancel/resume/manage are real API routes. Whop-billed memberships
  // answer 409 with a portalUrl (cancellation happens in Whop, not here);
  // non-Whop subscriptions cancel/resume server-side. Never fake success.
  const handleBillingAction = async (action: 'cancel' | 'resume' | 'manage') => {
    if (action === 'cancel' && !window.confirm(
      currentSub?.whopMembershipId
        ? 'Your membership is billed through Whop — continue to Whop to cancel it there?'
        : 'Cancel your subscription now? Your business moves to the Free plan immediately.',
    )) return;
    setBillingAction(action);
    try {
      const res = await apiClient.post<{ url?: string; message?: string }>(`/billing/${action}`, {});
      if (action === 'manage') {
        if (res?.url) { window.open(res.url, '_blank', 'noopener'); return; }
        addToast('Billing portal did not return a link. Please try again shortly.', 'error');
        return;
      }
      addToast(res?.message || (action === 'cancel' ? 'Subscription cancelled' : 'Subscription resumed'), 'success');
      await loadData();
    } catch (err: any) {
      const portalUrl = err?.data?.portalUrl;
      if (err?.status === 409 && portalUrl) {
        addToast(err.message || 'Manage this membership in Whop.', 'info');
        window.open(portalUrl, '_blank', 'noopener');
      } else if (err?.status === 403) {
        addToast('Only the business owner can change the subscription.', 'error');
      } else {
        addToast(err?.message || `Failed to ${action} subscription`, 'error');
      }
    } finally { setBillingAction(null); }
  };

  const handleSendSupport = async () => {
    if (!supportSubject.trim() || !supportMessage.trim()) { addToast('Please enter a subject and message.', 'error'); return; }
    setSendingSupport(true);
    try {
      await apiClient.post('/support/tickets', { subject: supportSubject.trim(), message: supportMessage.trim(), source: 'dashboard' });
      addToast('Support message sent! The owner will get back to you.', 'success');
      setSupportSubject('');
      setSupportMessage('');
      await loadData();
    } catch (err: any) {
      addToast(err.message || 'Failed to send message', 'error');
    } finally { setSendingSupport(false); }
  };

  const statusLabel = (sub: CurrentSubscription): string => {
    // A scheduled cancellation must never read as a plain active /
    // trial plan (twin of the Executive dashboard ops1832 fix).
    const scheduled = scheduledBillingChangeOrNull(sub);
    const suffix = scheduled?.kind === 'cancel'
      ? ' — cancellation scheduled'
      : scheduled?.kind === 'unknown'
        ? ' — scheduled change (details unavailable)'
        : '';
    if (sub.onTrial || sub.status === 'trialing') return `${sub.daysLeftInTrial ?? 0} days left in trial${suffix}`;
    // Honest label for every stored status — unknown states must not
    // render as "Active".
    const labels: Record<string, string> = {
      active: 'Active', cancelled: 'Cancelled', past_due: 'Past due',
      expired: 'Expired', paused: 'Paused', incomplete: 'Payment incomplete',
      unpaid: 'Unpaid', trialing: 'Trialing',
    };
    return `${labels[sub.status] || sub.status.replace(/_/g, ' ')}${suffix}`;
  };

  const fmtDate = (iso: string | null | undefined) => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
  };
  const isOwner = user?.role === 'owner';
  const scheduledChange = scheduledBillingChangeOrNull(currentSub);
  const cancelScheduled = scheduledChange?.kind === 'cancel';
  // Already cancelling: offering Cancel again would misstate the
  // state. Undo is real only through Whop (the resume route 409s a
  // non-Whop active plan to the Whop portal), so no fake undo
  // button without a Whop membership.
  const canCancel = !!currentSub && !cancelScheduled && currentSub.planId !== 'free'
    && ['active', 'trialing', 'past_due'].includes(currentSub.status);
  const canUndoCancel = cancelScheduled && !!currentSub?.whopMembershipId;
  const canResume = !!currentSub && currentSub.status === 'cancelled';
  const usageBar = currentSub
    ? progressAttrs(
        usagePercent(currentSub.conversationsUsed, currentSub.conversationsLimit),
        100,
        'Conversations used this month',
        false,
        `${currentSub.conversationsUsed.toLocaleString()} of ${currentSub.conversationsLimit.toLocaleString()} conversations used`,
      )
    : null;

  const displayPlans = plans;

  const planPriceLabel = (plan: Plan): string => {
    if (!plan.price) return '$0';
    const amount = billingPeriod === 'year' ? plan.priceYearly : plan.price;
    return typeof amount === 'number' ? `$${amount}` : '—';
  };

  if (loading) {
    return (
      <DashboardLayout sidebarItems={NAV_ITEMS} onNavigate={(item) => item.href && navigate(item.href)} workspaceName={workspaceName} userName={user?.name} userEmail={user?.email} onLogout={logout} onSettings={() => navigate('/dashboard/settings')}>
        <div className="animate-pulse space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            {[0, 1, 2].map(i => <div key={i} className="h-36 rounded-2xl border border-hairline bg-surface" />)}
          </div>
          <div className="h-48 rounded-3xl border border-hairline bg-surface" />
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {[0, 1, 2, 3].map(i => <div key={i} className="h-64 rounded-3xl border border-hairline bg-surface" />)}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout sidebarItems={NAV_ITEMS} onNavigate={(item) => item.href && navigate(item.href)} workspaceName={workspaceName} userName={user?.name} userEmail={user?.email} onLogout={logout} onSettings={() => navigate('/dashboard/settings')}>
      <div className="space-y-6">
        <PageHead
          title="Billing"
          sub={`Your plan, usage and payments for \u2068${workspaceName}\u2069.`}
          actions={
            <>
              <DashButton variant="ghost" onClick={loadData}><RefreshCw className="size-4" /> Refresh</DashButton>
            </>
          }
        />

        {sectionErrors.pending && (
          <SectionError title="Couldn't check for a pending plan request" message={sectionErrors.pending} onRetry={loadData} />
        )}

        {pendingRequest && (
          <div className="rounded-2xl border border-warning-500/30 bg-warning-300/15 p-6">
            <div className="flex items-center gap-3 mb-4">
              <Clock className="size-5 shrink-0 text-warning-600" />
              <div className="text-sm">
                <span className="font-semibold">Pending plan request</span> — your request for the <span className="font-semibold">{pendingRequest.plan}</span> plan ({normalizePeriod(pendingRequest.billingPeriod) === 'year' ? 'yearly' : 'monthly'}) is being reviewed.
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              No payment is due yet. Once the owner approves the request, your plan activates
              automatically — you will see it reflected here. Questions? Use Contact Support below.
            </p>
            <button type="button" onClick={() => setPendingRequest(null)} className="mt-3 inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-muted-foreground hover:text-foreground">Dismiss</button>
          </div>
        )}

        {currentSub ? (
          <>
            {sectionErrors.current && (
              <SectionError title="Couldn't refresh your current plan" message={sectionErrors.current} onRetry={loadData} />
            )}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <StatCard icon={<CreditCard className="size-4" />} label="Current plan" value={currentSub.planName} hint={statusLabel(currentSub)} />
              <StatCard icon={<MessageSquare className="size-4" />} label="Conversations this month" value={currentSub.conversationsUsed.toLocaleString()} hint={`${currentSub.conversationsLimit.toLocaleString()} included in your plan`} />
              <StatCard icon={<FileText className="size-4" />} label="Documents used" value={`${currentSub.documentsUsed.toLocaleString()} / ${currentSub.documentsLimit.toLocaleString()}`} hint="Business-info documents in your plan" />
            </div>

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold tracking-tight">Usage this month</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold"><Zap className="size-3.5 text-primary" /> {currentSub.planName} plan</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">{statusLabel(currentSub)}</span>
                </div>
              </div>
              <p className="mt-6 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Conversations</p>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2" {...usageBar?.attrs}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${usageBar?.pct ?? 0}%` }} />
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{currentSub.conversationsUsed.toLocaleString()} / {currentSub.conversationsLimit.toLocaleString()} conversations this month</p>
            </Panel>

            <Panel>
              <h2 className="text-lg font-bold tracking-tight">Your plan</h2>
              <dl className="mt-4 space-y-2 text-sm text-muted-foreground">
                <div className="flex flex-wrap gap-x-2"><dt className="font-semibold text-foreground">Status:</dt><dd>{statusLabel(currentSub)}</dd></div>
                {fmtDate(currentSub.trialEnd) && currentSub.onTrial && (
                  <div className="flex flex-wrap gap-x-2"><dt className="font-semibold text-foreground">Trial ends:</dt><dd>{fmtDate(currentSub.trialEnd)}</dd></div>
                )}
                {cancelScheduled ? (
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="font-semibold text-foreground">Plan ends (cancellation scheduled):</dt>
                    <dd>{scheduledChange.kind === 'cancel' && fmtDate(scheduledChange.endsAt)
                      ? `${fmtDate(scheduledChange.endsAt)} — it will not renew. You keep your plan until then.`
                      : 'At the end of the current period — it will not renew. The exact end date is unavailable here.'}</dd>
                  </div>
                ) : fmtDate(currentSub.currentPeriodEnd) && (
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="font-semibold text-foreground">{currentSub.status === 'cancelled' || currentSub.status === 'expired' ? 'Period ended:' : 'Current period ends / renews:'}</dt>
                    <dd>{fmtDate(currentSub.currentPeriodEnd)}</dd>
                  </div>
                )}
                {scheduledChange?.kind === 'unknown' && (
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="font-semibold text-foreground">Scheduled change:</dt>
                    <dd>{scheduledChange.action.replace(/_/g, ' ')}{fmtDate(scheduledChange.at) ? ` on ${fmtDate(scheduledChange.at)}` : ''} — details unavailable here; contact support if this is unexpected.</dd>
                  </div>
                )}
                {fmtDate(currentSub.cancelledAt) && (
                  <div className="flex flex-wrap gap-x-2"><dt className="font-semibold text-foreground">Cancelled on:</dt><dd>{fmtDate(currentSub.cancelledAt)}</dd></div>
                )}
                {currentSub.status === 'past_due' && fmtDate(currentSub.pastDueGraceEndsAt) && (
                  <div className="flex flex-wrap gap-x-2"><dt className="font-semibold text-foreground">Last day to fix payment:</dt><dd>{fmtDate(currentSub.pastDueGraceEndsAt)} — update your payment method in Whop before then to keep your plan.</dd></div>
                )}
                <div className="flex flex-wrap gap-x-2"><dt className="font-semibold text-foreground">Paid through:</dt><dd>{currentSub.whopMembershipId ? 'Whop (card and cancellation are managed in Whop)' : currentSub.planId === 'free' ? 'Free plan — no payment method' : 'No Whop membership on file'}</dd></div>
              </dl>
              <div className="mt-5 flex flex-wrap gap-3">
                <DashButton variant="ghost" onClick={() => handleBillingAction('manage')} disabled={billingAction !== null}>
                  {billingAction === 'manage' ? 'Opening…' : 'Manage in Whop'}
                </DashButton>
                {canCancel && (
                  <DashButton variant="ghost" onClick={() => handleBillingAction('cancel')} disabled={billingAction !== null || !isOwner}>
                    {billingAction === 'cancel' ? 'Cancelling…' : currentSub.whopMembershipId ? 'Cancel in Whop' : 'Cancel subscription'}
                  </DashButton>
                )}
                {canUndoCancel && (
                  <DashButton variant="primary" onClick={() => handleBillingAction('resume')} disabled={billingAction !== null || !isOwner}>
                    {billingAction === 'resume' ? 'Opening…' : 'Undo cancellation in Whop'}
                  </DashButton>
                )}
                {canResume && (
                  <DashButton variant="primary" onClick={() => handleBillingAction('resume')} disabled={billingAction !== null || !isOwner}>
                    {billingAction === 'resume' ? 'Resuming…' : currentSub.whopMembershipId ? 'Resume in Whop' : 'Resume subscription'}
                  </DashButton>
                )}
              </div>
              {(canCancel || canResume || canUndoCancel) && !isOwner && (
                <p className="mt-3 text-xs text-muted-foreground">Only the business owner can cancel or resume the subscription.</p>
              )}
              {cancelScheduled && !canUndoCancel && (
                <p className="mt-3 text-xs text-muted-foreground">To keep your plan instead, the business owner can undo this cancellation in Whop, or contact support.</p>
              )}
            </Panel>
          </>
        ) : sectionErrors.current ? (
          <EmptyState
            icon={<AlertTriangle className="size-6" />}
            title="Couldn't load your current plan"
            body={sectionErrors.current}
            actions={<DashButton onClick={loadData}><RefreshCw className="size-4" /> Retry</DashButton>}
          />
        ) : (
          <EmptyState
            icon={<CreditCard className="size-6" />}
            title="No plan yet"
            body="Choose a plan to continue using BurFlow."
            actions={<DashButton onClick={() => navigate('/pricing')}>View plans</DashButton>}
          />
        )}

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold tracking-tight">Plans</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Choose the plan that fits how many conversations you expect.
                    {checkoutConfigured
                      ? ' Upgrades activate after secure Whop checkout.'
                      : serverCheckoutConfigured === false
                        ? ' Online checkout is not configured yet — submit a plan request and the owner will review and activate it.'
                        : ''}
                  </p>
                  {planIntent && currentSub?.planId !== planIntent.plan && (
                    <p className="mt-2 text-sm font-medium text-foreground">
                      You chose {planDisplayName(planIntent.plan)} ({planIntent.interval === 'year' ? 'annual' : 'monthly'}) before signup — complete checkout below to activate it. Until then your business stays on the Free plan.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1 rounded-full border border-hairline bg-surface-2 p-1" role="group" aria-label="Billing period">
                  <button
                    type="button"
                    aria-pressed={billingPeriod === 'month'}
                    onClick={() => setBillingPeriod('month')}
                    className={cn('inline-flex min-h-11 items-center rounded-full px-4 py-1.5 text-sm font-semibold transition', billingPeriod === 'month' ? 'bg-primary text-primary-foreground shadow-soft' : 'text-muted-foreground hover:text-foreground')}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    aria-pressed={billingPeriod === 'year'}
                    onClick={() => setBillingPeriod('year')}
                    className={cn('inline-flex min-h-11 items-center rounded-full px-4 py-1.5 text-sm font-semibold transition', billingPeriod === 'year' ? 'bg-primary text-primary-foreground shadow-soft' : 'text-muted-foreground hover:text-foreground')}
                  >
                    Yearly <span className={billingPeriod === 'year' ? '' : 'text-success-500'}>−20%</span>
                  </button>
                </div>
              </div>
              {sectionErrors.plans && (
                <div className="mt-4">
                  <SectionError title="Couldn't load plans" message={sectionErrors.plans} onRetry={loadData} />
                </div>
              )}
              {!sectionErrors.plans && displayPlans.length === 0 && (
                <p className="mt-6 rounded-2xl border border-dashed border-hairline bg-surface-2/50 p-4 text-center text-sm text-muted-foreground">No plans are available right now.</p>
              )}
              <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {displayPlans.map(plan => {
                  const isCurrent = plan.id === currentSub?.planId;
                  const isRequested = pendingRequest?.plan === plan.id && normalizePeriod(pendingRequest.billingPeriod) === billingPeriod;
                  const currentPlanPrice = plans.find(p => p.id === currentSub?.planId)?.price ?? 0;
                  const isDowngrade = !!currentSub && currentSub.planId !== 'free' && plan.price < currentPlanPrice;
                  return (
                    <div key={plan.id} className={cn('flex flex-col rounded-3xl border p-6 transition', isCurrent ? 'border-primary shadow-glow' : 'border-hairline')}>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display text-base font-bold">{plan.name}</h3>
                        {isCurrent ? (
                          <span className="inline-flex items-center rounded-full bg-ember-soft px-2.5 py-0.5 text-xs font-semibold">Current</span>
                        ) : isRequested ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-warning-300/20 px-2.5 py-0.5 text-xs font-semibold text-warning-600"><Clock className="size-3" /> Pending</span>
                        ) : plan.trialDays && plan.price > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-success-300/20 px-2.5 py-0.5 text-xs font-semibold text-success-500"><Check className="size-3" /> {plan.trialDays}-day trial</span>
                        ) : null}
                      </div>
                      <p className="mt-4 font-display text-3xl font-bold tracking-tight">
                        {planPriceLabel(plan)}
                        <span className="text-sm font-normal text-muted-foreground">/{billingPeriod === 'year' ? 'yr' : 'mo'}</span>
                      </p>
                      <ul className="mt-5 flex-1 space-y-2.5 text-sm text-muted-foreground">
                        {plan.features.map((f, i) => (
                          <li key={i} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-primary" /> {f}</li>
                        ))}
                      </ul>
                      <div className="mt-6">
                        {isCurrent ? (
                          <DashButton variant="primary" className="w-full" disabled>Current plan</DashButton>
                        ) : isRequested ? (
                          <DashButton variant="ghost" className="w-full" disabled>Request pending</DashButton>
                        ) : plan.price === 0 ? (
                          <DashButton variant="ghost" className="w-full" disabled title="Downgrade by cancelling your paid subscription above">
                            {currentSub && currentSub.planId !== 'free' ? 'Downgrade by cancelling above' : 'Free plan'}
                          </DashButton>
                        ) : checkoutConfigured ? (
                          <DashButton
                            variant="primary"
                            className="w-full"
                            onClick={() => handleUpgrade(plan)}
                            disabled={checkoutPlan === plan.id}
                          >
                            {checkoutPlan === plan.id ? 'Opening checkout…' : isDowngrade ? `Switch to ${plan.name}` : `Upgrade to ${plan.name}`}
                          </DashButton>
                        ) : (
                          <DashButton
                            variant="primary"
                            className="w-full"
                            onClick={() => handleRequestPlan(plan)}
                            disabled={requestingPlan === plan.id}
                          >
                            {requestingPlan === plan.id ? 'Sending request…' : isDowngrade ? `Request switch to ${plan.name}` : 'Request Plan'}
                          </DashButton>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>

            <Panel>
                <h2 className="text-lg font-bold tracking-tight">Usage history</h2>
                {sectionErrors.usage ? (
                  <div className="mt-4">
                    <SectionError title="Couldn't load usage history" message={sectionErrors.usage} onRetry={loadData} />
                  </div>
                ) : usage.length === 0 ? (
                  <p className="mt-4 rounded-2xl border border-dashed border-hairline bg-surface-2/50 p-4 text-center text-sm text-muted-foreground">No usage history yet.</p>
                ) : (
                <div className="mt-4 overflow-x-auto rounded-2xl border border-hairline">
                  <table className="w-full min-w-[480px] text-sm">
                    <thead>
                      <tr className="border-b border-hairline">
                        <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Date</th>
                        <th scope="col" className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Conversations</th>
                        <th scope="col" className="hidden px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground sm:table-cell">Messages</th>
                        <th scope="col" className="hidden px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground md:table-cell">Uploads</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.slice(0, 12).map((r, i) => (
                        <tr key={`${r.date}-${i}`} className="border-b border-hairline last:border-0">
                          <td className="px-4 py-3">{new Date(r.date).toLocaleDateString()}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{r.conversations}</td>
                          <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell">{r.messages}</td>
                          <td className="hidden px-4 py-3 text-right tabular-nums md:table-cell">{r.documentsUploaded}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {usageHistoryCoverageNote(Math.min(usage.length, 12), usageTotalMonths) && (
                    <p className="px-4 py-3 text-xs text-muted-foreground">{usageHistoryCoverageNote(Math.min(usage.length, 12), usageTotalMonths)}</p>
                  )}
                </div>
                )}
            </Panel>

            <Panel>
              <h2 className="text-lg font-bold tracking-tight">Payment history</h2>
              {sectionErrors.history ? (
                <div className="mt-4"><SectionError title="Couldn't load payment history" message={sectionErrors.history} onRetry={loadData} /></div>
              ) : !history || (history.invoices.length === 0 && history.payments.length === 0) ? (
                <p className="mt-4 rounded-2xl border border-dashed border-hairline bg-surface-2/50 p-4 text-center text-sm text-muted-foreground">No payments or invoices yet. Paid Whop purchases will appear here after checkout.</p>
              ) : (
                <div className="mt-4 overflow-x-auto rounded-2xl border border-hairline">
                  <table className="w-full min-w-[480px] text-sm">
                    <thead><tr className="border-b border-hairline">
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Date</th>
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Type</th>
                      <th scope="col" className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Amount</th>
                      <th scope="col" className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Status</th>
                    </tr></thead>
                    <tbody>
                      {history.invoices.map(inv => (
                        <tr key={`inv-${inv.id}`} className="border-b border-hairline last:border-0">
                          <td className="px-4 py-3">{fmtDate(inv.paidAt || inv.periodStart) || '—'}</td>
                          <td className="px-4 py-3">Invoice</td>
                          <td className="px-4 py-3 text-right tabular-nums">{inv.currency} {typeof inv.amount === 'number' ? inv.amount.toFixed(2) : '—'}</td>
                          <td className="px-4 py-3 text-right capitalize">{inv.status}</td>
                        </tr>
                      ))}
                      {history.payments.map(pay => (
                        <tr key={`pay-${pay.id}`} className="border-b border-hairline last:border-0">
                          <td className="px-4 py-3">{fmtDate(pay.paidAt || pay.createdAt) || '—'}</td>
                          <td className="px-4 py-3">Payment{pay.method ? ` (${pay.method})` : ''}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{pay.currency} {typeof pay.amount === 'number' ? pay.amount.toFixed(2) : '—'}</td>
                          <td className="px-4 py-3 text-right capitalize">{pay.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {paymentHistoryCoverageNote(history.invoices.length, history.invoicesTotal, history.payments.length, history.paymentsTotal) && (
                    <p className="px-4 py-3 text-xs text-muted-foreground">{paymentHistoryCoverageNote(history.invoices.length, history.invoicesTotal, history.payments.length, history.paymentsTotal)}</p>
                  )}
                </div>
              )}
            </Panel>

            <div id="support"><Panel>
              <div className="flex items-center gap-3 mb-4">
                <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10"><Inbox className="size-4 text-primary" /></div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight">Contact support</h2>
                  <p className="text-sm text-muted-foreground">Need help? Send us a message and we'll get back to you.</p>
                </div>
              </div>
              <div className="space-y-3">
                <label htmlFor="billing-support-subject" className="block text-sm font-medium text-foreground">Subject</label>
                <input
                  id="billing-support-subject"
                  dir="auto"
                  value={supportSubject}
                  onChange={e => setSupportSubject(e.target.value)}
                  placeholder="Subject (e.g. billing issue, feature request)"
                  className="min-h-11 w-full rounded-xl border border-hairline bg-surface-2 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <label htmlFor="billing-support-message" className="block text-sm font-medium text-foreground">Message</label>
                <textarea
                  id="billing-support-message"
                  dir="auto"
                  value={supportMessage}
                  onChange={e => setSupportMessage(e.target.value)}
                  placeholder="Describe your issue or question…"
                  rows={4}
                  className="w-full rounded-xl border border-hairline bg-surface-2 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary resize-none"
                />
                <DashButton variant="primary" onClick={handleSendSupport} disabled={sendingSupport || !supportSubject.trim() || !supportMessage.trim()}>
                  {sendingSupport ? 'Sending…' : <><Send className="size-3.5" /> Send Message</>}
                </DashButton>
              </div>

              {sectionErrors.tickets && (
                <div className="mt-6">
                  <SectionError title="Couldn't load your messages" message={sectionErrors.tickets} onRetry={loadData} />
                </div>
              )}
              {!sectionErrors.tickets && supportTickets.length === 0 && (
                <p className="mt-6 rounded-2xl border border-dashed border-hairline bg-surface-2/50 p-4 text-center text-sm text-muted-foreground">No support messages yet — anything you send above will appear here.</p>
              )}
              {supportTickets.length > 0 && (
                <div className="mt-6">
                  <h3 className="text-sm font-semibold text-muted-foreground mb-3">Your messages</h3>
                  <div className="space-y-2">
                    {supportTickets.map(t => (
                      <div key={t.id} className="flex items-center justify-between rounded-xl border border-hairline bg-surface-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p dir="auto" className="text-sm font-medium truncate">{t.subject}</p>
                          <p className="text-xs text-muted-foreground">{new Date(t.created_at).toLocaleString()}</p>
                        </div>
                        <span className={cn('ml-3 shrink-0 rounded-full px-2 py-0.5 text-xs font-bold uppercase', t.status === 'open' ? 'bg-warning-300/20 text-warning-300' : t.status === 'replied' ? 'bg-info-300/20 text-info-300' : 'bg-surface text-muted-foreground')}>{t.status}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Panel></div>
      </div>
    </DashboardLayout>
  );
}
