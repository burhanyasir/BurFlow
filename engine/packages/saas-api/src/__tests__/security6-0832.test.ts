import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import {
  DbKnowledgeBaseProvider, clearTenantKnowledgeCache,
} from '../orchestrator/knowledge-base-db-provider';
import { createWidgetRoutes } from '../routes/widget';
import { createLeadRoutes } from '../routes/leads';
import { resolveLeadNotificationRecipients } from '../services/lead-notifier';
import * as agentChat from '../routes/agent-chat';

// Security P1 batch 6 (2026-12-21): batch4/5 residuals still open —
// (1) deleted knowledge resurrects from caches (provider finishChunkLoad
// empty load never evicted; async sync getters served stale without TTL;
// negative cache returned stale chunks; relevant-chunk cache served a
// merged stale corpus after the base reloaded empty; widget chunksCache
// had no invalidation hook and returned stale forever on empty reload);
// (2) viewer role could read lead-pipeline revenue totals and received
// lead-alert emails (bulk PII) via the team-email fallback;
// (3) pendingReleaseTimers keyed by bare visitor-supplied sessionId, so
// one tenant's disconnect suppressed another tenant's auto-release;
// (4) query-embedding cache keyed by the first 500 chars while embedding
// 8000, so prefix-sharing queries shared one vector.

const TENANT = 'tenant-sec6';
const repoStub = { findByTenant: () => [] } as any;
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function seedDb(): Promise<any> {
  const db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-1', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-1', 'Store', 'sec6-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);
  await persistCrawledPages({
    db: db as any,
    tenantId: TENANT,
    crawledBy: 'test',
    embedTexts: null,
    pages: [{
      content: 'Product: Dog Cooling Vest\nPrice: A$59.95\nEvaporative vest keeps dogs comfortable.',
      title: 'Dog Cooling Vest',
      sourceUrl: 'https://shop.example/products/dog-cooling-vest',
    }],
  });
  return db;
}

function asyncOver(db: any): AsyncSqlDatabase {
  const self: AsyncSqlDatabase = {
    dialect: 'sqlite',
    query: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as any[])),
    get: async (sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as any[])),
    run: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...(params as any[])) as any,
    exec: async (sql: string) => { db.exec(sql); },
    withTransaction: async (fn) => fn(self),
    close: async () => undefined,
  };
  return self;
}

function deleteAllKnowledge(db: any) {
  db.prepare('DELETE FROM kb_chunks WHERE tenant_id = ?').run(TENANT);
  try { db.prepare('DELETE FROM knowledge_snapshots WHERE tenant_id = ?').run(TENANT); } catch { /* table may not exist */ }
}

function expireCaches(provider: DbKnowledgeBaseProvider, relevant = false) {
  const internals = provider as any;
  for (const entry of internals.chunkCache.values()) entry.ts = 0;
  for (const entry of internals.dumpCache.values()) entry.ts = 0;
  if (relevant) for (const entry of internals.relevantChunkCache.values()) entry.ts = 0;
}

