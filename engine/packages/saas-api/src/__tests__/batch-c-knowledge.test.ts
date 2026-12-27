import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository, HandoffRequestRepository, MessageRepository,
  WebsiteScannerService, WebsiteScanRepository, ScannedPageRepository, KbChunkRepository,
  TopicResponseTemplateRepository,
} from '@conversation-engine/saas-core';
import {
  persistCrawledPages, sweepStaleCrawlPages, sweepBlockReason, deleteKnowledgeEverywhere,
  sweepBlockedWarning, sweepMassDeleteWarning, SWEEP_FAILED_WARNING,
} from '../utils/knowledge-indexing';
import { KbJobQueue } from '../workers/kb-job-queue';
import { createKnowledgeRoutes } from '../routes/knowledge';
import { createAdminRoutes } from '../routes/admin';
import { DbKnowledgeBaseProvider, clearTenantKnowledgeCache } from '../orchestrator/knowledge-base-db-provider';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Batch C: knowledge delete/sweep/job-lease/cache regressions.

const TENANT = 'tenant-batch-c';

function seedTenant(db: Database.Database, tenantId = TENANT): { ownerId: string } {
  const userRepo = new UserRepository(db as any);
  const tenantRepo = new TenantRepository(db as any);
  const owner = userRepo.create({ email: `${tenantId}@test.com`, password: 'password123', name: 'Owner' });
  // TenantRepository generates its own id; insert directly for a stable id.
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, ?, 'Batch C', ?, '2026-01-01', '2026-01-01')`,
  ).run(tenantId, owner.id, tenantId);
  void tenantRepo;
  return { ownerId: owner.id };
}

function ensurePipelineTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_snapshots (
      knowledge_version INTEGER NOT NULL, tenant_id TEXT NOT NULL,
      embedding_version TEXT NOT NULL, embedding_model TEXT NOT NULL,
      chunking_version TEXT NOT NULL, published_at TEXT NOT NULL,
      chunk_data TEXT NOT NULL, PRIMARY KEY (knowledge_version, tenant_id));
    CREATE TABLE IF NOT EXISTS knowledge_vectors (
      chunk_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, document_id TEXT NOT NULL,
      knowledge_version INTEGER NOT NULL, embedding_version TEXT NOT NULL,
      embedding_model TEXT NOT NULL, chunking_version TEXT NOT NULL,
      embedding BLOB NOT NULL, content TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}', deleted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS knowledge_queue (
      document_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source_type TEXT NOT NULL,
      original_name TEXT NOT NULL, content_hash TEXT, status TEXT NOT NULL DEFAULT 'queued',
      error TEXT, queued_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kb_jobs (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT 'crawl',
      status TEXT NOT NULL DEFAULT 'pending', website_url TEXT,
      max_depth INTEGER NOT NULL DEFAULT 2, max_pages INTEGER NOT NULL DEFAULT 20,
      payload TEXT DEFAULT '{}', result TEXT, error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0, max_retries INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT, started_at TEXT, completed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
}

function request(app: express.Express, method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = body ? JSON.stringify(body) : undefined;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let out = '';
          res.on('data', (c: string) => { out += c; });
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: out ? JSON.parse(out) : null }); });
        },
      );
      if (data) r.write(data);
      r.end();
    });
  });
}

describe('sweep guard: only a full crawl may sweep', () => {
  const full = { crawlUrl: 'https://shop.example/', maxDepth: 2, maxPages: 20, docsSeen: 8, pagesFailed: 0 };
  it('allows a full root crawl', () => {
    expect(sweepBlockReason(full)).toBeNull();
  });
  it('blocks a single-document retry crawl', () => {
    expect(sweepBlockReason({
      ...full, crawlUrl: 'https://shop.example/products/vest', maxDepth: 1, maxPages: 5,
      docsSeen: 3, payload: { retryDocumentId: 'doc-1', partial: true, sweepStale: false },
    })).toBeTruthy();
    // Even without the partial flags, the retry payload alone blocks.
    expect(sweepBlockReason({ ...full, payload: { retryDocumentId: 'doc-1' } })).toBeTruthy();
  });
  it('blocks partial, capped, failed, deep and shallow crawls', () => {
    expect(sweepBlockReason({ ...full, payload: { partial: true } })).toBeTruthy();
    expect(sweepBlockReason({ ...full, docsSeen: 20 })).toBeTruthy(); // page cap
    expect(sweepBlockReason({ ...full, pagesFailed: 1 })).toBeTruthy();
    expect(sweepBlockReason({ ...full, crawlUrl: 'https://shop.example/products/vest' })).toBeTruthy();
    expect(sweepBlockReason({ ...full, maxDepth: 1 })).toBeTruthy();
    expect(sweepBlockReason({ ...full, docsSeen: 0 })).toBeTruthy();
  });
  it('explicit fullCrawl overrides root/depth but not retry/cap/failure', () => {
    expect(sweepBlockReason({
      ...full, crawlUrl: 'https://shop.example/shop', maxDepth: 1, payload: { fullCrawl: true },
    })).toBeNull();
    expect(sweepBlockReason({ ...full, docsSeen: 20, payload: { fullCrawl: true } })).toBeTruthy();
    expect(sweepBlockReason({ ...full, payload: { fullCrawl: true, retryDocumentId: 'x' } })).toBeTruthy();
  });

  it('mass-delete guard: a partial crawl seeing 1 of 6 pages sweeps nothing', async () => {
    const db = createDatabase(':memory:');
    seedTenant(db);
    const pages = Array.from({ length: 6 }, (_, i) => ({
      content: `Page ${i} content about pet products and care.`,
      title: `Page ${i}`,
      sourceUrl: `https://shop.example/p${i}`,
    }));
    await persistCrawledPages({ db: db as any, tenantId: TENANT, pages, crawledBy: 'test' });
    expect(sweepStaleCrawlPages(db as any, TENANT, 'https://shop.example/', ['https://shop.example/p0'])).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_documents WHERE tenant_id = ?').get(TENANT) as any).c).toBe(6);
    // A crawl seeing most pages sweeps only the genuinely gone ones.
    const seen = pages.slice(0, 4).map((p) => p.sourceUrl);
    expect(sweepStaleCrawlPages(db as any, TENANT, 'https://shop.example/', seen)).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any).c).toBe(4);
  });
});

