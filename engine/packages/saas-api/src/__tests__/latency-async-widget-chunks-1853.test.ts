import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  TenantRepository,
  WidgetConfigRepository,
  createDatabase,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { createWidgetRoutes } from '../routes/widget';
import {
  clearRegisteredKnowledgeCaches,
  loadWidgetKnowledgeChunksAsync,
} from '../utils/knowledge-chunks';

/**
 * Hunt 1853 LATENCY: hunt-1753 moved the widget bootstrap tenant/config
 * reads onto the async pool, but the derivation knowledge chunks
 * (loadKnowledgeChunks -> loadWidgetKnowledgeChunks) stayed on the sync
 * Atomics.wait bridge: a JOIN over kb_chunks (LIMIT 50) on every public
 * GET /config cache miss (cold start, 10-min expiry, knowledge clear),
 * with no in-flight dedupe, so a store-page burst after expiry queued
 * N identical blocking bridge ops in front of every concurrent chat.
 *
 * Proof shape: sync DB empty, pool fake holds the only chunk rows.
 * Derivation (business type / starter options) in the response can only
 * have come off the pool, and the sync prepare counter must stay at 0
 * for kb_chunks. Semantics (SQL, snapshot fallback, cache TTL,
 * stale-on-error, tenant isolation) must not change; a pool error must
 * never fall back to a sync-bridge retry of the same query.
 */

const PET_CHUNKS = [
  {
    content:
      'Pet store: dog harness, dog leash, dog food, cat food, puppy and kitten pet supplies, pet grooming and veterinary care.',
    metadata: '{"sourceUrl":"https://acme.example/pets"}',
  },
  {
    content: 'Free shipping Australia-wide on every pet food order over fifty dollars.',
    metadata: { sourceUrl: 'https://acme.example/shipping' },
  },
];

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
    query: async () => [],
    get: async () => undefined,
    run: async () => ({ changes: 0 }),
    exec: async () => undefined,
    withTransaction: async (fn) => fn(fakeAsyncDb(overrides)),
    close: async () => undefined,
    ...overrides,
  };
}

function fakeSqliteDb(handler: (sql: string) => any): SqlDatabase {
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => ({
      get: () => handler(sql),
      all: () => handler(sql),
      run: () => ({ changes: 0 }),
    }),
    exec: () => {},
    transaction: (fn: any) => fn,
    close: () => {},
  } as unknown as SqlDatabase;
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
  company_name: 'Acme Pets',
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
  plan: 'advanced',
  subscription_status: 'active',
  settings: '{}',
  parent_tenant_id: null,
  white_label_branding: null,
  notification_email: null,
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
};

interface Harness {
  app: express.Express;
  sync: any;
  syncKbPrepares: () => number;
  poolKbQueries: Array<{ sql: string; params: unknown[] }>;
}

function poolApp(opts: {
  kbQuery?: (params: unknown[]) => Promise<any[]>;
  knowledgeDb?: SqlDatabase;
} = {}): Harness {
  const sync = createDatabase(':memory:');
  let syncKb = 0;
  const origPrepare = sync.prepare.bind(sync);
  sync.prepare = (sql: string) => {
    if (sql.includes('kb_chunks')) syncKb += 1;
    return origPrepare(sql);
  };
  const poolKbQueries: Harness['poolKbQueries'] = [];
  const asyncDb = fakeAsyncDb({
    get: async (sql: string) => {
      if (sql.includes('widget_configs')) return widgetRow;
      if (sql.includes('tenants')) return tenantRow;
      return undefined;
    },
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('kb_chunks')) {
        poolKbQueries.push({ sql, params });
        if (opts.kbQuery) return opts.kbQuery(params);
        return params[0] === 'tenant-async' ? PET_CHUNKS : [];
      }
      return [];
    },
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/widget',
    createWidgetRoutes(new WidgetConfigRepository(sync), 'test-secret', new TenantRepository(sync), {
      primaryDb: sync,
      knowledgeDb: opts.knowledgeDb ?? fakeSqliteDb(() => []),
      asyncDb,
    }),
  );
  return { app, sync, syncKbPrepares: () => syncKb, poolKbQueries };
}

function derived(body: any): boolean {
  return Boolean(body?.businessProfile?.businessType)
    || (Array.isArray(body?.starterOptions) && body.starterOptions.length > 0);
}