describe('deleted knowledge does not resurrect from provider caches', () => {
  it('async: successful empty reload evicts chunk+dump; sync getters stop serving deleted knowledge', async () => {
    const db = await seedDb();
    const provider = new DbKnowledgeBaseProvider(repoStub, db as any, undefined, db as any, asyncOver(db));
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toContain('A$59.95');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);

    deleteAllKnowledge(db);
    expireCaches(provider);
    await provider.ensureWarm(TENANT);

    expect(provider.hasOwnKnowledge(TENANT)).toBe(false);
    expect(provider.getBusinessKnowledge(TENANT)).toBe('');
    // Inside the negative-cache window the stale corpus must not come back.
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toBe('');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(false);
    db.close();
  });

  it('sync: relevant-chunk cache does not serve merged stale corpus after base reloads empty', async () => {
    const db = await seedDb();
    const provider = new DbKnowledgeBaseProvider(repoStub, db as any, undefined, db as any, null);
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toContain('A$59.95');

    deleteAllKnowledge(db);
    expireCaches(provider); // relevant cache stays fresh on purpose
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toBe('');
    expect(provider.getBusinessKnowledge(TENANT)).toBe('');
    db.close();
  });

  it('control: stale-on-error still serves the warm corpus during a pool outage', async () => {
    const db = await seedDb();
    let failing = false;
    const base = asyncOver(db);
    const flaky: AsyncSqlDatabase = {
      ...base,
      query: async (sql: string, params: unknown[] = []) => {
        if (failing) throw new Error('pool down');
        return base.query(sql, params);
      },
    };
    const provider = new DbKnowledgeBaseProvider(repoStub, db as any, undefined, db as any, flaky);
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toContain('A$59.95');
    expireCaches(provider, true);
    failing = true;
    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toContain('A$59.95');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    db.close();
  });

  it('in-flight load completing after clearTenant does not re-cache the pre-delete corpus', async () => {
    const db = await seedDb();
    const base = asyncOver(db);
    let releaseLoad: (() => void) | null = null;
    let gateArmed = false;
    const gated: AsyncSqlDatabase = {
      ...base,
      query: async (sql: string, params: unknown[] = []) => {
        const rows = await base.query(sql, params);
        if (gateArmed && sql.includes('ORDER BY kb_chunks.created_at DESC')) {
          gateArmed = false;
          await new Promise<void>((resolve) => { releaseLoad = resolve; });
        }
        return rows;
      },
    };
    const provider = new DbKnowledgeBaseProvider(repoStub, db as any, undefined, db as any, gated);
    gateArmed = true;
    const warming = provider.ensureWarm(TENANT);
    // Wait until the corpus query has read the pre-delete rows and parked.
    for (let i = 0; i < 50 && !releaseLoad; i++) await new Promise((r) => setTimeout(r, 5));
    expect(releaseLoad).toBeTruthy();
    deleteAllKnowledge(db);
    provider.clearTenant(TENANT);
    releaseLoad!();
    await warming;
    expect(provider.hasOwnKnowledge(TENANT)).toBe(false);
    expect(provider.getBusinessKnowledge(TENANT)).toBe('');
    db.close();
  });
});

describe('deleted knowledge does not resurrect from the widget chunks cache', () => {
  it('clearTenantKnowledgeCache clears widget-derived starter options immediately', async () => {
    let rows: any[] = [
      { content: 'Aurora Wireless Headphones — $129 with free shipping. Add to cart.', metadata: '{"title":"Headphones"}' },
      { content: '30-day return policy. Checkout in minutes.', metadata: '{}' },
    ];
    const fakeDb = {
      dialect: 'sqlite',
      prepare: (sql: string) => ({
        get: () => (sql.includes('COUNT(*)') ? { c: rows.length } : rows),
        all: () => (sql.includes('kb_chunks') ? rows : []),
        run: () => ({ changes: 0 }),
      }),
      exec: () => {},
      transaction: (fn: any) => fn,
      close: () => {},
    } as unknown as SqlDatabase;
    const widgetConfigRepo = {
      get: () => ({
        theme: 'light', position: 'bottom-right', primaryColor: '#111111',
        companyName: 'Acme', greeting: 'Hi', launcherText: 'Chat',
        businessProfile: {}, starterOptions: [], suggestedActions: [],
        allowedDomains: [], autoOpen: false, autoOpenDelay: 3,
      }),
    } as any;
    const app = express();
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, undefined, undefined, {
      primaryDb: fakeDb, knowledgeDb: fakeDb,
    }));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const first = await (await fetch(`http://127.0.0.1:${port}/api/widget/config/tenant-sec6-widget`)).json() as any;
      expect(first.businessProfile.businessType).toBe('ecommerce');
      expect(first.starterOptions.length).toBeGreaterThan(0);

      rows = []; // owner deletes all knowledge
      clearTenantKnowledgeCache('tenant-sec6-widget');

      const second = await (await fetch(`http://127.0.0.1:${port}/api/widget/config/tenant-sec6-widget`)).json() as any;
      expect(second.businessProfile.businessType).not.toBe('ecommerce');
      expect(JSON.stringify(second.starterOptions)).not.toContain('Headphones');
    } finally {
      server.close();
    }
  });
});