describe('deleteKnowledgeEverywhere', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createDatabase(':memory:');
    seedTenant(db);
    ensurePipelineTables(db);
  });

  it('deletes an upload by pipeline id: chunks, document, all snapshots, vectors, queue', async () => {
    const pipelineId = `${TENANT}_123_abcd1234`;
    await persistCrawledPages({
      db: db as any, tenantId: TENANT, crawledBy: 'knowledge-upload',
      pages: [{
        content: 'Secret refund policy: full refund within 90 days, no questions asked.',
        title: 'policy.txt', sourceUrl: `upload://${pipelineId}`,
        metadata: { kind: 'upload', documentId: pipelineId },
      }],
    });
    // Two snapshot versions both carrying the chunk (fallback reads 10).
    for (const version of [1, 2]) {
      db.prepare(
        `INSERT INTO knowledge_snapshots VALUES (?, ?, 'v1', 'mock', '1.0.0', '2026-01-01', ?)`,
      ).run(version, TENANT, JSON.stringify([
        { chunkId: `c${version}`, documentId: pipelineId, content: 'Secret refund policy', metadata: { originalName: 'policy.txt' } },
        { chunkId: `keep${version}`, documentId: 'other-doc', content: 'Keep me', metadata: {} },
      ]));
    }
    db.prepare(
      `INSERT INTO knowledge_vectors VALUES ('vc1', ?, ?, 1, 'v1', 'mock', '1.0.0', X'00', 'Secret', '{}', 0)`,
    ).run(TENANT, pipelineId);
    db.prepare(
      `INSERT INTO knowledge_queue VALUES (?, ?, 'text', 'policy.txt', 'h', 'published', NULL, '2026-01-01', '2026-01-01')`,
    ).run(pipelineId, TENANT);

    const deleted = deleteKnowledgeEverywhere({
      primaryDb: db as any, knowledgeDb: db as any, tenantId: TENANT, documentIds: [pipelineId],
    });
    expect(deleted.found).toBe(true);
    expect(deleted.chunksDeleted).toBeGreaterThan(0);
    expect(deleted.documentsDeleted).toBe(1);
    expect(deleted.snapshotChunksRemoved).toBe(2);
    expect(deleted.vectorsDeleted).toBe(1);
    expect(deleted.queueRowsDeleted).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    const snapshots = db.prepare('SELECT chunk_data FROM knowledge_snapshots WHERE tenant_id = ?').all(TENANT) as any[];
    expect(snapshots).toHaveLength(2);
    for (const s of snapshots) {
      expect(s.chunk_data).not.toContain('Secret refund');
      expect(s.chunk_data).toContain('Keep me');
    }
  });

  it('purges snapshot/vector cache when a crawled doc cannot be matched inside it', async () => {
    await persistCrawledPages({
      db: db as any, tenantId: TENANT, crawledBy: 'test',
      pages: [{ content: 'Vest page content here.', title: 'Vest', sourceUrl: 'https://shop.example/vest' }],
    });
    const doc = db.prepare('SELECT id FROM kb_documents WHERE tenant_id = ?').get(TENANT) as any;
    // Snapshot chunk from the pipeline carries an unrelated documentId
    // and no sourceUrl — unmatchable, must not resurrect after delete.
    db.prepare(`INSERT INTO knowledge_snapshots VALUES (1, ?, 'v1', 'mock', '1.0.0', '2026-01-01', ?)`)
      .run(TENANT, JSON.stringify([{ chunkId: 'c1', documentId: 'pipeline-xyz', content: 'Vest page', metadata: { originalName: 'Something Else' } }]));
    db.prepare(`INSERT INTO knowledge_vectors VALUES ('vc1', ?, 'pipeline-xyz', 1, 'v1', 'mock', '1.0.0', X'00', 'Vest', '{}', 0)`)
      .run(TENANT);

    const deleted = deleteKnowledgeEverywhere({
      primaryDb: db as any, knowledgeDb: db as any, tenantId: TENANT,
      documentIds: [doc.id], sourceUrls: ['https://shop.example/vest'],
      originalNames: ['Vest'], purgeCacheIfUnmatched: true,
    });
    expect(deleted.cachePurged).toBe(true);
    expect((db.prepare('SELECT COUNT(*) c FROM knowledge_snapshots WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM knowledge_vectors WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
  });
});

describe('DELETE /sources/:id and admin document delete', () => {
  it('sources delete removes durable chunks even with no queue row (post-deploy)', async () => {
    const db = createDatabase(':memory:');
    const { ownerId } = seedTenant(db);
    ensurePipelineTables(db);
    const pipelineId = `${TENANT}_999_zzzz9999`;
    await persistCrawledPages({
      db: db as any, tenantId: TENANT, crawledBy: 'knowledge-upload',
      pages: [{
        content: 'Uploaded secret that must stop answering after delete.',
        title: 'secret.txt', sourceUrl: `upload://${pipelineId}`,
        metadata: { kind: 'upload', documentId: pipelineId },
      }],
    });
    db.prepare(`INSERT INTO knowledge_snapshots VALUES (1, ?, 'v1', 'mock', '1.0.0', '2026-01-01', ?)`)
      .run(TENANT, JSON.stringify([{ chunkId: 'c1', documentId: pipelineId, content: 'Uploaded secret', metadata: {} }]));

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.user = { sub: ownerId, tenantId: TENANT, role: 'owner' };
      req.tenantId = TENANT;
      next();
    });
    app.use('/api/knowledge', createKnowledgeRoutes({ db: db as any, embeddingDimension: 64 }));

    const res = await request(app, 'DELETE', `/api/knowledge/sources/${pipelineId}`);
    expect(res.status).toBe(200);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_documents WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM knowledge_snapshots WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    const again = await request(app, 'DELETE', `/api/knowledge/sources/${pipelineId}`);
    expect(again.status).toBe(404);
  });

  it('admin delete removes chunks, document, snapshots and vectors', async () => {
    const db = createDatabase(':memory:');
    const { ownerId } = seedTenant(db);
    ensurePipelineTables(db);
    const kbRepo = new KnowledgeBaseRepository(db as any);
    const docRepo = new KbDocumentRepository(db as any);
    const kb = kbRepo.create(TENANT, 'Website: shop.example');
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId: TENANT, filename: 'Vest',
      sourceType: 'url' as any, sourceUrl: 'https://shop.example/vest',
    });
    docRepo.updateStatus(doc.id, 'published' as any);
    db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('chunk-1', doc.id, kb.id, TENANT, 'vest secret', '{"sourceUrl":"https://shop.example/vest"}', '2026-01-01');
    db.prepare(`INSERT INTO knowledge_snapshots VALUES (1, ?, 'v1', 'mock', '1.0.0', '2026-01-01', ?)`)
      .run(TENANT, JSON.stringify([{ chunkId: 'c1', documentId: 'pipeline-xyz', content: 'vest secret', metadata: { originalName: 'Other' } }]));
    db.prepare(`INSERT INTO knowledge_vectors VALUES ('vc1', ?, 'pipeline-xyz', 1, 'v1', 'mock', '1.0.0', X'00', 'vest', '{}', 0)`)
      .run(TENANT);

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.user = { sub: ownerId, tenantId: TENANT, role: 'owner' };
      req.tenantId = TENANT;
      next();
    });
    app.use('/api/admin', createAdminRoutes(
      new UserRepository(db as any), new TenantRepository(db as any),
      new ConversationRepository(db as any), new UsageRepository(db as any),
      kbRepo, docRepo, new ApiKeyRepository(db as any), new AnalyticsRepository(db as any),
      new SubscriptionRepository(db as any), new MessageRepository(db as any),
      new LeadRepository(db as any), new HandoffRequestRepository(db as any),
      undefined, { primaryDb: db as any, knowledgeDb: db as any },
    ));

    const res = await request(app, 'DELETE', `/api/admin/knowledge/documents/${doc.id}`);
    expect(res.status).toBe(200);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM kb_documents WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM knowledge_snapshots WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM knowledge_vectors WHERE tenant_id = ?').get(TENANT) as any).c).toBe(0);
  });
});

