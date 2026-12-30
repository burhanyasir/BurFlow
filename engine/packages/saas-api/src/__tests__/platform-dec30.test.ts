import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { requireAllowedOrigin, invalidateWidgetAuthCache } from '../middleware/auth';
import { createQuotaGuard } from '../middleware/quota-guard';
import { shouldAlertSpend } from '../utils/spend-alert';
import { recordStageTiming, stageTimingStats, resetStageTimings } from '../utils/stage-timing';

const TENANT = { id: 'tenant-123', slug: 'acme-store', subscriptionStatus: 'active' };
const tenantRepo = {
  findById: (id: string) => (id === TENANT.id ? TENANT : null),
  findBySlug: (s: string) => (s === TENANT.slug ? TENANT : null),
} as any;

function runMw(mw: any, origin?: string) {
  const headers: Record<string, string> = origin ? { origin } : {};
  const req: any = { method: 'POST', path: '/chat', url: '/chat', query: {}, body: {}, tenantId: TENANT.id, headers, get: (n: string) => headers[n.toLowerCase()] };
  let status = 200; let body: any = null; let nextCalled = false;
  const res: any = { status(c: number) { status = c; return res; }, json(p: any) { body = p; return res; }, setHeader() {} };
  mw(req, res, () => { nextCalled = true; });
  return { status, body, nextCalled };
}

describe('platform-dec30 legacy allowlist flagged deny (37)', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });
  afterEach(() => { delete process.env.WIDGET_LEGACY_ALLOWLIST_MODE; });

  it('default (log) still allows legacy tenant — live tenants unbroken', () => {
    const mw = requireAllowedOrigin({ get: () => ({ allowedDomains: [] }) } as any, tenantRepo);
    expect(runMw(mw, 'https://anywhere.example').nextCalled).toBe(true);
  });

  it('deny mode refuses legacy tenant with coded 403', () => {
    process.env.WIDGET_LEGACY_ALLOWLIST_MODE = 'deny';
    const mw = requireAllowedOrigin({ get: () => ({ allowedDomains: [] }) } as any, tenantRepo);
    const r = runMw(mw, 'https://anywhere.example');
    expect(r.nextCalled).toBe(false);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('ALLOWLIST_NOT_CONFIGURED');
  });

  it('deny mode still allows configured allowlist match', () => {
    process.env.WIDGET_LEGACY_ALLOWLIST_MODE = 'deny';
    const mw = requireAllowedOrigin({ get: () => ({ allowedDomains: ['shop.example.com'] }) } as any, tenantRepo);
    expect(runMw(mw, 'https://shop.example.com').nextCalled).toBe(true);
    expect(runMw(mw, 'https://evil.example').status).toBe(403);
  });
});

describe('platform-dec30 demo daily cap (29)', () => {
  it('exempt demo tenant hits separate daily cap with coded 429', () => {
    const guard = createQuotaGuard({
      getCurrentMonthConversations: () => 9999,
      isQuotaExemptTenant: () => true,
      demoDailyCap: 2,
    } as any);
    const run = () => {
      const res: any = { statusCode: 0, body: undefined, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
      const next = vi.fn();
      (guard as any)({ method: 'POST', tenantId: 'demo-dental', headers: {} }, res, next);
      return { res, next };
    };
    expect(run().next).toHaveBeenCalledOnce();
    expect(run().next).toHaveBeenCalledOnce();
    const third = run();
    expect(third.next).not.toHaveBeenCalled();
    expect(third.res.statusCode).toBe(429);
    expect(third.res.body.code).toBe('DEMO_DAILY_CAP_REACHED');
    expect(third.res.body.response).toBe(third.res.body.message);
  });
});

describe('platform-dec30 spend alert + stage timing (13/14)', () => {
  it('alerts once per tenant-period at >=80% of cap, not below, not twice', () => {
    expect(shouldAlertSpend('t-a', '2026-12', 79, 100)).toBe(false);
    expect(shouldAlertSpend('t-a', '2026-12', 80, 100)).toBe(true);
    expect(shouldAlertSpend('t-a', '2026-12', 90, 100)).toBe(false);
    expect(shouldAlertSpend('t-a', '2027-01', 85, 100)).toBe(true);
    expect(shouldAlertSpend('t-b', '2026-12', 0, 0)).toBe(false);
  });

  it('stage timing aggregates counts/p95 without tenant data', () => {
    resetStageTimings();
    recordStageTiming('pre_brain', 100);
    recordStageTiming('pre_brain', 300);
    recordStageTiming('brain', 9000);
    const stats = stageTimingStats();
    expect(stats.pre_brain.count).toBe(2);
    expect(stats.pre_brain.maxMs).toBe(300);
    expect(stats.brain.p95Ms).toBe(9000);
    expect(JSON.stringify(stats)).not.toMatch(/tenant/);
  });
});

describe('platform-dec30 copy honesty (34/35)', () => {
  const root = join(__dirname, '..', '..', '..', '..', '..');
  it('landing claims 26 languages, not 40+', () => {
    for (const f of ['frontend/src/components/landing/Hero.tsx', 'frontend/src/components/landing/ChatWidgetDemo.tsx']) {
      const src = readFileSync(join(root, f), 'utf8');
      expect(src).not.toContain('40+ languages');
      expect(src).toContain('26 languages');
    }
  });
  it('cookie policy discloses cookieless analytics honestly', () => {
    const src = readFileSync(join(root, 'frontend/src/pages/legal/CookiesPage.tsx'), 'utf8');
    expect(src).not.toContain('similar trackers on this site');
    expect(src.toLowerCase()).toContain('cookieless');
  });
});
