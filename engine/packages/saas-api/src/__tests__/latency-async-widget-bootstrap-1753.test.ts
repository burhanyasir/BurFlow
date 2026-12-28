import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  TenantRepository,
  UserRepository,
  WidgetConfigRepository,
  createDatabase,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createWidgetRoutes } from '../routes/widget';

/**
 * Hunt 1753 LATENCY: public widget bootstrap (GET /config/:tenantId,
 * POST /verify, GET /context) already read config + company name from
 * the async pool, but branding fallback, hide-branding, the /verify
 * config read and the /context tenant/company reads still hit the sync
 * Atomics.wait bridge on EVERY widget load — one stalled bridge op
 * (watchdog + respawn/retry) froze every concurrent chat.
 *
 * Proof shape: the sync DB is empty, the pool fake holds the only rows.
 * Any sync tenant/config read therefore answers null/empty, so pool
 * branding values in the response can only have come off the pool.
 * Behaviour (values, tenant isolation, error shapes) must not change.
 */

async function request(
  app: express.Express,
  method: string,
  path: string,
  body?: any,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.on('error', reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function fakeAsyncDb(overrides: Partial<AsyncSqlDatabase> = {}): AsyncSqlDatabase {
  return {
    dialect: 'postgres',
    query: async () => [{ '?column?': 1 }],
    get: async () => undefined,
    run: async () => ({ changes: 0 }),
    exec: async () => undefined,
    withTransaction: async (fn) => fn(fakeAsyncDb(overrides)),
    close: async () => undefined,
    ...overrides,
  };
}

const widgetRow = {
  id: 'wc1',
  tenant_id: 'tenant-async',
  theme: 'light',
  position: 'bottom-right',
  primary_color: '#006248',
  accent_color: null,
  logo_url: null,
  avatar_url: null,
  company_name: 'Placeholder Name',
  greeting: 'Assalam-o-Alaikum',
  launcher_text: 'Chat',
  allowed_domains: '[]',
  auto_open: 0,
  auto_open_delay: 0,
  business_profile: null,
  starter_options: null,
  suggested_actions: null,
  custom_css: null,
  notification_email: null,
  slack_webhook_url: null,
  custom_webhook_url: null,
  alert_emails: null,
  notify_threshold: 'all',
  locale: null,
  detected_primary_color: null,
  detected_header_bg: null,
  custom_primary_color: null,
  custom_header_bg: null,
  auto_detect_theme: 0,
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
};

// Advanced plan + white-label hideBranding + Settings branding fallbacks:
// every one of these reaches the public config only through the tenant row.
const tenantRow = {
  id: 'tenant-async',
  name: 'Acme Pets',
  slug: 'acme-pets',
  owner_id: 'u1',
  plan: 'advanced',
  subscription_status: 'active',
  stripe_customer_id: null,
  stripe_subscription_id: null,
  subscription_period_end: null,
  paddle_customer_id: null,
  trial_ends_at: null,
  settings: JSON.stringify({
    language: 'ur',
    branding: {
      companyName: 'Acme Pets Official',
      logoUrl: 'https://cdn.example.com/acme-logo.png',
      secondaryColor: '#112233',
    },
  }),
  parent_tenant_id: null,
  custom_domain: null,
  white_label_branding: JSON.stringify({ hideBranding: true }),
  notification_email: null,
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
};

function poolApp(seenSql: string[] = []) {
  const sync = createDatabase(':memory:');
  const asyncDb = fakeAsyncDb({
    get: async (sql: string) => {
      seenSql.push(sql);
      if (sql.includes('widget_configs')) return widgetRow;
      if (sql.includes('tenants')) return tenantRow;
      return undefined;
    },
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/widget',
    createWidgetRoutes(new WidgetConfigRepository(sync), 'test-secret', new TenantRepository(sync), {
      primaryDb: sync,
      asyncDb,
    }),
  );
  return { app, sync };
}

describe('widget bootstrap — tenant branding reads off the pool (1753)', () => {
  beforeAll(() => {
    process.env.WIDGET_SECRET = 'test-widget-secret-1753';
  });
  afterAll(() => {
    delete process.env.WIDGET_SECRET;
  });

  it('GET /config/:tenantId serves hideBranding + Settings branding from the pool, not the sync bridge', async () => {
    const { app, sync } = poolApp();
    const res = await request(app, 'GET', '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(res.body.hideBranding).toBe(true);
    expect(res.body.logoUrl).toBe('https://cdn.example.com/acme-logo.png');
    expect(res.body.accentColor).toBe('#112233');
    expect(res.body.locale).toBe('ur');
    expect(res.body.companyName).toBe('Acme Pets Official');
    sync.close();
  });

  it('POST /verify serves config + hideBranding + branding from the pool', async () => {
    const { app, sync } = poolApp();
    const mint = await request(app, 'GET', '/api/widget/public-token?tenantId=acme-pets');
    expect(mint.status).toBe(200);
    const res = await request(app, 'POST', '/api/widget/verify', { token: mint.body.token });
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.config.greeting).toBe('Assalam-o-Alaikum');
    expect(res.body.config.hideBranding).toBe(true);
    expect(res.body.config.logoUrl).toBe('https://cdn.example.com/acme-logo.png');
    expect(res.body.config.accentColor).toBe('#112233');
    sync.close();
  });

  it('GET /context serves slug + company name + branding from the pool', async () => {
    const { app, sync } = poolApp();
    const mint = await request(app, 'GET', '/api/widget/public-token?tenantId=acme-pets');
    expect(mint.status).toBe(200);
    const res = await request(app, 'GET', `/api/widget/context?token=${encodeURIComponent(mint.body.token)}`);
    expect(res.status).toBe(200);
    // security19: slug only, never the internal id.
    expect(res.body.tenantId).toBe('acme-pets');
    expect(res.body.companyName).toBe('Acme Pets Official');
    expect(res.body.logoUrl).toBe('https://cdn.example.com/acme-logo.png');
    sync.close();
  });

  it('pool tenant read failure degrades like the sync catch (null tenant), never a sync-bridge retry', async () => {
    const sync = createDatabase(':memory:');
    let tenantReads = 0;
    const asyncDb = fakeAsyncDb({
      get: async (sql: string) => {
        if (sql.includes('widget_configs')) return widgetRow;
        if (sql.includes('tenants')) {
          tenantReads += 1;
          throw new Error('pool down');
        }
        return undefined;
      },
    });
    const app = express();
    app.use(express.json());
    app.use(
      '/api/widget',
      createWidgetRoutes(new WidgetConfigRepository(sync), 'test-secret', new TenantRepository(sync), {
        primaryDb: sync,
        asyncDb,
      }),
    );
    const res = await request(app, 'GET', '/api/widget/config/tenant-async');
    // Same outward shape as a sync resolveTenantRecord catch: config
    // still served, branding/hideBranding fall back to defaults.
    expect(res.status).toBe(200);
    expect(res.body.greeting).toBe('Assalam-o-Alaikum');
    expect(res.body.hideBranding).toBe(false);
    expect(res.body.logoUrl ?? null).toBeNull();
    expect(tenantReads).toBeGreaterThan(0);
    sync.close();
  });

  it('no asyncDb: sync fallback behaviour unchanged (local/SQLite wiring)', async () => {
    const sync = createDatabase(':memory:');
    const tenantRepo = new TenantRepository(sync);
    const widgetRepo = new WidgetConfigRepository(sync);
    // Seed through the sync repos the way local wiring does.
    const user = new UserRepository(sync).create({
      email: 'owner1753@test.com', password: 'password123', name: 'Owner',
    });
    const tenant = tenantRepo.create({
      name: 'Local Pets', slug: 'local-pets', ownerId: user.id, plan: 'advanced',
    } as any);
    sync.prepare("UPDATE tenants SET plan = 'advanced' WHERE id = ?").run(tenant.id);
    tenantRepo.updateBranding(tenant.id, { whiteLabelBranding: { hideBranding: true } });
    widgetRepo.upsert(tenant.id, { greeting: 'Local hello', companyName: 'Local Pets' } as any);
    const app = express();
    app.use(express.json());
    app.use('/api/widget', createWidgetRoutes(widgetRepo, 'test-secret', tenantRepo, { primaryDb: sync }));
    const res = await request(app, 'GET', `/api/widget/config/${tenant.id}`);
    expect(res.status).toBe(200);
    expect(res.body.greeting).toBe('Local hello');
    expect(res.body.hideBranding).toBe(true);
    sync.close();
  });
});
