import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SEO } from '../../components/SEO';
import { PageSection } from '../../components/ui/PageSection';
import { PricingCard, type PricingTier } from '../../components/ui/PricingCard';
import { cn } from '../../utils/cn';
import { SITE_URL } from '../../lib/site';
import { storage } from '../../lib/storage';
import { API_BASE } from '../../lib/api-client';
import { publicFetchJson } from '../../lib/public-fetch-core';
import { openWhopCheckout } from '../../lib/whop';
import { parsePlanIntent, signupPathForPlan } from '../../lib/plan-intent';
import { BURFLOW_PLANS, ANNUAL_SAVINGS_PERCENT } from '../../lib/plans';

const TIER_VARIANTS: Record<string, PricingTier['variant']> = {
  free: 'free',
  starter: 'starter',
  pro: 'professional',
  advanced: 'enterprise',
};

function toTier(plan: (typeof BURFLOW_PLANS)[number], annual: boolean, checkoutConfigured: boolean): PricingTier {
  return {
    name: plan.name,
    price: `$${annual ? plan.yearlyPrice : plan.monthlyPrice}`,
    period: annual ? '/ yr' : '/ mo',
    variant: TIER_VARIANTS[plan.id],
    popular: plan.popular,
    features: plan.features,
    cta: plan.id === 'free' ? 'Get Started' : checkoutConfigured ? `Choose ${plan.name}` : `Request ${plan.name}`,
    ctaVariant: plan.id === 'free' ? 'ghost' : plan.id === 'starter' ? 'secondary' : 'primary',
  };
}


