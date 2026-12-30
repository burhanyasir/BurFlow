/**
 * Ops 2353: the three dashboard budget 429s (bulk export, heavy
 * scan, booking deep-scan) were the last bare-{error} refusals —
 * the wait rode only in the Retry-After header while every other
 * refusal (RATE_LIMITED ops2253, EVENT_STREAM_LIMIT ops2353-dec28,
 * CHAT_BUSY) carries code + retryAfterSeconds in the body. The
 * dashboard is cross-origin (Vercel frontend -> Render API), so a
 * client reading the body saw no wait and no code to branch on:
 * generic error, immediate retry into the same closed window.
 * Body now carries a stable code + retryAfterSeconds, header and
 * body agree.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimBulkExport, EXPORT_PER_TENANT_MAX_PER_WINDOW } from '../services/export-budget';
import { claimHeavyScan, HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW } from '../services/heavy-scan-budget';

function fakeRes() {
  const res: any = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: undefined as any,
    setHeader(name: string, value: string) { res.headers[name] = value; },
    status(s: number) { res.statusCode = s; return res; },
    json(b: any) { res.body = b; return res; },
  };
  return res;
}

describe('budget 429 body honesty (ops2353)', () => {
  it('bulk-export 429: coded, retryAfterSeconds in body matches header', () => {
    const req: any = { tenantId: 'ops2353-export-tenant' };
    for (let i = 0; i < EXPORT_PER_TENANT_MAX_PER_WINDOW; i++) {
      expect(claimBulkExport(req, fakeRes())).toBe(true);
    }
    const res = fakeRes();
    expect(claimBulkExport(req, res)).toBe(false);
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('EXPORT_RATE_LIMITED');
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(String(res.body.retryAfterSeconds)).toBe(res.headers['Retry-After']);
  });

  it('heavy-scan 429: coded, retryAfterSeconds in body matches header', () => {
    const req: any = { tenantId: 'ops2353-heavy-tenant' };
    for (let i = 0; i < HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW; i++) {
      expect(claimHeavyScan(req, fakeRes())).toBe(true);
    }
    const res = fakeRes();
    expect(claimHeavyScan(req, res)).toBe(false);
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('HEAVY_SCAN_RATE_LIMITED');
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(String(res.body.retryAfterSeconds)).toBe(res.headers['Retry-After']);
  });

  it('booking deep-scan 429 writer carries the same coded shape', () => {
    // sendDeepScan429 is a router closure (not exported); pin its
    // body shape at the source like the shutdown grep tests do.
    const src = readFileSync(join(__dirname, '..', 'routes', 'leads.ts'), 'utf8');
    const writer = src.slice(src.indexOf('function sendDeepScan429'));
    const body = writer.slice(0, writer.indexOf("router.get('/bookings'"));
    expect(body).toContain("code: 'BOOKING_LOOKUP_RATE_LIMITED'");
    expect(body).toContain('retryAfterSeconds: err.retryAfterSec');
  });
});