describe('kb job lease reclaim', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createDatabase(':memory:');
    seedTenant(db);
    ensurePipelineTables(db);
  });
  const insertJob = (id: string, status: string, updatedAt: string, retry = 0, maxRetries = 3) => {
    db.prepare(
      `INSERT INTO kb_jobs (id, tenant_id, status, website_url, retry_count, max_retries, created_at, updated_at, started_at)
       VALUES (?, ?, ?, 'https://shop.example/', ?, ?, '2026-01-01', ?, ?)`,
    ).run(id, TENANT, status, retry, maxRetries, updatedAt, updatedAt);
  };

  it('reclaims stale running to pending, exhausted to failed, leaves live jobs alone', () => {
    const now = new Date('2026-01-01T12:00:00.000Z');
    insertJob('stale', 'running', '2026-01-01T11:00:00.000Z');
    insertJob('stale-exhausted', 'running', '2026-01-01T11:00:00.000Z', 3, 3);
    insertJob('live', 'running', '2026-01-01T11:59:00.000Z');
    insertJob('pending-old', 'pending', '2026-01-01T10:00:00.000Z');
    const queue = new KbJobQueue(db as any);
    expect(queue.reclaimStaleRunning(600_000, now)).toBe(2);
    expect(queue.getById('stale')?.status).toBe('pending');
    expect(queue.getById('stale')?.retryCount).toBe(1);
    expect(queue.getById('stale-exhausted')?.status).toBe('failed');
    expect(queue.getById('live')?.status).toBe('running');
    expect(queue.getById('pending-old')?.status).toBe('pending');
  });

  it('a reclaimed zombie cannot complete or fail the new attempt', () => {
    insertJob('job-1', 'pending', '2026-01-01T11:00:00.000Z', 1);
    const queue = new KbJobQueue(db as any);
    queue.markCompleted('job-1', { chunkCount: 5 });
    expect(queue.getById('job-1')?.status).toBe('pending');
    queue.markFailed('job-1', 'zombie failure', { permanent: true });
    expect(queue.getById('job-1')?.status).toBe('pending');
  });

  it('enqueue reclaims a dead running job instead of deduping against it forever', () => {
    insertJob('dead', 'running', '2020-01-01T00:00:00.000Z');
    const queue = new KbJobQueue(db as any);
    const job = queue.enqueueCrawl({ tenantId: TENANT, websiteUrl: 'https://shop.example/' });
    // The dead job was reclaimed to pending and deduped against — it is
    // claimable again rather than stuck running.
    expect(job.id).toBe('dead');
    expect(job.status).toBe('pending');
  });
});

