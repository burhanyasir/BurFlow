import { describe, it, expect, vi } from 'vitest';
import { createQuotaGuard } from '../middleware/quota-guard';
import { isQuotaExemptDemoTenant } from '../middleware/auth';

// Live 2026-12-26 10:53 PKT: ELEC/DENT/REST demo tenants quota-dead
// (free 100/mo, used 101-102) — every visitor got raw HTTP 429
// CONVERSATION_QUOTA_EXCEEDED. The six demo tenants are ordinary
// tenant rows (demo-*-test-* slugs); slug shape is customer-creatable
// (slugify(name)+id suffix), so it must NEVER confer exemption. The
// only trustworthy demo flag is the hardcoded DEMO_TENANT_IDS set,
// gated by the same demo-seed env rule that decides whether those
// tenants may serve at all.

function runGuard(opts: Parameters<typeof createQuotaGuard>[0], req: any) {
  const guard = createQuotaGuard({ countCacheTtlMs: 0, ...opts });
  const res: any = {
    statusCode: 0,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  const next = vi.fn();
  (guard as any)(req, res, next);
  return { res, next };
}

const atLimit = {
  getCurrentMonthConversations: () => 102,
  getPlan: () => 'free',
  getConversationLimit: () => 100,
};

describe('quota1153 demo quota', () => {
  it('non-demo free tenant at limit still 429s with graceful message', () => {
    const { res, next } = runGuard(
      { ...atLimit, isQuotaExemptTenant: (id: string) => isQuotaExemptDemoTenant(id, undefined, { ALLOW_DEMO_SEED: 'true' } as any) },
      { method: 'POST', tenantId: 'demo-voltedge-test-electronics-store-1a78b6', body: {}, query: {}, headers: {} },
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('CONVERSATION_QUOTA_EXCEEDED');
    // Visitor-facing copy: no internal billing/owner instruction.
    expect(res.body.message).not.toMatch(/account owner|upgrade the plan/i);
    expect(res.body.response).toBe(res.body.message);
  });

  it('hardcoded demo tenant is exempt when demo seed allowed', () => {
    const { res, next } = runGuard(
      { ...atLimit, isQuotaExemptTenant: (id: string, req: any) => isQuotaExemptDemoTenant(id, req.tenant, { ALLOW_DEMO_SEED: 'true' } as any) },
      { method: 'POST', tenantId: 'demo-dental', tenant: { id: 'demo-dental', slug: 'demo-dental' }, body: {}, query: {}, headers: {} },
    );
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
  });

  it('hardcoded demo tenant is NOT exempt when demo seed not allowed (prod default)', () => {
    expect(isQuotaExemptDemoTenant('demo-dental', { id: 'demo-dental', slug: 'demo-dental' }, { NODE_ENV: 'production' } as any)).toBe(false);
    expect(isQuotaExemptDemoTenant('burflow-saas', undefined, {} as any)).toBe(false);
  });

  it('demo slug shape alone never exempts (customer-creatable)', () => {
    for (const slug of [
      'demo-modehaus-test-fashion-store-12a889',
      'demo-voltedge-test-electronics-store-1a78b6',
      'demo-casaliving-test-furniture-store-837bf7',
      'demo-brightpath-test-dental-clinic-9a01e0',
      'demo-northpeak-test-consulting-37874b',
      'demo-olivetable-test-restaurant-1ecd40',
      'demo-anything-test-store-abc123',
    ]) {
      expect(isQuotaExemptDemoTenant(slug, { id: slug, slug }, { ALLOW_DEMO_SEED: 'true' } as any)).toBe(false);
    }
  });

  it('visitor/widget input cannot set the exemption', () => {
    const { res, next } = runGuard(
      { ...atLimit, isQuotaExemptTenant: (id: string, req: any) => isQuotaExemptDemoTenant(id, req.tenant, { ALLOW_DEMO_SEED: 'true' } as any) },
      {
        method: 'POST',
        tenantId: 'customer-store-abc123',
        tenant: { id: 'customer-store-abc123', slug: 'customer-store-abc123' },
        body: { isDemo: true, demo: true, quotaExempt: true, tenantId: 'demo-dental' },
        query: { isDemo: 'true', demo: '1' },
        headers: { 'x-demo': 'true', 'x-tenant-id': 'demo-dental' },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
  });

  it('guard without exemption wiring keeps exact old behaviour', () => {
    const { res, next } = runGuard({ ...atLimit }, { method: 'POST', tenantId: 'demo-dental', body: {}, query: {}, headers: {} });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
  });

  it('exempt tenant never pays subscription/count reads', () => {
    const getCurrentMonthConversations = vi.fn(() => 9999);
    const getSubscription = vi.fn(() => null);
    const { next } = runGuard(
      { getCurrentMonthConversations, getSubscription, isQuotaExemptTenant: () => true },
      { method: 'POST', tenantId: 'demo-dental', body: {}, query: {}, headers: {} },
    );
    expect(next).toHaveBeenCalledOnce();
    expect(getCurrentMonthConversations).not.toHaveBeenCalled();
    expect(getSubscription).not.toHaveBeenCalled();
  });
});
