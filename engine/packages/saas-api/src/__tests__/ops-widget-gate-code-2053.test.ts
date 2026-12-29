import { describe, it, expect, beforeEach } from 'vitest';
import { requireAllowedOrigin, invalidateWidgetAuthCache } from '../middleware/auth';

// Ops hunt 2053 (2026-12-28): the chat-path origin gate
// (evaluateOrigin) coded WIDGET_PAUSED / ALLOWLIST_NOT_CONFIGURED
// but left a configured-allowlist mismatch (foreign or missing
// Origin) as a bare 403 with no code — unlike routes/widget
// widgetOriginGate, which sends DOMAIN_NOT_ALLOWED. The widget
// reads a bare 403 as an expired token and burns a doomed
// public-token mint + retry before generic "temporarily
// unavailable". Every terminal gate refusal must carry its code.
const TENANT = { id: 'tenant-123', slug: 'acme-store', subscriptionStatus: 'active' };

function runMiddleware(middleware: any, headers: Record<string, string> = {}) {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const req: any = {
    method: 'POST', path: '/api/chat', url: '/api/chat', query: {}, body: {},
    tenantId: TENANT.id, headers: lower,
    get: (name: string) => lower[name.toLowerCase()],
  };
  let status = 200; let body: any = null; let nextCalled = false;
  const res: any = {
    status(code: number) { status = code; return res; },
    json(payload: any) { body = payload; return res; },
    setHeader() {},
  };
  middleware(req, res, () => { nextCalled = true; });
  return { status, body, nextCalled };
}

describe('ops2053 origin gate codes', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });

  const tenantRepo = {
    findById: (id: string) => (id === TENANT.id ? TENANT : null),
    findBySlug: () => TENANT,
    findByOwner: () => [TENANT],
    roleForUser: () => 'owner',
  } as any;
  const config = { get: () => ({ allowedDomains: ['shop.example.com'], allowlistRequired: true }) } as any;

  it('foreign origin is 403 DOMAIN_NOT_ALLOWED (coded terminal)', () => {
    const mw = requireAllowedOrigin(config, tenantRepo);
    const r = runMiddleware(mw, { Origin: 'https://evil.example.net' });
    expect(r.nextCalled).toBe(false);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('DOMAIN_NOT_ALLOWED');
  });

  it('missing origin is 403 DOMAIN_NOT_ALLOWED (coded terminal)', () => {
    const mw = requireAllowedOrigin(config, tenantRepo);
    const r = runMiddleware(mw);
    expect(r.nextCalled).toBe(false);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('DOMAIN_NOT_ALLOWED');
  });

  it('allowed origin still passes (neighbour unchanged)', () => {
    const mw = requireAllowedOrigin(config, tenantRepo);
    expect(runMiddleware(mw, { Origin: 'https://shop.example.com' }).nextCalled).toBe(true);
  });
});
