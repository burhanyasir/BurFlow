import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveHomepageTenant } from '../utils/homepage-tenant';
import { whopCheckoutConfigState, isWhopConfigured, WHOP_TRIAL_DAYS, WHOP_TIERS } from '@conversation-engine/saas-core';
import { parsePlanIntent, signupPathForPlan, postSignupPathForPlan } from '../../../../../frontend/src/lib/plan-intent';

// P0 #12/#13: no invented trial, explicit homepage tenant (fail
// closed), partial Whop config never counts as checkout, and paid
// plan intent survives signup.

describe('homepage tenant resolution fails closed', () => {
  const tenants = [
    { id: 't-real', slug: 'burflow-1e3aad' },
    { id: 'burflow-saas', slug: 'burflow-saas' },
  ];
  const lookup = {
    findById: (id: string) => tenants.find((t) => t.id === id) ?? null,
    findBySlug: (slug: string) => tenants.find((t) => t.slug === slug) ?? null,
  };

  it('unset config resolves to nothing (no guessing)', () => {
    expect(resolveHomepageTenant(undefined, lookup)).toEqual({ ok: false, reason: 'not_configured' });
    expect(resolveHomepageTenant('  ', lookup)).toEqual({ ok: false, reason: 'not_configured' });
  });

  it('demo or malformed config is invalid, never a fallback tenant', () => {
    expect(resolveHomepageTenant('burflow-saas', lookup).ok).toBe(false);
    expect(resolveHomepageTenant('demo-tenant', lookup).ok).toBe(false);
    expect(resolveHomepageTenant('https://evil.example/x', lookup)).toEqual({ ok: false, reason: 'invalid_config' });
    expect(resolveHomepageTenant('../etc', lookup).ok).toBe(false);
  });

  it('unknown configured tenant is not found', () => {
    expect(resolveHomepageTenant('no-such-tenant', lookup)).toEqual({ ok: false, reason: 'not_found' });
    expect(resolveHomepageTenant('burflow-1e3aad', null)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('explicit real tenant by slug or id resolves', () => {
    expect(resolveHomepageTenant('burflow-1e3aad', lookup)).toEqual({ ok: true, tenantId: 'burflow-1e3aad' });
    expect(resolveHomepageTenant('t-real', lookup)).toEqual({ ok: true, tenantId: 'burflow-1e3aad' });
  });
});

describe('whop checkout config state', () => {
  const KEYS = [
    'WHOP_API_KEY', 'WHOP_ACCOUNT_ID',
    'WHOP_PLAN_STARTER_MONTHLY', 'WHOP_VARIANT_STARTER_MONTHLY', 'WHOP_CHECKOUT_STARTER_MONTHLY',
  ];
  const starter = WHOP_TIERS.find((t) => t.id === 'starter')!;
  let savedUrls: [string, string];
  let savedPlanIds: [string, string];

  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
    savedUrls = [starter.monthly.checkoutUrl, starter.yearly.checkoutUrl];
    savedPlanIds = [starter.monthly.whopPlanId, starter.yearly.whopPlanId];
    starter.monthly.checkoutUrl = '';
    starter.monthly.whopPlanId = '';
  });
  afterEach(() => {
    for (const k of KEYS) delete process.env[k];
    [starter.monthly.checkoutUrl, starter.yearly.checkoutUrl] = savedUrls;
    [starter.monthly.whopPlanId, starter.yearly.whopPlanId] = savedPlanIds;
  });

  it('no config at all is none (plan-request fallback)', () => {
    expect(whopCheckoutConfigState('starter', 'month')).toBe('none');
  });

  it('static link alone is partial, never configured checkout', () => {
    starter.monthly.checkoutUrl = 'https://whop.com/checkout/plan_static';
    expect(whopCheckoutConfigState('starter', 'month')).toBe('partial');
    expect(isWhopConfigured()).toBe(false);
  });

  it('api key without account/variant is partial', () => {
    process.env.WHOP_API_KEY = 'test-key';
    expect(whopCheckoutConfigState('starter', 'month')).toBe('partial');
  });

  it('api key + account without variant is partial', () => {
    process.env.WHOP_API_KEY = 'test-key';
    process.env.WHOP_ACCOUNT_ID = 'test-account';
    expect(whopCheckoutConfigState('starter', 'month')).toBe('partial');
  });

  it('api key + account + variant is bound', () => {
    process.env.WHOP_API_KEY = 'test-key';
    process.env.WHOP_ACCOUNT_ID = 'test-account';
    process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_monthly';
    expect(whopCheckoutConfigState('starter', 'month')).toBe('bound');
    expect(isWhopConfigured()).toBe(true);
  });

  it('no trial is advertised by the catalog', () => {
    expect(WHOP_TRIAL_DAYS).toBe(0);
    for (const t of WHOP_TIERS) {
      expect(t.monthly.trialDays).toBe(0);
      expect(t.yearly.trialDays).toBe(0);
    }
  });
});

describe('paid plan intent through signup', () => {
  it('valid paid plans and intervals parse', () => {
    expect(parsePlanIntent('pro', 'year')).toEqual({ plan: 'pro', interval: 'year' });
    expect(parsePlanIntent('starter', 'annual')).toEqual({ plan: 'starter', interval: 'year' });
    expect(parsePlanIntent('advanced', null)).toEqual({ plan: 'advanced', interval: 'month' });
  });

  it('free, unknown or injected plans are dropped', () => {
    expect(parsePlanIntent('free', 'month')).toBeNull();
    expect(parsePlanIntent('enterprise', 'month')).toBeNull();
    expect(parsePlanIntent('../../admin', 'month')).toBeNull();
    expect(parsePlanIntent(null, 'year')).toBeNull();
  });

  it('signup and post-signup paths preserve the choice', () => {
    const intent = parsePlanIntent('pro', 'year')!;
    expect(signupPathForPlan(intent)).toBe('/signup?plan=pro&interval=year');
    expect(postSignupPathForPlan(intent)).toBe('/dashboard/billing?plan=pro&interval=year');
  });
});
