import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync, readFileSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository,
  RefreshTokenRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { createWidgetRoutes } from '../routes/widget';
import { isQuotaExemptDemoTenant } from '../middleware/auth';

/**
 * Team 3Vest+Dashboard 2026-12-30 (local only, sell-ready NAHI).
 *
 * Live PR #246: dashboard "Chat on your website" fails
 * "Couldn't load your chat settings" on every retry, and no
 * Arabic/Urdu/RTL selector is visible. Root cause class: the owner
 * editor loaded its settings through the PUBLIC visitor config
 * surface (POST /widget/token + GET /widget/config), which
 * origin-gates against the tenant's allowedDomains and refuses
 * while paused / allowlist-unconfigured. The dashboard origin is
 * never an allowed store domain, so any tenant who restricted
 * domains (the recommended setup) could never open the editor.
 * The owner surface (GET /widget/owner-config, owner/admin only)
 * must carry the full editable config; the public gate stays
 * exactly as strict for visitors.
 *
 * Locale: config.locale existed in storage + public read, but the
 * save sanitizer rejected it as an unknown field, so no selector
 * could ever persist ar/ur. Auto/empty clears back to visitor
 * language (Settings language fallback still applies server-side).
 *
 * Demo quota: prod ALLOW_DEMO_SEED=false (must stay), so the
 * hardcoded-demo exemption is unreachable and the six real demo
 * tenants quota-die on free plan. Operator-explicit
 * DEMO_QUOTA_EXEMPT_TENANTS (exact id/slug, server env only, slug
 * shape still confers nothing) exempts BurFlow's own demos without
 * re-enabling demo seed; the chat spend cap must honour the same
 * exemption or exempt demos still 429 at the free $10 cap.
 */
