import { describe, it, expect, vi } from 'vitest';
import { createQuotaGuard } from '../middleware/quota-guard';
import { requireTenant, invalidateTenantCache } from '../middleware/tenant';
import { rankChunks, getRankChunksCacheStats } from '../utils/knowledge-indexing';

// Load P1-1/P1-3 (2026-12-19 hunt): GET history/events polls paid the
// quota guard's 2 sync DB ops, requireTenant re-read the tenant row on
// every request, and BM25 re-tokenized the whole corpus per question.

function mockRes() {
  const res: any = { statusCode: 200, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; return res; };
  return res;
}

describe('quota guard load behaviour', () => {
  it('skips DB work entirely for GET polls (history/events)', () => {
    const getSub = vi.fn(() => null);
    const getUsed = vi.fn(() => 9999);
    const guard = createQuotaGuard({
      getSubscription: getSub as any,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
    });
    const next = vi.fn();
    guard({ method: 'GET', tenantId: 't1' } as any, mockRes(), next);
    expect(next).toHaveBeenCalled();
    expect(getSub).not.toHaveBeenCalled();
    expect(getUsed).not.toHaveBeenCalled();
  });

  it('still blocks POST chat turns at the limit', () => {
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: () => 10,
      getConversationLimit: () => 10,
    });
    const res = mockRes();
    const next = vi.fn();
    guard({ method: 'POST', tenantId: 't1' } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
  });
});

describe('requireTenant widget-path cache', () => {
  it('reads the tenant row once for repeated widget requests', () => {
    invalidateTenantCache();
    const findById = vi.fn((id: string) => ({ id, ownerId: 'u1' }));
    const mw = requireTenant({ findById } as any, { allowDemoTenants: true });
    for (let i = 0; i < 3; i++) {
      const req: any = { params: {}, query: {}, headers: {}, tenantId: 'tenant-cache-1853' };
      const next = vi.fn();
      mw(req, mockRes(), next);
      expect(next).toHaveBeenCalled();
      expect(req.tenant.id).toBe('tenant-cache-1853');
    }
    expect(findById).toHaveBeenCalledTimes(1);
    invalidateTenantCache();
  });

  it('does not cache a missing tenant (404 stays fresh)', () => {
    invalidateTenantCache();
    const findById = vi.fn(() => null);
    const mw = requireTenant({ findById } as any);
    for (let i = 0; i < 2; i++) {
      const req: any = { params: {}, query: {}, headers: {}, tenantId: 'tenant-missing-1853' };
      const res = mockRes();
      mw(req, res, vi.fn());
      expect(res.statusCode).toBe(404);
    }
    expect(findById).toHaveBeenCalledTimes(2);
  });
});

describe('rankChunks token cache', () => {
  it('reuses tokenization for the same chunk objects and invalidates on mutation', () => {
    const chunks = [
      { content: 'Cooling vest for dogs. Price: A$59.95', title: 'Cooling Vest', sourceUrl: 'https://x.test/products/vest' },
      { content: 'Water fountain for cats with quiet pump', title: 'Fountain', sourceUrl: 'https://x.test/products/fountain' },
    ];
    const before = getRankChunksCacheStats();
    const first = rankChunks('cooling vest price', chunks);
    const mid = getRankChunksCacheStats();
    const second = rankChunks('cooling vest price', chunks);
    const after = getRankChunksCacheStats();
    expect(second.map((r) => r.score)).toEqual(first.map((r) => r.score));
    expect(mid.misses - before.misses).toBe(2);
    expect(after.hits - mid.hits).toBe(2);
    expect(after.misses - mid.misses).toBe(0);

    // Mutating a chunk's content must not serve stale tokens.
    chunks[1].content = 'Zebra blanket zebra blanket';
    const third = rankChunks('zebra blanket', chunks);
    expect(third[0].chunk).toBe(chunks[1]);
    expect(third[0].keywordScore).toBeGreaterThan(0);
  });
});