export default function PricingPage() {
  const [annual, setAnnual] = useState(false);
  const [requesting, setRequesting] = useState<string | null>(null);
  const [requestResult, setRequestResult] = useState<{ plan: string; message: string } | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  // Tenant-bound checkout is configured server-side only; static
  // purchase links are unbound and never used. Only claim checkout
  // is unavailable once the server confirms it.
  const [serverCheckoutConfigured, setServerCheckoutConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    publicFetchJson<{ checkoutConfigured?: unknown }>(`${API_BASE}/public/billing-config`)
      .then(data => {
        if (!cancelled && data && typeof data.checkoutConfigured === 'boolean') {
          setServerCheckoutConfigured(data.checkoutConfigured);
        }
      })
      .catch(() => { /* unknown — do not claim checkout is unavailable */ });
    return () => { cancelled = true; };
  }, []);
  // Only a server-confirmed configured checkout may present paid
  // plans as purchasable. While it is false (or unknown), paid CTAs
  // are activation requests, not purchases or free trials.
  const checkoutConfigured = serverCheckoutConfigured === true;
  const monthlyTiers: PricingTier[] = BURFLOW_PLANS.map(p => toTier(p, false, checkoutConfigured));
  const annualTiers: PricingTier[] = BURFLOW_PLANS.map(p => toTier(p, true, checkoutConfigured));

  // Whop checkout is hosted; the webhook activates the plan after payment.

  const handleRequestPlan = async (plan: string) => {
    if (plan === 'free') {
      window.location.href = '/signup';
      return;
    }

    if (!storage.getToken()) {
      // Preserve the paid-plan choice through signup instead of
      // discarding it at a bare login page. The new account starts
      // on Free; signup lands on billing for this plan.
      const intent = parsePlanIntent(plan, annual ? 'year' : 'month');
      window.location.href = intent ? signupPathForPlan(intent) : '/signup';
      return;
    }

    setRequesting(plan);
    setRequestError(null);
    setRequestResult(null);

    // Only path: tenant-bound Whop checkout issued by the server.
    // The plan-request fallback below is ONLY for an explicitly
    // unconfigured checkout — a permission refusal, provider failure,
    // partial config or network error must surface, never silently
    // become an unbound purchase or a plan request.
    let checkoutNotConfigured = false;
    try {
      const res = await fetch(`${API_BASE}/billing/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${storage.getToken()}` },
        body: JSON.stringify({ plan, billingPeriod: annual ? 'year' : 'month' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (openWhopCheckout(plan, annual ? 'year' : 'month', data.url, { allowEnvFallback: false })) return;
        setRequestError('Checkout returned an invalid link. Please try again shortly.');
        setRequesting(null);
        return;
      }
      checkoutNotConfigured = data.code === 'checkout_not_configured' || data.checkoutConfigured === false;
      if (!checkoutNotConfigured) {
        setRequestError(
          res.status === 403
            ? 'Your role cannot change billing. Ask the workspace owner.'
            : data.error || 'Checkout is temporarily unavailable. Please try again shortly.',
        );
        setRequesting(null);
        return;
      }
    } catch {
      setRequestError('Network error. Please try again.');
      setRequesting(null);
      return;
    }

    // Fallback when online checkout is not configured: an owner-reviewed
    // plan request (no payment details are collected on this page).
    try {
      const res = await fetch(`${API_BASE}/billing/requests/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${storage.getToken()}`,
        },
        body: JSON.stringify({
          plan,
          billingPeriod: annual ? 'year' : 'month',
        }),
      });

      const data = await res.json();
      if (res.ok) {
        setRequestResult({ plan, message: data.message || 'Plan request submitted! The owner will review it shortly.' });
      } else {
        setRequestError(data.error || 'Failed to submit request');
      }
    } catch {
      setRequestError('Network error. Please try again.');
    } finally {
      setRequesting(null);
    }
  };

  return (
    <>
      <SEO
        title="Pricing | BurFlow"
        description="A digital sales employee that qualifies visitors and captures meeting and demo requests your team confirms, around the clock — priced by conversation volume. Start on the Free plan, no credit card required; paid plans begin with an activation request while online checkout is not configured."
        canonicalPath="/pricing"
        schema={`{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Home","item":"${SITE_URL}"},{"@type":"ListItem","position":2,"name":"Pricing","item":"${SITE_URL}/pricing"}]}`}
      />
      <PageSection
        title="Hire Your Autonomous AI Sales Agent."
        description="Sales intelligence that works every visitor, day and night — scaling as your conversation volume grows. Start on the Free plan; paid plans begin with an activation request while online checkout is not configured."
        size="lg"
        titleAs="h1"
        className="pt-20 md:pt-28 relative z-10"
      >
        {/* Request result / error banner */}
        {requestResult && (
          <div className="mx-auto max-w-xl mb-8 rounded-2xl border border-[var(--color-accent-600)]/30 bg-[var(--color-accent-50)] px-6 py-4 text-center">
            <p className="text-sm font-medium text-[var(--color-accent-700)]">
              ✅ {requestResult.message}
            </p>
            {requestResult.plan && (
              <p className="mt-1 text-xs text-[var(--color-neutral-500)]">
                Plan: <strong>{requestResult.plan}</strong>. Check your dashboard for status.
              </p>
            )}
          </div>
        )}
        {requestError && (
          <div className="mx-auto max-w-xl mb-8 rounded-2xl border border-red-300/30 bg-red-50 px-6 py-4 text-center">
            <p className="text-sm font-medium text-red-700">{requestError}</p>
          </div>
        )}

        {!checkoutConfigured && (
          <p className="mx-auto max-w-xl mb-8 text-center text-sm text-[var(--color-neutral-500)]">
            {serverCheckoutConfigured === false
              ? 'Online checkout is not configured yet — requesting a paid plan sends an activation request for owner review. No payment details are collected here, and a request is not a purchase.'
              : 'Paid plans begin with an activation request for owner review. No payment details are collected here.'}
          </p>
        )}

        <div className="flex items-center justify-center gap-3 mb-12">
          <span id="billing-label-monthly" className={cn('text-sm font-medium transition-colors select-none', !annual ? 'text-[var(--color-neutral-900)]' : 'text-[var(--color-neutral-500)]')}>Monthly Billing</span>
          <button
            type="button"
            role="switch"
            aria-checked={annual}
            aria-label="Toggle between monthly and annual billing"
            aria-labelledby="billing-label-monthly billing-label-annual"
            onClick={() => setAnnual(p => !p)}
            className={cn(
              'relative inline-flex h-7 w-12 items-center rounded-full transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-600)] focus-visible:ring-offset-2',
              annual ? 'bg-[var(--color-accent-600)] shadow-md' : 'bg-[var(--color-neutral-200)]'
            )}
          >
            <span className={cn('inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-300', annual ? 'translate-x-6' : 'translate-x-1')} />
          </button>
          <span id="billing-label-annual" className={cn('text-sm font-medium transition-colors select-none', annual ? 'text-[var(--color-neutral-900)]' : 'text-[var(--color-neutral-500)]')}>
            Annual Billing <span className="text-[var(--color-accent-600)] font-semibold relative">
              (Save {ANNUAL_SAVINGS_PERCENT}%)
              <span className="absolute -inset-0.5 rounded bg-[var(--color-accent-200)]/60 -z-10" aria-hidden="true" />
            </span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 items-stretch">
          {(annual ? annualTiers : monthlyTiers).map((tier, i) => (
            <motion.div
              key={tier.name}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-50px' }}
              transition={{ duration: 0.5, delay: i * 0.1 }}
              className={tier.popular ? 'relative lg:-translate-y-2' : ''}
            >
              {tier.popular && (
                <div className="absolute -inset-px rounded-2xl bg-gradient-to-b from-[var(--color-accent-600)]/20 via-transparent to-transparent pointer-events-none" aria-hidden="true" />
              )}
              <PricingCard
                tier={{
                  ...tier,
                  cta: requesting === (tier.variant === 'free' ? 'free' : tier.name.toLowerCase())
                    ? 'Submitting...'
                    : tier.cta,
                }}
                onCtaClick={handleRequestPlan}
              />
            </motion.div>
          ))}
        </div>
        <p className="mt-10 text-center text-sm text-[var(--color-neutral-500)]">
          Cancellation and refunds are described in our{' '}
          <Link to="/refund" className="underline underline-offset-2 hover:text-[var(--color-neutral-900)]">
            Refund &amp; Cancellation Policy
          </Link>
          .
        </p>
      </PageSection>
    </>
  );
}
