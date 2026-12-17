import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  TenantRepository,
  WidgetConfigRepository,
  createDatabase,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { createWidgetRoutes } from '../routes/widget';

/**
 * Stage-1 flagged paths: health readiness and widget config reads through
 * the async pool seam. Fakes prove which seam served the request — the
 * sync database is deliberately broken/empty where the async fake answers.
 */

async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
      r.on('error', reject);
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

describe('health routes — async pool probe (flagged)', () => {
  it('/ready answers from the pool even when the sync bridge is broken', async () => {
    const broken = createDatabase(':memory:');
    broken.close();
    const app = express();
    app.use(createHealthRoutes(broken, { asyncDb: fakeAsyncDb() }));
    const res = await request(app, '/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.database).toBe('connected');
  });

  it('/ready stays 503 when the pool is healthy but the sync bridge is dead', async () => {
    const db = createDatabase(':memory:');
    (db as any).bridgeDead = true;
    const app = express();
    app.use(createHealthRoutes(db, { asyncDb: fakeAsyncDb() }));
    const res = await request(app, '/ready');
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('database_unreachable');
    // Raw driver/bridge detail is logged server-side, not leaked unauthenticated.
    expect(res.body.errorMessage).toBeUndefined();
    db.close();
  });

  it('/ready is 503 when the pool probe rejects', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(
      createHealthRoutes(db, {
        asyncDb: fakeAsyncDb({
          query: async () => {
            throw new Error('pool exhausted');
          },
        }),
      }),
    );
    const res = await request(app, '/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('not_ready');
    expect(res.body.error).toBe('database_unreachable');
    expect(res.body.errorMessage).toBeUndefined();
    db.close();
  });

  it('/ready is bounded: a hanging probe times out to 503 instead of hanging', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(
      createHealthRoutes(db, {
        asyncDb: fakeAsyncDb({ query: () => new Promise(() => undefined) }),
        asyncProbeTimeoutMs: 50,
      }),
    );
    const start = Date.now();
    const res = await request(app, '/ready');
    expect(res.status).toBe(503);
    expect(Date.now() - start).toBeLessThan(2000);
    db.close();
  });

  it('/health/detailed surfaces pool occupancy when the seam is live', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(
      createHealthRoutes(db, {
        asyncDb: fakeAsyncDb({ poolStats: () => ({ total: 4, idle: 3, waiting: 0 }) }),
      }),
    );
    const res = await request(app, '/health/detailed');
    expect(res.status).toBe(200);
    expect(res.body.checks.database.asyncPool).toEqual({ total: 4, idle: 3, waiting: 0 });
    db.close();
  });
});

describe('widget config — async pool read (flagged)', () => {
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
  const tenantRow = {
    id: 'tenant-async',
    name: 'Acme Pets',
    slug: 'acme-pets',
    owner_id: 'u1',
    plan: 'free',
    subscription_status: 'trialing',
    stripe_customer_id: null,
    stripe_subscription_id: null,
    subscription_period_end: null,
    paddle_customer_id: null,
    trial_ends_at: null,
    settings: JSON.stringify({ branding: { companyName: 'Acme Pets Official' } }),
    parent_tenant_id: null,
    custom_domain: null,
    white_label_branding: null,
    notification_email: null,
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:00.000Z',
  };

  it('GET /config/:tenantId serves config + branding name from the pool, not the sync db', async () => {
    // Sync db is empty: a sync read would 404. The pool fake has the rows.
    const sync = createDatabase(':memory:');
    const seenSql: string[] = [];
    const asyncDb = fakeAsyncDb({
      get: async (sql: string) => {
        seenSql.push(sql);
        if (sql.includes('widget_configs')) return widgetRow;
        if (sql.includes('tenants')) return tenantRow;
        return undefined;
      },
    });
    const app = express();
    app.use(
      '/api/widget',
      createWidgetRoutes(new WidgetConfigRepository(sync), 'test-secret', new TenantRepository(sync), {
        primaryDb: sync,
        asyncDb,
      }),
    );
    const res = await request(app, '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(res.body.greeting).toBe('Assalam-o-Alaikum');
    expect(res.body.companyName).toBe('Acme Pets Official');
    expect(seenSql.some((s) => s.includes('widget_configs'))).toBe(true);
    expect(seenSql.some((s) => s.includes('tenants'))).toBe(true);
    sync.close();
  });

  it('GET /config/:tenantId is 500 (not a sync fallback) when the pool read fails with no cache', async () => {
    const sync = createDatabase(':memory:');
    const asyncDb = fakeAsyncDb({
      get: async () => {
        throw new Error('pool down');
      },
    });
    const app = express();
    app.use(
      '/api/widget',
      createWidgetRoutes(new WidgetConfigRepository(sync), 'test-secret', new TenantRepository(sync), {
        primaryDb: sync,
        asyncDb,
      }),
    );
    const res = await request(app, '/api/widget/config/tenant-async');
    expect(res.status).toBe(500);
    sync.close();
  });
});
