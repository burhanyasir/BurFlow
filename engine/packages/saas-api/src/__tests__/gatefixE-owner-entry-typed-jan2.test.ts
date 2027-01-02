/**
 * Gate-fix E (2027-01-02) — owner knowledge entry mints typed records.
 *
 * Root gap (homepage-feature-records-2027-01-02.md): typed minting ran
 * only inside the website scanner over crawled page text, so labelled
 * Feature:/Statement: blocks pasted by an owner into Knowledge
 * upload/FAQ/convert minted nothing. These tests pin the Route A wire:
 * owner entry -> syncTypedRecordsFromTexts[Async] with sourceKind
 * 'owner-entry' (confidence 1.0, ownerApproved), tenant-scoped,
 * mode-gated, and fail-safe (a sync throw never fails the upload).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, UnansweredQuestionRepository,
  getTypedRecords,
} from '@conversation-engine/saas-core';
import { createKnowledgeRoutes, type KnowledgeRouteDeps } from '../routes/knowledge';

const TENANT_A = 'tenant-gatefixe-a';
const TENANT_B = 'tenant-gatefixe-b';

// Exact drafted blocks (homepage-feature-records report §4).
const FEATURE_BLOCKS = [
  'Feature: Visitor signals',
  'Statement: Visitor signals in the dashboard include visitor counts, page journeys, dwell time, add-to-cart actions and purchases (bought), in aggregate only.',
  '',
  'Feature: Analytics dashboard',
  'Statement: Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys. Visitor behaviour is aggregate only, with no per-visitor records or replay.',
  '',
  'Feature: Visitor behaviour consent',
  'Statement: Visitor behaviour signals are recorded only after the visitor has given explicit consent, in aggregate only; owners only ever see aggregates, with no per-visitor records or replay.',
].join('\n');

// The unlabelled supplement prose that minted nothing before this wire
// and must still mint nothing (no prose mining).
const UNLABELLED_PROSE = [
  'Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys. Visitor behaviour is aggregate only, with no per-visitor records or replay.',
  'Visitor signals in the dashboard include visitor counts, page journeys, dwell time, add-to-cart actions and purchases (bought), in aggregate only.',
].join('\n');

function seedTenant(db: Database.Database, tenantId: string): string {
  const userRepo = new UserRepository(db as any);
  const owner = userRepo.create({
    email: `${tenantId}@test.com`, password: 'password123', name: 'Owner',
  });
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, ?, 'GateFix E', ?, '2026-01-01', '2026-01-01')`,
  ).run(tenantId, owner.id, tenantId);
  return owner.id;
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

function appFor(
  db: Database.Database,
  tenantId: string,
  ownerId: string,
  extraDeps: Partial<KnowledgeRouteDeps> = {},
): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: ownerId, tenantId, role: 'owner' };
    req.tenantId = tenantId;
    next();
  });
  app.use('/api/knowledge', createKnowledgeRoutes({
    db: db as any, embeddingDimension: 64, ...extraDeps,
  }));
  return app;
}

describe('gate-fix E: owner entry mints typed feature records', () => {
  let db: Database.Database;
  let ownerA: string;
  let ownerB: string;
  const prevMode = process.env.BURFLOW_TYPED_PLAN_MODE;

  beforeEach(() => {
    process.env.BURFLOW_TYPED_PLAN_MODE = 'shadow';
    db = createDatabase(':memory:');
    ensurePipelineTables(db);
    ownerA = seedTenant(db, TENANT_A);
    ownerB = seedTenant(db, TENANT_B);
  });

  afterEach(() => {
    if (prevMode === undefined) delete process.env.BURFLOW_TYPED_PLAN_MODE;
    else process.env.BURFLOW_TYPED_PLAN_MODE = prevMode;
  });

  it('FAQ paste of the drafted visitor-signals blocks mints 3 owner-approved feature records', async () => {
    const app = appFor(db, TENANT_A, ownerA);
    const res = await request(app, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt', content: FEATURE_BLOCKS,
    });
    expect(res.status).toBe(202);

    const features = getTypedRecords(db as any, TENANT_A)
      .filter((r) => r.kind === 'feature');
    expect(features).toHaveLength(3);
    expect(features.map((f) => f.title).sort()).toEqual([
      'Analytics dashboard', 'Visitor behaviour consent', 'Visitor signals',
    ]);
    for (const f of features) {
      expect(f.confidence).toBe(1.0);
      expect(f.ownerApproved).toBe(true);
      expect(f.sourceKind).toBe('owner-entry');
      if (f.kind === 'feature') expect(f.statement).toContain('aggregate only');
    }
  });

  it('document upload of labelled blocks mints feature records too', async () => {
    const app = appFor(db, TENANT_A, ownerA);
    const res = await request(app, 'POST', '/api/knowledge/upload', {
      filename: 'features.txt', sourceType: 'text', content: FEATURE_BLOCKS,
    });
    expect(res.status).toBe(202);
    const features = getTypedRecords(db as any, TENANT_A)
      .filter((r) => r.kind === 'feature');
    expect(features).toHaveLength(3);
    expect(features.every((f) => f.ownerApproved && f.confidence === 1.0)).toBe(true);
  });

  it('unanswered-convert answer carrying a labelled block mints it', async () => {
    const unansweredRepo = new UnansweredQuestionRepository(db as any);
    const gap = unansweredRepo.capture({
      tenantId: TENANT_A, conversationId: 'conv-1',
      question: 'Can you track visitors?', confidence: 0.2,
    });
    const app = appFor(db, TENANT_A, ownerA, { unansweredRepo });
    const res = await request(app, 'POST', `/api/knowledge/unanswered/${gap.id}/convert`, {
      answer: [
        'Yes — in aggregate only.',
        'Feature: Visitor signals',
        'Statement: Visitor signals in the dashboard include visitor counts, page journeys, dwell time, add-to-cart actions and purchases (bought), in aggregate only.',
      ].join('\n'),
    });
    expect(res.status).toBe(200);
    const features = getTypedRecords(db as any, TENANT_A)
      .filter((r) => r.kind === 'feature');
    expect(features).toHaveLength(1);
    expect(features[0].title).toBe('Visitor signals');
    expect(features[0].ownerApproved).toBe(true);
  });

  it('unlabelled prose mints nothing', async () => {
    const app = appFor(db, TENANT_A, ownerA);
    const res = await request(app, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt', content: UNLABELLED_PROSE,
    });
    expect(res.status).toBe(202);
    expect(getTypedRecords(db as any, TENANT_A)).toHaveLength(0);
  });

  it('other tenant is unaffected by an owner paste', async () => {
    const appA = appFor(db, TENANT_A, ownerA);
    const res = await request(appA, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt', content: FEATURE_BLOCKS,
    });
    expect(res.status).toBe(202);
    expect(getTypedRecords(db as any, TENANT_A)
      .filter((r) => r.kind === 'feature')).toHaveLength(3);
    expect(getTypedRecords(db as any, TENANT_B)).toHaveLength(0);
    void ownerB;
  });

  it('upload still succeeds when the typed sync throws', async () => {
    const app = appFor(db, TENANT_A, ownerA, {
      syncOwnerTypedRecords: () => { throw new Error('typed store exploded'); },
    });
    const res = await request(app, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt', content: FEATURE_BLOCKS,
    });
    expect(res.status).toBe(202);
    expect(res.body.documentId).toBeTruthy();
  });

  it('mode off is a strict no-op (rollback flag discipline unchanged)', async () => {
    process.env.BURFLOW_TYPED_PLAN_MODE = 'off';
    const app = appFor(db, TENANT_A, ownerA);
    const res = await request(app, 'POST', '/api/knowledge/upload/faq', {
      filename: 'faq.txt', content: FEATURE_BLOCKS,
    });
    expect(res.status).toBe(202);
    expect(getTypedRecords(db as any, TENANT_A)).toHaveLength(0);
  });
});