describe('cache invalidation on upload and scanner', () => {
  it('upload invalidates the chat knowledge cache', async () => {
    const db = createDatabase(':memory:');
    const { ownerId } = seedTenant(db);
    ensurePipelineTables(db);
    await persistCrawledPages({
      db: db as any, tenantId: TENANT, crawledBy: 'test',
      pages: [{ content: 'Old homepage content about our store.', title: 'Home', sourceUrl: 'https://shop.example/' }],
    });
    const provider = new DbKnowledgeBaseProvider(
      new TopicResponseTemplateRepository(db as any), db as any, undefined, db as any,
    );
    expect(await provider.getRelevantKnowledge('store homepage', TENANT)).toContain('Old homepage');

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.user = { sub: ownerId, tenantId: TENANT, role: 'owner' };
      req.tenantId = TENANT;
      next();
    });
    app.use('/api/knowledge', createKnowledgeRoutes({ db: db as any, embeddingDimension: 64 }));
    const res = await request(app, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt',
      content: 'Q: Do you ship to Perth?\nA: Yes, zanzibar express shipping to Perth in two days.',
    });
    expect(res.status).toBe(202);
    // Background processing persists + invalidates; poll briefly.
    let text = '';
    for (let i = 0; i < 50; i++) {
      text = await provider.getRelevantKnowledge('zanzibar shipping Perth', TENANT);
      if (text.includes('zanzibar')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(text).toContain('zanzibar');
  });

  it('scanner sweeps deleted pages on a complete crawl and notifies cache invalidation', async () => {
    const db = createDatabase(':memory:');
    seedTenant(db);
    const scanRepo = new WebsiteScanRepository(db as any);
    const pageRepo = new ScannedPageRepository(db as any);
    const kbRepo = new KnowledgeBaseRepository(db as any);
    const docRepo = new KbDocumentRepository(db as any);
    const chunkRepo = new KbChunkRepository(db as any);
    const page = (title: string, body: string, links = '') =>
      `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${links}</body></html>`;
    let site = new Map<string, string>([
      ['https://acme.test/', page('Home', 'Welcome to Acme, quality widgets for everyone.', '<a href="/about">About</a><a href="/gone">Gone</a>')],
      ['https://acme.test/about', page('About', 'Our team builds widgets with care since 2020.')],
      ['https://acme.test/gone', page('Gone', 'Discontinued gizmo page with secret old price.')],
    ]);
    const fetchMock = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      const html = site.get(url);
      if (!html) return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }), text: async () => html } as any;
    }) as any;
    const changed: string[] = [];
    const scanner = new WebsiteScannerService(
      { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo, onKnowledgeChanged: (t: string) => changed.push(t) },
      { fetchImpl: fetchMock, allowPrivateHosts: true, dnsLookupImpl: fastDns },
    );
    const waitScan = async (id: string) => {
      for (let i = 0; i < 300; i++) {
        const scan = scanRepo.findById(id)!;
        if (scan.status === 'completed' || scan.status === 'failed') return scan;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('scan timeout');
    };

    const first = await waitScan(scanner.startScan(TENANT, 'https://acme.test/').id);
    expect(first.status).toBe('completed');
    expect(changed).toContain(TENANT);
    const chunksWith = (needle: string) =>
      (db.prepare('SELECT COUNT(*) c FROM kb_chunks WHERE tenant_id = ? AND content LIKE ?').get(TENANT, `%${needle}%`) as any).c;
    expect(chunksWith('Discontinued gizmo')).toBeGreaterThan(0);

    // Page removed from the site; complete rescan must sweep its chunks.
    site = new Map<string, string>([
      ['https://acme.test/', page('Home', 'Welcome to Acme, quality widgets for everyone.', '<a href="/about">About</a>')],
      ['https://acme.test/about', page('About', 'Our team builds widgets with care since 2020.')],
    ]);
    changed.length = 0;
    const second = await waitScan(scanner.startScan(TENANT, 'https://acme.test/').id);
    expect(second.status).toBe('completed');
    expect(chunksWith('Discontinued gizmo')).toBe(0);
    expect(changed).toContain(TENANT);

    // Partial (update-mode) scan never sweeps: re-add chunk, scan in
    // update mode with the page absent, chunk must survive.
    const kb = kbRepo.listByTenant(TENANT)[0];
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId: TENANT, filename: 'Gone',
      sourceType: 'url' as any, sourceUrl: 'https://acme.test/gone',
    });
    chunkRepo.insertMany(kb.id, TENANT, doc.id, [{ content: 'Discontinued gizmo returns', metadata: { sourceUrl: 'https://acme.test/gone' } }]);
    const third = await waitScan(scanner.startScan(TENANT, 'https://acme.test/', { crawlMode: 'update' }).id);
    expect(third.status).toBe('completed');
    expect(chunksWith('Discontinued gizmo')).toBeGreaterThan(0);
    clearTenantKnowledgeCache(TENANT);
  });
});

describe('sweep warning surfacing (batch F)', () => {
  it('blocked/mass-delete/failed sweeps all produce user-facing stale warnings', () => {
    expect(sweepBlockedWarning('crawl hit the page cap')).toContain('not purged (crawl hit the page cap)');
    expect(sweepBlockedWarning('crawl hit the page cap')).toContain('may be stale');
    expect(sweepMassDeleteWarning(7)).toContain('7 previously scanned page(s)');
    expect(sweepMassDeleteWarning(7)).toContain('may be stale');
    expect(SWEEP_FAILED_WARNING).toContain('could not be purged (cleanup failed)');
    expect(SWEEP_FAILED_WARNING).toContain('may be stale');
  });
});
