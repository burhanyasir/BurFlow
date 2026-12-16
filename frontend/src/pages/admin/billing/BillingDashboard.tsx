import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import type { NavItem } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { useAuth } from '../../../lib/auth-context';
import { apiClient } from '../../../lib/api-client';
import { useToast } from '../../../components/ui/Toast';
import { cn } from '../../../utils/cn';
import { Check, CreditCard, FileText, MessageSquare, RefreshCw, Zap, AlertTriangle, Clock, Send, Inbox } from 'lucide-react';
import { isWhopConfigured, openWhopCheckout } from '../../../lib/whop';

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics' },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Widget', href: '/dashboard/widget' },
  { label: 'Billing', href: '/dashboard/billing', active: true },
  { label: 'Onboarding', href: '/dashboard/onboarding' },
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
interface CurrentSubscription { planId: string; planName: string; status: string; currentPeriodStart: string; currentPeriodEnd: string; trialEnd: string | null; cancelledAt: string | null; onTrial: boolean; daysLeftInTrial: number | null; conversationsLimit: number; conversationsUsed: number; documentsLimit: number; documentsUsed: number; teamMembers: number; features: string[]; }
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

type BillingSection = 'current' | 'plans' | 'usage' | 'pending' | 'tickets';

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
  const workspaceName = tenant?.name || 'Conversation Engine';
  const [currentSub, setCurrentSub] = useState<CurrentSubscription | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [usage, setUsage] = useState<UsageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  // Per-section load errors: one failed request must not blank the page
  // or masquerade as empty data (no subscription / no tickets / …).
  const [sectionErrors, setSectionErrors] = useState<Partial<Record<BillingSection, string>>>({});
  const [serverCheckoutConfigured, setServerCheckoutConfigured] = useState<boolean | null>(null);
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>('month');
  const [pendingRequest, setPendingRequest] = useState<PendingRequest | null>(null);
  const [requestingPlan, setRequestingPlan] = useState<string | null>(null);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const checkoutConfigured = isWhopConfigured() || serverCheckoutConfigured === true;

  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [sendingSupport, setSendingSupport] = useState(false);
  const [supportTickets, setSupportTickets] = useState<{ id: string; subject: string; status: string; created_at: string; updated_at: string }[]>([]);

  const loadData = useCallback(async () => {
    // Skeleton only on first load; retries/refresh keep sections visible
    // and report failures per section instead of blanking the page.
    const [currentRes, plansRes, usageRes, pendingRes, ticketsRes] = await Promise.allSettled([
      apiClient.get<CurrentSubscription>('/billing/current'),
      apiClient.get<{ plans: Plan[]; checkoutConfigured?: boolean }>('/billing/plans'),
      apiClient.get<{ usage: UsageRecord[] }>('/billing/usage'),
      apiClient.get<{ request: PendingRequest | null }>('/billing/requests/pending'),
      apiClient.get<{ tickets: any[] }>('/support/tickets?status=all'),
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
    if (usageRes.status === 'fulfilled') setUsage(usageRes.value.usage || []);
    else fail('usage', usageRes, 'Failed to load usage history');
    if (pendingRes.status === 'fulfilled') setPendingRequest(pendingRes.value.request);
    else fail('pending', pendingRes, 'Failed to check for a pending plan request');
    if (ticketsRes.status === 'fulfilled') setSupportTickets(ticketsRes.value.tickets || []);
    else fail('tickets', ticketsRes, 'Failed to load your support messages');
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
  // The static hosted link is only a fallback when checkout is not configured.
  const handleUpgrade = async (plan: Plan) => {
    setCheckoutPlan(plan.id);
    try {
      const res = await apiClient.post<{ url?: string }>('/billing/checkout', { plan: plan.id, interval: billingPeriod });
      // Server URL is authoritative — no static fallback on a bad reply.
      if (!openWhopCheckout(plan.id, billingPeriod, res?.url, { allowEnvFallback: false })) {
        setCheckoutPlan(null);
        addToast('Checkout returned an invalid link. Please try again shortly.', 'error');
      }
    } catch (err: any) {
      const notConfigured = err?.code === 'checkout_not_configured' || err?.checkoutConfigured === false;
      if (notConfigured) {
        // Only an explicitly unconfigured checkout may use the static
        // hosted link, then the owner-reviewed plan request.
        const staticUrl = (billingPeriod === 'year' ? plan.whopCheckoutUrls?.yearly : plan.whopCheckoutUrls?.monthly) || '';
        if (openWhopCheckout(plan.id, billingPeriod, staticUrl)) return;
        setCheckoutPlan(null);
        addToast('Online checkout is not configured yet — submit a plan request and the owner will activate it after review.', 'info');
        return;
      }
      // Permission refusals, provider failures and network errors must
      // not fall through to a static purchase link.
      setCheckoutPlan(null);
      addToast(
        err?.status === 403
          ? 'Your role cannot change billing. Ask the workspace owner.'
          : err?.message || 'Checkout is temporarily unavailable. Please try again shortly.',
        'error',
      );
    }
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
    if (sub.onTrial) return `${sub.daysLeftInTrial ?? 0} days left in trial`;
    if (sub.status === 'cancelled') return 'Cancelled';
    if (sub.status === 'past_due') return 'Past due';
    return 'Active';
  };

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
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map(i => <div key={i} className="h-36 rounded-2xl border border-hairline bg-surface" />)}
          </div>
          <div className="h-48 rounded-3xl border border-hairline bg-surface" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
          sub={`Your autonomous AI sales agent for ${workspaceName} — plan, usage and billing in one place`}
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
          <div className="rounded-2xl border border-amber-500/20 bg-amber-300/10 p-6">
            <div className="flex items-center gap-3 mb-4">
              <Clock className="size-5 shrink-0 text-amber-500" />
              <div className="text-sm">
                <span className="font-semibold">Pending plan request</span> — your request for the <span className="font-semibold">{pendingRequest.plan}</span> plan ({normalizePeriod(pendingRequest.billingPeriod) === 'year' ? 'yearly' : 'monthly'}) is being reviewed.
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              No payment is due yet. Once the owner approves the request, your plan activates
              automatically — you will see it reflected here. Questions? Use Contact Support below.
            </p>
            <button onClick={() => setPendingRequest(null)} className="mt-3 text-xs font-medium text-muted-foreground hover:text-foreground">Dismiss</button>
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
              <StatCard icon={<FileText className="size-4" />} label="Documents used" value={`${currentSub.documentsUsed.toLocaleString()} / ${currentSub.documentsLimit.toLocaleString()}`} hint="Across all knowledge bases" />
            </div>

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold tracking-tight">Usage this month</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold"><Zap className="size-3.5 text-primary" /> {currentSub.planName} plan</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">{statusLabel(currentSub)}</span>
                </div>
              </div>
              <p className="mt-6 text-xs uppercase tracking-wider text-muted-foreground">Conversations</p>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-2">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(usagePercent(currentSub.conversationsUsed, currentSub.conversationsLimit), 100)}%` }} />
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{currentSub.conversationsUsed.toLocaleString()} / {currentSub.conversationsLimit.toLocaleString()} conversations this month</p>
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
            title="No active subscription"
            body="Subscribe to a plan to continue using the service."
            actions={<DashButton onClick={() => navigate('/dashboard/onboarding')}>View plans</DashButton>}
          />
        )}

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold tracking-tight">Plans</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Scale your digital sales employee as conversation volume grows.
                    {checkoutConfigured
                      ? ' Upgrades activate after secure Whop checkout.'
                      : serverCheckoutConfigured === false
                        ? ' Online checkout is not configured yet — submit a plan request and the owner will review and activate it.'
                        : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1 rounded-full border border-hairline bg-surface-2 p-1">
                  <button
                    type="button"
                    onClick={() => setBillingPeriod('month')}
                    className={cn('rounded-full px-4 py-1.5 text-sm font-semibold transition', billingPeriod === 'month' ? 'bg-primary text-white shadow' : 'text-muted-foreground hover:text-foreground')}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingPeriod('year')}
                    className={cn('rounded-full px-4 py-1.5 text-sm font-semibold transition', billingPeriod === 'year' ? 'bg-primary text-white shadow' : 'text-muted-foreground hover:text-foreground')}
                  >
                    Yearly <span className="text-emerald-500">−20%</span>
                  </button>
                </div>
              </div>
              {sectionErrors.plans && (
                <div className="mt-4">
                  <SectionError title="Couldn't load plans" message={sectionErrors.plans} onRetry={loadData} />
                </div>
              )}
              {!sectionErrors.plans && displayPlans.length === 0 && (
                <p className="mt-6 text-sm text-muted-foreground">No plans are available right now.</p>
              )}
              <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {displayPlans.map(plan => {
                  const isCurrent = plan.id === currentSub?.planId;
                  const isRequested = pendingRequest?.plan === plan.id && normalizePeriod(pendingRequest.billingPeriod) === billingPeriod;
                  return (
                    <div key={plan.id} className={cn('flex flex-col rounded-3xl border p-6 transition', isCurrent ? 'border-primary shadow-glow' : 'border-hairline')}>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display text-base font-bold">{plan.name}</h3>
                        {isCurrent ? (
                          <span className="inline-flex items-center rounded-full bg-ember-soft px-2.5 py-0.5 text-[11px] font-semibold">Current</span>
                        ) : isRequested ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-600"><Clock className="size-3" /> Pending</span>
                        ) : plan.trialDays && plan.price > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600"><Check className="size-3" /> {plan.trialDays}-day trial</span>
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
                          <DashButton variant="primary" className="pointer-events-none w-full opacity-60">Current plan</DashButton>
                        ) : isRequested ? (
                          <DashButton variant="ghost" className="pointer-events-none w-full opacity-60">Request pending</DashButton>
                        ) : plan.price === 0 ? (
                          <DashButton variant="ghost" className="w-full" disabled>Free plan</DashButton>
                        ) : (checkoutConfigured || (billingPeriod === 'year' ? plan.whopCheckoutUrls?.yearly : plan.whopCheckoutUrls?.monthly)) ? (
                          <DashButton
                            variant="primary"
                            className="w-full"
                            onClick={() => handleUpgrade(plan)}
                            disabled={checkoutPlan === plan.id}
                          >
                            {checkoutPlan === plan.id ? 'Opening checkout…' : `Upgrade to ${plan.name}`}
                          </DashButton>
                        ) : (
                          <DashButton
                            variant="primary"
                            className="w-full"
                            onClick={() => handleRequestPlan(plan)}
                            disabled={requestingPlan === plan.id}
                          >
                            {requestingPlan === plan.id ? 'Sending request…' : 'Request Plan'}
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
                  <p className="mt-4 text-sm text-muted-foreground">No usage history yet.</p>
                ) : (
                <div className="mt-4 overflow-x-auto rounded-2xl border border-hairline">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-hairline">
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Date</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Conversations</th>
                        <th className="hidden px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground sm:table-cell">Messages</th>
                        <th className="hidden px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground md:table-cell">Uploads</th>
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
                </div>
                )}
            </Panel>

            <div id="support"><Panel>
              <div className="flex items-center gap-3 mb-4">
                <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10"><Inbox className="size-4 text-primary" /></div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight">Contact Support</h2>
                  <p className="text-sm text-muted-foreground">Need help? Send us a message and we'll get back to you.</p>
                </div>
              </div>
              <div className="space-y-3">
                <input
                  value={supportSubject}
                  onChange={e => setSupportSubject(e.target.value)}
                  placeholder="Subject (e.g. billing issue, feature request)"
                  className="w-full rounded-xl border border-hairline bg-surface-2 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <textarea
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
              {supportTickets.length > 0 && (
                <div className="mt-6">
                  <h3 className="text-sm font-semibold text-muted-foreground mb-3">Your messages</h3>
                  <div className="space-y-2">
                    {supportTickets.map(t => (
                      <div key={t.id} className="flex items-center justify-between rounded-xl border border-hairline bg-surface-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">{t.subject}</p>
                          <p className="text-xs text-muted-foreground">{new Date(t.created_at).toLocaleString()}</p>
                        </div>
                        <span className={cn('ml-3 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase', t.status === 'open' ? 'bg-warning-300/20 text-warning-300' : t.status === 'replied' ? 'bg-info-300/20 text-info-300' : 'bg-surface text-muted-foreground')}>{t.status}</span>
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