describe('vest-dash dec30: owner config load, locale, demo quota', () => {
  const TEST_DB = join(__dirname, '__test_vest_dash_dec30__.db');
  const JWT_SECRET = 'vest-dash-test-secret';
  let db: any;
  let app: express.Express;
  let widgetConfigRepo: WidgetConfigRepository;
  let ownerToken: string;
  let tenantId: string;

  async function request(method: string, path: string, body?: any, token?: string, extraHeaders?: Record<string, string>) {
    const h: Record<string, string> = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
    if (token) h['Authorization'] = `Bearer ${token}`;
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        });
        if (body) r.write(JSON.stringify(body));
        r.end();
      });
    });
  }

  beforeAll(async () => {
    process.env.WIDGET_SECRET = 'vest-dash-widget-secret';
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const refreshTokenRepo = new RefreshTokenRepository(db);
    widgetConfigRepo = new WidgetConfigRepository(db);
    const a = express();
    a.use(express.json({ limit: '10mb' }));
    a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
    a.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo));
    app = a;
    const signup = await request('POST', '/api/auth/signup', {
      email: 'vestdash@test.com', password: 'password123', name: 'Vest Dash', companyName: 'Vest Dash Store',
    });
    expect(signup.status).toBe(201);
    ownerToken = signup.body.token;
    const tokenRes = await request('POST', '/api/widget/token', {}, ownerToken);
    expect(tokenRes.status).toBe(200);
    tenantId = tokenRes.body.tenantId;
    // Live-shaped: domains restricted to the store, greeting/colour set.
    widgetConfigRepo.upsert(tenantId, {
      allowedDomains: ['wagbreeze.store'],
      greeting: 'Hi from the store!',
      launcherText: 'Ask us',
      primaryColor: '#0f6e56',
      position: 'bottom-right',
      starterOptions: ['Where is my order?'],
      autoOpen: false,
      autoOpenDelay: 3,
      notificationEmail: 'owner@secret.example',
    } as any);
  });

  afterAll(() => {
    try { db.close(); } catch {}
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    delete process.env.WIDGET_SECRET;
  });

  it('owner-config returns the full editable config from the dashboard origin', async () => {
    const res = await request('GET', '/api/widget/owner-config', undefined, ownerToken,
      { Origin: 'https://bur-flow.vercel.app' });
    expect(res.status).toBe(200);
    expect(res.body.allowedDomains).toEqual(['wagbreeze.store']);
    expect(res.body.greeting).toBe('Hi from the store!');
    expect(res.body.launcherText).toBe('Ask us');
    expect(res.body.primaryColor).toBe('#0f6e56');
    expect(res.body.position).toBe('bottom-right');
    expect(res.body.starterOptions).toEqual(['Where is my order?']);
    // dash0153: identity rides along so the editor never depends
    // on a separate /tenants read to learn whose config this is.
    expect(res.body.tenantId).toBe(tenantId);
    expect(typeof res.body.tenantSlug).toBe('string');
    expect(res.body.tenantSlug.length).toBeGreaterThan(0);
    // Owner surface must not become a secrets dump.
    expect(res.body).not.toHaveProperty('notificationEmail');
    expect(res.body).not.toHaveProperty('slackWebhookUrl');
    expect(res.body).not.toHaveProperty('customWebhookUrl');
  });

  it('public visitor config stays origin-gated from the dashboard origin (guard)', async () => {
    const tokenRes = await request('POST', '/api/widget/token', {}, ownerToken);
    const res = await request('GET', '/api/widget/config', undefined, undefined,
      { Origin: 'https://bur-flow.vercel.app', 'x-widget-token': tokenRes.body.token });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('DOMAIN_NOT_ALLOWED');
  });

  it('owner-config still loads while the widget is paused', async () => {
    widgetConfigRepo.upsert(tenantId, { widgetPaused: true } as any);
    const res = await request('GET', '/api/widget/owner-config', undefined, ownerToken,
      { Origin: 'https://bur-flow.vercel.app' });
    expect(res.status).toBe(200);
    expect(res.body.widgetPaused).toBe(true);
    expect(res.body.greeting).toBe('Hi from the store!');
    widgetConfigRepo.upsert(tenantId, { widgetPaused: false } as any);
  });

  it('locale ar/ur persists through save and owner-config; auto clears; junk rejected', async () => {
    const save = await request('PATCH', '/api/widget/config', { locale: 'ar' }, ownerToken);
    expect(save.status).toBe(200);
    let res = await request('GET', '/api/widget/owner-config', undefined, ownerToken);
    expect(res.body.locale).toBe('ar');

    const saveUr = await request('PATCH', '/api/widget/config', { locale: 'ur' }, ownerToken);
    expect(saveUr.status).toBe(200);
    res = await request('GET', '/api/widget/owner-config', undefined, ownerToken);
    expect(res.body.locale).toBe('ur');

    const junk = await request('PATCH', '/api/widget/config', { locale: 'xx-rtl' }, ownerToken);
    expect(junk.status).toBe(400);

    const clear = await request('PATCH', '/api/widget/config', { locale: 'auto' }, ownerToken);
    expect(clear.status).toBe(200);
    res = await request('GET', '/api/widget/owner-config', undefined, ownerToken);
    expect(res.body.locale ?? null).toBeNull();
  });

  it('operator env list exempts exact demo tenants in prod without demo seed', () => {
    const env = {
      NODE_ENV: 'production',
      ALLOW_DEMO_SEED: 'false',
      DEMO_QUOTA_EXEMPT_TENANTS: 'demo-voltedge-test-electronics-store-1a78b6, demo-brightpath-test-dental-clinic-9a01e0',
    } as any;
    expect(isQuotaExemptDemoTenant(
      'some-uuid', { id: 'some-uuid', slug: 'demo-voltedge-test-electronics-store-1a78b6' }, env)).toBe(true);
    expect(isQuotaExemptDemoTenant('demo-brightpath-test-dental-clinic-9a01e0', undefined, env)).toBe(true);
    // Unlisted demo-shaped slug still confers nothing.
    expect(isQuotaExemptDemoTenant(
      'demo-anything-test-store-abc123', { id: 'x', slug: 'demo-anything-test-store-abc123' }, env)).toBe(false);
    // No env list: prod behaviour unchanged.
    expect(isQuotaExemptDemoTenant(
      'demo-voltedge-test-electronics-store-1a78b6', undefined,
      { NODE_ENV: 'production', ALLOW_DEMO_SEED: 'false' } as any)).toBe(false);
  });

  it('chat spend cap honours the same demo exemption (wiring)', () => {
    const chat = readFileSync(join(__dirname, '..', 'routes', 'chat.ts'), 'utf8');
    expect(chat).toMatch(/isQuotaExemptDemoTenant/);
    expect(chat).toMatch(/currentCost >= SPEND_CAP_USD && !/);
  });
});
