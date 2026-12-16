import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository, WidgetConfigRepository, TeamMemberRepository,
  TopicResponseTemplateRepository,
} from '@conversation-engine/saas-core';
import { createSupportRoutes } from '../routes/support';
import { createAdminRoutes } from '../routes/admin';
import { createAuthRoutes } from '../routes/auth';
import { allowedDomainsForWebsite } from '../middleware/auth';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { enqueueReindexIfKnowledgeEmpty } from '../utils/knowledge-chunks';

// Regression coverage for the backend error-hunt items:
//  E1 durable knowledge retrieval with an empty (wiped) SQLite store,
//     plus boot reindex-if-empty enqueueing.
//  E5 request-human requires a widget token; allowedDomains seeding.
//  E9 knowledge document retry via PATCH (the dashboard's shape).

const WIDGET_SECRET = 'error-hunt-e-widget-secret';
const JWT_SECRET = 'error-hunt-e-jwt-secret';

let db: any;
let app: express.Express;
let tenantA: any;
let tenantB: any;
let ownerA: any;
let widgetConfigRepo: WidgetConfigRepository;
let docRepo: KbDocumentRepository;
let kbRepo: KnowledgeBaseRepository;
const enqueued: any[] = [];

function makeWidgetToken(tenantId: string): string {
  const payload = {
    tenantId, type: 'widget',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', WIDGET_SECRET).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

function request(
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', ...headers } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  process.env.WIDGET_SECRET = WIDGET_SECRET;
  delete process.env.APP_URL;
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const analyticsRepo = new AnalyticsRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const leadRepo = new LeadRepository(db);
  const handoffRepo = new HandoffRequestRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const teamMemberRepo = new TeamMemberRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);

  ownerA = userRepo.create({ email: 'owner-a@test.com', password: 'password123', name: 'Owner A' });
  const ownerB = userRepo.create({ email: 'owner-b@test.com', password: 'password123', name: 'Owner B' });
  tenantA = tenantRepo.create({ name: 'Tenant A', ownerId: ownerA.id });
  tenantB = tenantRepo.create({ name: 'Tenant B', ownerId: ownerB.id });

  const fakeQueue = {
    enqueueCrawl: (opts: any) => {
      enqueued.push(opts);
      return { id: `job-${enqueued.length}` };
    },
  };

  app = express();
  app.use(express.json());
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, conversationRepo, messageRepo, subRepo,
    widgetConfigRepo, teamMemberRepo, db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));
  // Admin routes behind a stub that injects tenant A's owner identity.
  app.use('/api/admin', (req: any, _res: any, next: any) => {
    req.user = { sub: ownerA.id, email: ownerA.email, name: ownerA.name, tenantId: tenantA.id, role: 'owner' };
    req.tenantId = tenantA.id;
    next();
  }, createAdminRoutes(
    userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo,
    apiKeyRepo, analyticsRepo, subRepo, messageRepo, leadRepo, handoffRepo,
    fakeQueue as any,
  ));
  app.use('/api/auth', createAuthRoutes(
    userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, widgetConfigRepo,
  ));
});

afterAll(() => {
  delete process.env.WIDGET_SECRET;
  try { db.close(); } catch { /* already closed */ }
});

describe('E5: POST /api/support/request-human requires a widget token', () => {
  it('rejects a body tenantId with no widget token', async () => {
    const res = await request('POST', '/api/support/request-human', {
      sessionId: 'sess-no-token', tenantId: tenantA.id, message: 'human please',
    });
    expect(res.status).toBe(401);
    const tickets = db.prepare('SELECT COUNT(*) AS c FROM support_tickets').get() as any;
    expect(Number(tickets.c)).toBe(0);
  });

  it('rejects an invalid widget token', async () => {
    const res = await request('POST', '/api/support/request-human',
      { sessionId: 'sess-bad-token', tenantId: tenantA.id },
      { 'x-widget-token': 'not-a-real-token' });
    expect(res.status).toBe(401);
  });

  it('rejects a body tenantId that does not match the token tenant', async () => {
    const res = await request('POST', '/api/support/request-human',
      { sessionId: 'sess-mismatch', tenantId: tenantB.id },
      { 'x-widget-token': makeWidgetToken(tenantA.id) });
    expect(res.status).toBe(403);
  });

  it('accepts a valid token (body tenantId as slug also resolves)', async () => {
    const res = await request('POST', '/api/support/request-human',
      { sessionId: 'sess-ok', tenantId: tenantA.slug, message: 'human please' },
      { 'x-widget-token': makeWidgetToken(tenantA.id) });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.ticketId).toBeTruthy();
    const ticket = db.prepare('SELECT tenant_id FROM handoff_requests WHERE id = ?').get(res.body.ticketId) as any;
    expect(ticket.tenant_id).toBe(tenantA.id);
  });
});

describe('E5: allowedDomains seeding', () => {
  it('derives apex + www for an apex website and keeps subdomains exact', () => {
    expect(allowedDomainsForWebsite('https://example.com/shop').sort())
      .toEqual(['example.com', 'www.example.com']);
    expect(allowedDomainsForWebsite('shop.example.com')).toEqual(['shop.example.com']);
    expect(allowedDomainsForWebsite('')).toEqual([]);
    expect(allowedDomainsForWebsite('not a url at all :::')).toEqual([]);
    expect(allowedDomainsForWebsite('https://localhost:3000')).toEqual([]);
  });

  it('seeds allowedDomains from the signup website', async () => {
    const res = await request('POST', '/api/auth/signup', {
      email: 'seeded@test.com', password: 'password123', name: 'Seeded',
      companyName: 'Seeded Shop', websiteUrl: 'https://seeded-shop.example.com',
    });
    expect(res.status).toBe(201);
    const config = widgetConfigRepo.get(res.body.tenant.id);
    expect(config?.allowedDomains).toEqual(['seeded-shop.example.com']);
  });
});

