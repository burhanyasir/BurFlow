/**
 * Ops 2153: per-IP rate-limit keys must not be evadable by IPv6
 * address rotation / respelling.
 *
 * Audit: TRUST_PROXY chain itself is correct (render.yaml pins 2 for
 * Vercel rewrite + Render edge; parseTrustProxy + validate-env +
 * health gate all mirror it). But every limiter keyed on the raw
 * req.ip string. A visitor with a routed IPv6 /64 (typical
 * residential/VPS allocation) can rotate the host part per request
 * and get a fresh bucket each time — chat 20/min, login, widget
 * token, global, all of them. The same address in another textual
 * form (expanded vs compressed, upper case, ::ffff:a.b.c.d vs
 * a.b.c.d) also minted a fresh bucket.
 *
 * Fix shape: normalize IP material inside the limiter key centrally
 * in createRateLimit (same class-guard spot as the security7 key
 * bound), so every current and future keyFn inherits it: IPv6 keys
 * on its /64, IPv4-mapped IPv6 keys as the IPv4, IPv4 canonical.
 * Suffixes (tenant, email) must stay distinct.
 */
import { describe, it, expect } from 'vitest';
import express from 'express';
import http from 'http';
import { createRateLimit, loginIpEmailKey, normalizeRateLimitKey } from '../middleware/rate-limit';

/** Run a limiter against fake requests; returns allowed count. */
function allowed(limiter: any, reqs: any[]): number {
  let ok = 0;
  for (const req of reqs) {
    let status = 200;
    const res: any = {
      setHeader: () => {},
      status: (s: number) => { status = s; return res; },
      json: () => res,
    };
    limiter(req, res, () => { ok++; });
    if (status === 429) { /* rejected */ }
  }
  return ok;
}

const ipReq = (ip: string) => ({ ip, headers: {}, body: {} } as any);

describe('IPv6 rate-limit key normalization (ops2153)', () => {
  it('rotating host part inside one /64 shares one bucket', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 3 });
    const reqs = ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2:ffff::99',
      '2001:db8:1:2::4', '2001:db8:1:2::5'].map(ipReq);
    expect(allowed(limiter, reqs)).toBe(3);
  });

  it('a different /64 gets its own bucket', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 2 });
    const reqs = ['2001:db8:1:2::1', '2001:db8:1:2::2',
      '2001:db8:1:3::1', '2001:db8:1:3::2'].map(ipReq);
    expect(allowed(limiter, reqs)).toBe(4);
  });

  it('textual respellings of one address share one bucket', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 2 });
    const reqs = ['2001:0db8:0001:0002:0000:0000:0000:0001',
      '2001:DB8:1:2::1', '2001:db8:1:2::1'].map(ipReq);
    expect(allowed(limiter, reqs)).toBe(2);
  });

  it('IPv4-mapped IPv6 and plain IPv4 share one bucket', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 2 });
    const reqs = ['::ffff:203.0.113.9', '203.0.113.9',
      '0:0:0:0:0:ffff:203.0.113.9'].map(ipReq);
    expect(allowed(limiter, reqs)).toBe(2);
  });

  it('composite keys: tenant suffix stays distinct, IP part normalized', () => {
    const limiter = createRateLimit({
      windowMs: 60_000, max: 2,
      keyFn: (req: any) => `ip-tenant:${req.ip}:${req.tenantId}`,
    });
    const reqs = [
      { ...ipReq('2001:db8:1:2::1'), tenantId: 'tenant-a' },
      { ...ipReq('2001:db8:1:2::2'), tenantId: 'tenant-a' },
      { ...ipReq('2001:db8:1:2::3'), tenantId: 'tenant-a' },
      { ...ipReq('2001:db8:1:2::1'), tenantId: 'tenant-b' },
      { ...ipReq('2001:db8:1:2::2'), tenantId: 'tenant-b' },
    ];
    expect(allowed(limiter, reqs)).toBe(4);
  });

  it('login key: email suffix stays distinct (incl. short hex local part)', () => {
    const limiter = createRateLimit({
      windowMs: 60_000, max: 1, keyFn: loginIpEmailKey,
    });
    const reqs = [
      { ip: '2001:db8:1:2::1', body: { email: 'cafe@example.com' } },
      { ip: '2001:db8:1:2::2', body: { email: 'beef@example.com' } },
      { ip: '2001:db8:1:2::3', body: { email: 'cafe@example.com' } },
    ] as any[];
    expect(allowed(limiter, reqs)).toBe(2);
  });

  it('neighbours unchanged: distinct IPv4, unknown, non-IP keys', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 1 });
    const reqs = ['203.0.113.9', '203.0.113.10', 'unknown'].map(ipReq);
    expect(allowed(limiter, reqs)).toBe(3);
    const tenantLimiter = createRateLimit({
      windowMs: 60_000, max: 1,
      keyFn: (req: any) => `tenant:${req.tenantId}`,
    });
    expect(allowed(tenantLimiter, [
      { tenantId: 'abcd1234-0000-4000-8000-000000000001' },
      { tenantId: 'abcd1234-0000-4000-8000-000000000002' },
    ] as any[])).toBe(2);
  });

  it('key normalization neighbours: mapped+email, leading zeros, zone id', () => {
    expect(normalizeRateLimitKey('login:::ffff:203.0.113.9:cafe@example.com'))
      .toBe(normalizeRateLimitKey('login:203.0.113.9:cafe@example.com'));
    expect(normalizeRateLimitKey('ip-tenant:203.000.113.009:tenant-a'))
      .toBe('ip-tenant:203.0.113.9:tenant-a');
    expect(normalizeRateLimitKey('fe80::1%eth0'))
      .toBe(normalizeRateLimitKey('fe80:0:0:0::99'));
    expect(normalizeRateLimitKey('tenant:burflow-1e3aad')).toBe('tenant:burflow-1e3aad');
    expect(normalizeRateLimitKey('health-probe')).toBe('health-probe');
  });

  it('trust-proxy 2 chain: rotating visitor IPv6 behind Vercel+Render shares bucket', async () => {
    const app = express();
    app.set('trust proxy', 2);
    app.use(createRateLimit({ windowMs: 60_000, max: 2 }));
    app.get('/ping', (_req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const get = (xff: string) => new Promise<number>((resolve, reject) => {
      const r = http.request(
        { hostname: '127.0.0.1', port, path: '/ping', agent: false, headers: { 'x-forwarded-for': xff } },
        (res) => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); },
      );
      r.on('error', reject);
      r.end();
    });
    try {
      // XFF as Render edge forwards it: "<visitor>, <vercel egress>".
      expect(await get('2001:db8:1:2::1, 198.51.100.7')).toBe(200);
      expect(await get('2001:db8:1:2::2, 198.51.100.7')).toBe(200);
      expect(await get('2001:db8:1:2::3, 198.51.100.7')).toBe(429);
      // Different visitor /64, same egress: not throttled by the above.
      expect(await get('2001:db8:9:9::1, 198.51.100.7')).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
