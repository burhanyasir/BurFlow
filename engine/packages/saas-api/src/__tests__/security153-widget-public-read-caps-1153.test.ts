import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import { createWidgetRoutes } from '../routes/widget';

// security153: POST /verify serves publicWidgetConfig, which applies
// read-time caps (greeting 500, companyName 100, autoOpen boolean-only,
// autoOpenDelay clamped 0-60) because other writers (scanner,
// onboarding, seeds, legacy rows) upsert widget config directly. The
// twin public surfaces skipped parts of that: GET /config and
// GET /config/:tenantId returned autoOpen/autoOpenDelay raw, and
// GET /context returned greeting/companyName raw — a bloated stored
// value was replayed to every unauthenticated visitor (the config
// route needs no token at all; a context token is mintable from the
// public slug in the embed snippet).

const TENANT: any = {
  id: 'tenant-153', slug: 'acme-153', name: 'Acme', subscriptionStatus: 'active',
  settings: { branding: { companyName: 'B'.repeat(5000) } },
};

function widgetTokenFor(tenantId: string): string {
  const payload = {
    tenantId, type: 'widget',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 1800,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', process.env.WIDGET_SECRET as string).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

describe('security153 public widget read-time caps', () => {
  let server: http.Server;
  let port: number;
  let stored: any;
  const savedSecret = process.env.WIDGET_SECRET;

  beforeEach(async () => {
    process.env.WIDGET_SECRET = 'security153-test-secret';
    stored = {
      companyName: 'Acme', allowedDomains: [], greeting: 'G'.repeat(5000),
      autoOpen: { blob: 'x'.repeat(5000) }, autoOpenDelay: 99999,
      businessProfile: {}, starterOptions: [], suggestedActions: [],
    };
    const widgetConfigRepo: any = { get: () => stored };
    const tenantRepo: any = {
      findById: (id: string) => (id === TENANT.id ? TENANT : null),
      findBySlug: (slug: string) => (slug === TENANT.slug ? TENANT : null),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, 'jwt-secret-153', tenantRepo));
    server = app.listen(0);
    port = (server.address() as any).port;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    if (savedSecret === undefined) delete process.env.WIDGET_SECRET;
    else process.env.WIDGET_SECRET = savedSecret;
  });

  function get(path: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('GET /config/:tenantId does not replay raw autoOpen/autoOpenDelay', async () => {
    const res = await get(`/api/widget/config/${TENANT.slug}`);
    expect(res.status).toBe(200);
    expect(res.body.autoOpen).toBeUndefined();
    expect(res.body.autoOpenDelay).toBe(60);
    expect(res.body.greeting).toHaveLength(500);
  });

  it('GET /config (widget token) does not replay raw autoOpen/autoOpenDelay', async () => {
    const res = await get('/api/widget/config', { 'x-widget-token': widgetTokenFor(TENANT.id) });
    expect(res.status).toBe(200);
    expect(res.body.autoOpen).toBeUndefined();
    expect(res.body.autoOpenDelay).toBe(60);
  });

  it('GET /context caps greeting and companyName like /config', async () => {
    const res = await get('/api/widget/context', { 'x-widget-token': widgetTokenFor(TENANT.id) });
    expect(res.status).toBe(200);
    expect(res.body.greeting).toHaveLength(500);
    expect(res.body.companyName).toHaveLength(100);
  });

  it('ordinary stored values pass through unchanged', async () => {
    stored = {
      ...stored, greeting: 'Hi there', autoOpen: true, autoOpenDelay: 5,
    };
    TENANT.settings.branding.companyName = 'Acme Ltd';
    try {
      const cfg = await get(`/api/widget/config/${TENANT.slug}`);
      expect(cfg.body.autoOpen).toBe(true);
      expect(cfg.body.autoOpenDelay).toBe(5);
      expect(cfg.body.greeting).toBe('Hi there');
      const ctx = await get('/api/widget/context', { 'x-widget-token': widgetTokenFor(TENANT.id) });
      expect(ctx.body.greeting).toBe('Hi there');
      expect(ctx.body.companyName).toBe('Acme Ltd');
    } finally {
      TENANT.settings.branding.companyName = 'B'.repeat(5000);
    }
  });
});