describe('E9: knowledge document retry', () => {
  it('PATCH { status: queued } enqueues a real crawl for a URL document', async () => {
    const kb = kbRepo.create(tenantA.id, 'Main');
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId: tenantA.id,
      filename: 'Pricing', sourceType: 'url' as any,
      sourceUrl: 'https://tenant-a.example.com/pricing',
    });
    docRepo.updateStatus(doc.id, 'failed' as any, 'boom');
    const before = enqueued.length;
    const res = await request('PATCH', `/api/admin/knowledge/documents/${doc.id}`, { status: 'queued' });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('queued');
    expect(res.body.jobId).toBeTruthy();
    expect(enqueued.length).toBe(before + 1);
    expect(enqueued[enqueued.length - 1].websiteUrl).toBe('https://tenant-a.example.com/pricing');
    expect(docRepo.findById(doc.id)?.status).toBe('queued');
  });

  it('POST .../retry alias works too', async () => {
    const kb = kbRepo.listByTenant(tenantA.id)[0];
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId: tenantA.id,
      filename: 'About', sourceType: 'url' as any,
      sourceUrl: 'https://tenant-a.example.com/about',
    });
    const res = await request('POST', `/api/admin/knowledge/documents/${doc.id}/retry`, {});
    expect(res.status).toBe(202);
  });

  it('returns 404 for another tenant document and 400 for unsupported status', async () => {
    const kbB = kbRepo.create(tenantB.id, 'B KB');
    const docB = docRepo.create({
      knowledgeBaseId: kbB.id, tenantId: tenantB.id,
      filename: 'B doc', sourceType: 'url' as any,
      sourceUrl: 'https://tenant-b.example.com/',
    });
    expect((await request('PATCH', `/api/admin/knowledge/documents/${docB.id}`, { status: 'queued' })).status).toBe(404);
    expect((await request('PATCH', `/api/admin/knowledge/documents/${docB.id}`, { status: 'published' })).status).toBe(400);
  });

  it('returns 409 (not fake success) for an uploaded document with no stored content', async () => {
    const kb = kbRepo.listByTenant(tenantA.id)[0];
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId: tenantA.id,
      filename: 'notes.txt', sourceType: 'text' as any,
    });
    const res = await request('PATCH', `/api/admin/knowledge/documents/${doc.id}`, { status: 'queued' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RETRY_REQUIRES_REUPLOAD');
  });
});

describe('E1: durable knowledge after SQLite wipe', () => {
  it('retrieval reads primary-db kb_chunks when the snapshot store is empty', async () => {
    await persistCrawledPages({
      db, tenantId: tenantA.id,
      pages: [{
        content: 'Product: Dog Cooling Vest\nPrice: A$59.95\nEvaporative cooling for hot days.',
        title: 'Dog Cooling Vest',
        sourceUrl: 'https://tenant-a.example.com/products/vest',
      }],
      embedTexts: null, crawledBy: 'test',
    });
    // Fresh, empty SQLite knowledge store = post-deploy ephemeral disk.
    const emptyKnowledgeDb = createDatabase(':memory:');
    try {
      const provider = new DbKnowledgeBaseProvider(
        new TopicResponseTemplateRepository(db),
        emptyKnowledgeDb as any,
        undefined,
        db,
      );
      expect(provider.hasOwnKnowledge(tenantA.id)).toBe(true);
      const text = await provider.getRelevantKnowledge('How much is the dog cooling vest?', tenantA.id);
      expect(text).toContain('A$59.95');
    } finally {
      emptyKnowledgeDb.close();
    }
  });

  it('boot reindex enqueues only when durable chunks are empty', () => {
    const calls: any[] = [];
    const queue = { enqueueCrawl: (opts: any) => { calls.push(opts); return { id: 'job-boot' }; } };
    // Tenant B has no kb_chunks yet.
    expect(enqueueReindexIfKnowledgeEmpty({
      primaryDb: db, tenantId: tenantB.id,
      websiteUrl: 'https://tenant-b.example.com', queue,
    })).toBe('job-boot');
    expect(calls).toHaveLength(1);
    // Tenant A now has durable chunks — no reindex.
    expect(enqueueReindexIfKnowledgeEmpty({
      primaryDb: db, tenantId: tenantA.id,
      websiteUrl: 'https://tenant-a.example.com', queue,
    })).toBeNull();
    // No usable website — nothing to crawl.
    expect(enqueueReindexIfKnowledgeEmpty({
      primaryDb: db, tenantId: tenantB.id, websiteUrl: null, queue,
    })).toBeNull();
    expect(calls).toHaveLength(1);
    // Bare host from onboarding (no scheme) still enqueues, normalized.
    expect(enqueueReindexIfKnowledgeEmpty({
      primaryDb: db, tenantId: tenantB.id,
      websiteUrl: 'tenant-b.example.com', queue,
    })).toBe('job-boot');
    expect(calls[1].websiteUrl).toBe('https://tenant-b.example.com');
  });
});