describe('widget derivation chunks off the pool (1853)', () => {
  beforeAll(() => {
    process.env.WIDGET_SECRET = 'test-widget-secret-1853';
  });
  afterAll(() => {
    delete process.env.WIDGET_SECRET;
  });

  it('GET /config/:tenantId derives from pool kb_chunks, zero sync kb_chunks prepares', async () => {
    const h = poolApp();
    const res = await request(h.app, 'GET', '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(derived(res.body)).toBe(true);
    expect(h.poolKbQueries).toHaveLength(1);
    expect(h.poolKbQueries[0].params).toEqual(['tenant-async']);
    expect(h.syncKbPrepares()).toBe(0);
    // Second load inside the 10-min cache: no second pool query.
    const res2 = await request(h.app, 'GET', '/api/widget/config/tenant-async');
    expect(res2.status).toBe(200);
    expect(derived(res2.body)).toBe(true);
    expect(h.poolKbQueries).toHaveLength(1);
    h.sync.close();
  });

  it('concurrent cache-miss burst shares one pool kb_chunks query (no stampede)', async () => {
    let release!: (rows: any[]) => void;
    const gate = new Promise<any[]>((r) => { release = r; });
    const h = poolApp({ kbQuery: () => gate });
    const pending = Array.from({ length: 5 }, () =>
      request(h.app, 'GET', '/api/widget/config/tenant-async'));
    // Wait until the (single) chunk load is parked on the pool gate.
    for (let i = 0; i < 200 && h.poolKbQueries.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(h.poolKbQueries).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    release(PET_CHUNKS);
    const results = await Promise.all(pending);
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(derived(res.body)).toBe(true);
    }
    expect(h.poolKbQueries).toHaveLength(1);
    expect(h.syncKbPrepares()).toBe(0);
    h.sync.close();
  });

  it('pool kb_chunks error: no sync-bridge retry, config still served without derivation', async () => {
    const h = poolApp({
      kbQuery: async () => { throw new Error('pool down'); },
    });
    const res = await request(h.app, 'GET', '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(res.body.greeting).toBe('Assalam-o-Alaikum');
    expect(derived(res.body)).toBe(false);
    expect(h.poolKbQueries).toHaveLength(1);
    expect(h.syncKbPrepares()).toBe(0);
    h.sync.close();
  });

  it('pool error still falls through to the SQLite snapshot store, like the sync catch', async () => {
    const knowledgeDb = fakeSqliteDb((sql) => {
      if (sql.includes('knowledge_snapshots')) {
        return [{ chunk_data: JSON.stringify([{ content: PET_CHUNKS[0].content, metadata: {} }]) }];
      }
      return [];
    });
    const h = poolApp({
      kbQuery: async () => { throw new Error('pool down'); },
      knowledgeDb,
    });
    const res = await request(h.app, 'GET', '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(derived(res.body)).toBe(true);
    expect(h.syncKbPrepares()).toBe(0);
    h.sync.close();
  });

  it('knowledge clear during an in-flight pool load: chunks neither served nor cached', async () => {
    let release!: (rows: any[]) => void;
    const gate = new Promise<any[]>((r) => { release = r; });
    let calls = 0;
    const h = poolApp({
      kbQuery: async () => {
        calls += 1;
        return calls === 1 ? gate : PET_CHUNKS;
      },
    });
    const pending = request(h.app, 'GET', '/api/widget/config/tenant-async');
    for (let i = 0; i < 200 && h.poolKbQueries.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(h.poolKbQueries).toHaveLength(1);
    clearRegisteredKnowledgeCaches('tenant-async');
    release(PET_CHUNKS);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(derived(res.body)).toBe(false);
    // Next load re-queries the pool (nothing stale was cached).
    const res2 = await request(h.app, 'GET', '/api/widget/config/tenant-async');
    expect(res2.status).toBe(200);
    expect(derived(res2.body)).toBe(true);
    expect(h.poolKbQueries).toHaveLength(2);
    h.sync.close();
  });

  it('no asyncDb: exact sync fallback, derivation + 10-min cache unchanged', async () => {
    let syncKb = 0;
    const primaryDb = fakeSqliteDb((sql) => {
      if (sql.includes('kb_chunks')) { syncKb += 1; return PET_CHUNKS; }
      return [];
    });
    const widgetConfigRepo = {
      get: () => ({
        theme: 'light', position: 'bottom-right', primaryColor: '#111111',
        companyName: 'Acme Pets', greeting: 'Hi', launcherText: 'Chat',
        businessProfile: {}, starterOptions: [], suggestedActions: [],
        allowedDomains: [], autoOpen: false, autoOpenDelay: 3,
      }),
    } as any;
    const app = express();
    app.use(express.json());
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, undefined, undefined, {
      primaryDb,
      knowledgeDb: fakeSqliteDb(() => []),
    }));
    const res = await request(app, 'GET', '/api/widget/config/tenant-async');
    expect(res.status).toBe(200);
    expect(derived(res.body)).toBe(true);
    expect(syncKb).toBe(1);
    const res2 = await request(app, 'GET', '/api/widget/config/tenant-async');
    expect(derived(res2.body)).toBe(true);
    expect(syncKb).toBe(1);
  });
});

describe('loadWidgetKnowledgeChunksAsync twin (1853)', () => {
  it('same SQL shape, tenant param, string + jsonb-object metadata preserved', async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const asyncDb = fakeAsyncDb({
      query: async (sql: string, params: unknown[] = []) => {
        seen.push({ sql, params });
        return PET_CHUNKS;
      },
    });
    const chunks = await loadWidgetKnowledgeChunksAsync(asyncDb, fakeSqliteDb(() => []), 'tenant-async');
    expect(chunks).toHaveLength(2);
    expect(chunks[0].metadata).toEqual({ sourceUrl: 'https://acme.example/pets' });
    expect(chunks[1].metadata).toEqual({ sourceUrl: 'https://acme.example/shipping' });
    expect(seen).toHaveLength(1);
    expect(seen[0].params).toEqual(['tenant-async']);
    expect(seen[0].sql).toContain('kb_documents.status NOT IN');
    expect(seen[0].sql).toContain('LIMIT 50');
  });

  it('empty pool result falls through to snapshots; pool error with no snapshots returns []', async () => {
    const snapshots = fakeSqliteDb((sql) =>
      sql.includes('knowledge_snapshots')
        ? [{ chunk_data: JSON.stringify([{ content: 'Snapshot chunk', metadata: {} }]) }]
        : []);
    const emptyPool = fakeAsyncDb({ query: async () => [] });
    await expect(
      loadWidgetKnowledgeChunksAsync(emptyPool, snapshots, 'tenant-async'),
    ).resolves.toEqual([{ content: 'Snapshot chunk', metadata: {} }]);

    const downPool = fakeAsyncDb({
      query: async () => { throw new Error('pool down'); },
    });
    await expect(
      loadWidgetKnowledgeChunksAsync(downPool, fakeSqliteDb(() => []), 'tenant-async'),
    ).resolves.toEqual([]);
  });
});
