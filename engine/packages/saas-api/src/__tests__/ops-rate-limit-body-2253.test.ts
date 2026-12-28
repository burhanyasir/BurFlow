/**
 * Ops 2253: a rate-limit 429 must carry its wait where a
 * cross-origin widget can read it. Retry-After was header-only and
 * CORS exposed only X-Request-Id, so the embedded widget could not
 * see the wait even if it looked — it retried inside the window
 * and settled on generic unavailable. Body now carries
 * code RATE_LIMITED + retryAfterSeconds (CHAT_BUSY precedent),
 * header and body agree.
 */
import { describe, it, expect } from 'vitest';
import { createRateLimit, signupGlobalRateLimit } from '../middleware/rate-limit';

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

describe('rate-limit 429 body honesty (ops2253)', () => {
  it('createRateLimit 429: coded, retryAfterSeconds in body matches header', () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 1, message: 'Slow down.' });
    const req: any = { ip: '203.0.113.9', headers: {}, body: {} };
    let nexts = 0;
    limiter(req, fakeRes(), () => { nexts++; });
    const res = fakeRes();
    limiter(req, res, () => { nexts++; });
    expect(nexts).toBe(1);
    expect(res.statusCode).toBe(429);
    expect(res.body.error).toBe('Slow down.');
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(String(res.body.retryAfterSeconds)).toBe(res.headers['Retry-After']);
  });

  it('signup global ceiling 429: same coded body shape', () => {
    const req: any = { ip: '203.0.113.10', headers: {}, body: {} };
    let res = fakeRes();
    for (let i = 0; i < 200 && res.statusCode !== 429; i++) {
      res = fakeRes();
      signupGlobalRateLimit(req, res, () => {});
    }
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(String(res.body.retryAfterSeconds)).toBe(res.headers['Retry-After']);
  });
});
