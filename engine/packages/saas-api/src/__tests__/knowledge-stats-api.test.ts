import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { createAdminRoutes } from '../routes/admin';

// Regression: scanner rows carry status 'completed', uploads 'published'.
// The monitoring stats counted only 'published' (Indexed showed 1 with 50
// scanned pages indexed) and the documents Published filter exact-matched
// 'published', hiding every scanned page. Stats and filter buckets must
// treat both statuses as indexed, and 'processing' as its whole bucket.

let db: any;
let app: express.Express;
let tenantId: string;

function request(path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method: 'GET' },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);

  const owner = userRepo.create({ email: 'stats-owner@test.com', password: 'password123', name: 'Stats Owner' });
  const tenant = tenantRepo.create({ name: 'Stats Tenant', ownerId: owner.id });
  tenantId = tenant.id;
  const kb = kbRepo.create(tenantId, 'Website: example.test');

  const addDoc = (filename: string, status: string) => {
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId, filename, sourceType: 'url' as any,
      sourceUrl: `https://example.test/${filename}`,
    });
    docRepo.updateStatus(doc.id, status as any);
  };
  addDoc('scanned-a', 'completed');
  addDoc('scanned-b', 'completed');
  addDoc('uploaded', 'published');
  addDoc('broken', 'failed');
  addDoc('waiting', 'pending');
  addDoc('queued-doc', 'queued');

  app = express();
  app.use(express.json());
  app.use('/api/admin', (req: any, _res: any, next: any) => {
    req.user = { sub: owner.id, email: owner.email, name: owner.name, tenantId, role: 'owner' };
    req.tenantId = tenantId;
    next();
  }, createAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    kbRepo, docRepo, new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
  ));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('knowledge stats and document filters', () => {
  it('monitoring counts completed scanner rows as indexed', async () => {
    const res = await request('/api/admin/knowledge/monitoring');
    expect(res.status).toBe(200);
    expect(res.body.totalDocuments).toBe(6);
    expect(res.body.indexedDocuments).toBe(3);
    expect(res.body.failedDocuments).toBe(1);
    expect(res.body.processingDocuments).toBe(2);
    expect(res.body.coveragePercent).toBe(50);
  });

  it('Published filter returns completed and published rows', async () => {
    const res = await request('/api/admin/knowledge/documents?status=published');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.documents.map((d: any) => d.filename).sort())
      .toEqual(['scanned-a', 'scanned-b', 'uploaded']);
  });

  it('completed and indexed aliases return the same indexed bucket', async () => {
    for (const alias of ['completed', 'indexed']) {
      const res = await request(`/api/admin/knowledge/documents?status=${alias}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(3);
    }
  });

  it('Processing filter returns the whole in-flight bucket', async () => {
    const res = await request('/api/admin/knowledge/documents?status=processing');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.documents.map((d: any) => d.filename).sort())
      .toEqual(['queued-doc', 'waiting']);
  });

  it('embedding-status sees completed rows as published', async () => {
    const res = await request('/api/admin/knowledge/embedding-status');
    expect(res.status).toBe(200);
    expect(res.body.lastPublishedAt).toBeTruthy();
  });
});
