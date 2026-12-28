import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// Security P1 batch 11 (2026-12-21 18:32 PKT), LOCAL synthetic only.
// Residual named by security10: the order-feed limiter keyed on
// `req.tenantId` but mounted BEFORE serverToServerAuth, so the tenant
// part was always empty — effectively IP-only. A holder of one
// tenant's write API key (or a compromised key) rotating source IPs
// therefore had no per-tenant ingest cap at all: each new IP got a
// fresh 300/min bucket and could flood order_events / the funnel
// cache invalidation path unbounded. Fix: keep the pre-auth IP
// limiter (unauthenticated flood still bounded before auth DB
// lookups, same 300/min), key it on IP only, and add a post-auth
// per-tenant limiter (same 300/min) once the verified credential
// has set req.tenantId — the same two-bucket pattern chat and
// widget-handoff already use.

const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
const mountStart = src.indexOf("app.use('/api/analytics/order-events'");
const mount = src.slice(mountStart, src.indexOf('createOrderFeedRoutes(db));', mountStart));

describe('security11: order-feed limiter tenant key is post-auth', () => {
  it('pre-auth limiter keys on IP only (no empty tenant part)', () => {
    expect(mountStart).toBeGreaterThan(-1);
    const authAt = mount.indexOf('serverToServerAuth(');
    expect(authAt).toBeGreaterThan(-1);
    const preAuth = mount.slice(0, authAt);
    expect(preAuth).toContain('createRateLimit({');
    expect(preAuth).not.toContain('req.tenantId');
    expect(preAuth).toMatch(/keyFn: \(req\) => `order-feed-ip:\$\{req\.ip \|\| 'unknown'\}`/);
  });

  it('post-auth per-tenant limiter caps one tenant across rotating IPs', () => {
    const authAt = mount.indexOf('serverToServerAuth(');
    const tenantKeyAt = mount.indexOf('order-feed-tenant:');
    expect(tenantKeyAt).toBeGreaterThan(authAt);
    // Tenant-only key: IP rotation must not mint a fresh bucket.
    expect(mount).toMatch(/keyFn: \(req\) => `order-feed-tenant:\$\{req\.tenantId \|\| 'unknown'\}`/);
    // Mounted after the tenant guard, before the routes.
    expect(tenantKeyAt).toBeGreaterThan(mount.indexOf('tenantGuard'));
  });

  it('both budgets stay 300/min (no legit store throttled harder)', () => {
    const budgets = [...mount.matchAll(/createRateLimit\(\{\s*windowMs: 60_000,\s*max: (\d+)/g)];
    expect(budgets.map((b) => b[1])).toEqual(['300', '300']);
  });

  it('class guard: no index.ts limiter reads req.tenantId before an auth middleware in its mount', () => {
    const statements = src.split('app.use(').slice(1);
    for (const stmt of statements) {
      const keyAt = stmt.search(/keyFn:[^\n]*req\.tenantId/);
      if (keyAt === -1) continue;
      const before = stmt.slice(0, keyAt);
      expect(
        /Auth\(|auth,|tenantGuard/.test(before),
        `tenant-keyed limiter before auth in mount: ${stmt.slice(0, 80)}`,
      ).toBe(true);
    }
  });

  it('control: visitor-behavior tenant key stays after publicChatAuth', () => {
    // lat0032: this guard searched the mount for the literal
    // 'visitor-behavior:' key prefix, which lives in
    // routes/visitor-behavior.ts, never in index.ts — it failed on
    // the base tree too (-1 > 32). Assert the real invariant: both
    // behavior limiters mount after publicChatAuth has set
    // req.tenantId, before the ingest routes.
    const behaviorAt = src.indexOf("app.use('/api/widget/behavior'");
    const stmt = src.slice(behaviorAt, src.indexOf('createVisitorBehaviorIngestRoutes(', behaviorAt));
    expect(stmt.indexOf('visitorBehaviorTenantLimiter')).toBeGreaterThan(stmt.indexOf('publicChatAuth('));
    expect(stmt.indexOf('visitorBehaviorIpLimiter')).toBeGreaterThan(stmt.indexOf('publicChatAuth('));
  });
});