describe('viewer role: no revenue totals, no lead-alert PII by email', () => {
  it('GET /leads/pipeline is staff-or-above (viewer 403, support_agent 200)', async () => {
    const db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const leadRepo = new LeadRepository(db);
    const owner = userRepo.create({ email: 'o@test.com', password: 'password123', name: 'O' });
    const tenant = tenantRepo.create({ name: 'Co', ownerId: owner.id });
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.user = { sub: owner.id, email: owner.email, role: req.headers['x-role'] || 'viewer', tenantId: tenant.id };
      req.tenantId = tenant.id;
      next();
    });
    app.use('/api/leads', createLeadRoutes(leadRepo));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const get = (role: string) => new Promise<{ status: number; body: any }>((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port, path: '/api/leads/pipeline', method: 'GET', agent: false, headers: { 'x-role': role, Connection: 'close' } },
          (res) => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { raw += c; });
            res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw || '{}') }));
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect((await get('viewer')).status).toBe(403);
      const staff = await get('support_agent');
      expect(staff.status).toBe(200);
      expect(staff.body.value).toBeTruthy();
      expect((await get('owner')).status).toBe(200);
    } finally {
      server.close();
      db.close();
    }
  });

  it('lead-alert team fallback excludes viewers but keeps staff/admin/owner', () => {
    const recipients = resolveLeadNotificationRecipients({
      teamMembers: [
        { email: 'owner@test.com', role: 'owner' },
        { email: 'admin@test.com', role: 'admin' },
        { email: 'agent@test.com', role: 'support_agent' },
        { email: 'viewer@test.com', role: 'viewer' },
      ],
    } as any);
    expect(recipients).toEqual(['owner@test.com', 'admin@test.com', 'agent@test.com']);
  });

  it('viewer-only team falls back to the owner email, not silence', () => {
    const recipients = resolveLeadNotificationRecipients({
      teamMembers: [{ email: 'viewer@test.com', role: 'viewer' }],
      ownerEmail: 'owner@test.com',
    } as any);
    expect(recipients).toEqual(['owner@test.com']);
  });

  it('control: explicit notification email still wins over team fallback', () => {
    const recipients = resolveLeadNotificationRecipients({
      notificationEmail: 'alerts@test.com',
      teamMembers: [{ email: 'viewer@test.com', role: 'viewer' }],
    } as any);
    expect(recipients).toEqual(['alerts@test.com']);
  });
});

describe('pending takeover release timers are tenant-scoped', () => {
  it('same sessionId in two tenants both schedule and both fire; duplicate in one tenant does not', () => {
    vi.useFakeTimers();
    const schedule = (agentChat as any).schedulePendingRelease;
    expect(typeof schedule).toBe('function');
    const fired: string[] = [];
    const mk = (tenantId: string, agentId: string) => schedule({
      tenantId, sessionId: 'shared-session', conversationId: `conv-${tenantId}`,
      agentId, delayMs: 30_000, onRelease: () => fired.push(tenantId),
    });
    expect(mk('tenant-a', 'agent-1')).toBe(true);
    expect(mk('tenant-b', 'agent-2')).toBe(true); // was suppressed by bare sessionId key
    expect(mk('tenant-a', 'agent-1')).toBe(false); // already pending for this conversation
    vi.advanceTimersByTime(30_000);
    expect(fired.sort()).toEqual(['tenant-a', 'tenant-b']);
  });

  it('reconnect cancel is scoped to tenant+agent, not agent across tenants', () => {
    vi.useFakeTimers();
    const schedule = (agentChat as any).schedulePendingRelease;
    const cancelAll = (agentChat as any).cancelAllPendingReleases;
    const fired: string[] = [];
    schedule({
      tenantId: 'tenant-a', sessionId: 's1', conversationId: 'conv-a2',
      agentId: 'agent-1', delayMs: 30_000, onRelease: () => fired.push('a'),
    });
    schedule({
      tenantId: 'tenant-b', sessionId: 's1', conversationId: 'conv-b2',
      agentId: 'agent-1', delayMs: 30_000, onRelease: () => fired.push('b'),
    });
    cancelAll('tenant-a', 'agent-1');
    vi.advanceTimersByTime(30_000);
    expect(fired).toEqual(['b']);
  });
});

describe('query-embedding cache key covers the whole embedded text', () => {
  it('queries sharing a 500-char prefix but differing in the tail embed separately', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const embedCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      embedCalls.push(body.input[0]);
      return { ok: true, json: async () => ({ data: [{ index: 0, embedding: [1, 0, 0] }] }) };
    }));
    const db = await seedDb();
    const provider = new DbKnowledgeBaseProvider(repoStub, db as any, undefined, db as any, null);
    const prefix = 'x'.repeat(500);
    const embedQuery = (provider as any).embedQuery.bind(provider);
    await embedQuery(`${prefix} cats`);
    await embedQuery(`${prefix} dogs`);
    await embedQuery(`${prefix} cats`); // identical query still hits cache
    expect(embedCalls).toHaveLength(2);
    db.close();
  });
});
