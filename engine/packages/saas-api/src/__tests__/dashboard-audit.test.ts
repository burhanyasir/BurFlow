import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository, UnansweredQuestionRepository,
  UnansweredQuestionClusterRepository, KnowledgeSuggestionRepository,
  CitationAnalyticsRepository, ConversationInsightsRepository,
  SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createAdminRoutes } from '../routes/admin';
import { createActivationRoutes } from '../routes/admin-activation';

// Dashboard audit regressions: cross-tenant unanswered mutation (IDOR),
// deleted knowledge staying retrievable/counted, signup contract shape.

let db: any;
let app: express.Express;
let tenantA: string;
let tenantB: string;
let ownerA: any;
let docId: string;
let foreignQuestionId: string;
let ownQuestionId: string;

function request(method: string, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method },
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
  const unansweredRepo = new UnansweredQuestionRepository(db);

  ownerA = userRepo.create({ email: 'dash-a@test.com', password: 'password123', name: 'Dash A' });
  const ownerB = userRepo.create({ email: 'dash-b@test.com', password: 'password123', name: 'Dash B' });
  tenantA = tenantRepo.create({ name: 'Tenant A', ownerId: ownerA.id }).id;
  tenantB = tenantRepo.create({ name: 'Tenant B', ownerId: ownerB.id }).id;

  const kb = kbRepo.create(tenantA, 'Website: example.test');
  const doc = docRepo.create({
    knowledgeBaseId: kb.id, tenantId: tenantA, filename: 'secret-page',
    sourceType: 'url' as any, sourceUrl: 'https://example.test/secret',
  });
  docId = doc.id;
  docRepo.updateStatus(doc.id, 'published' as any);
  db.prepare(
    'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('chunk-1', doc.id, kb.id, tenantA, 'deleted secret content', '{}', new Date().toISOString());

  foreignQuestionId = unansweredRepo.create({
    tenantId: tenantB, conversationId: 'conv-b', question: 'foreign question', confidence: 0.1,
  }).id;
  ownQuestionId = unansweredRepo.create({
    tenantId: tenantA, conversationId: 'conv-a', question: 'own question', confidence: 0.1,
  }).id;

  const signupRepo = new SignupEventRepository(db);
  signupRepo.create({
    email: 'new@test.com', name: 'New User', companyName: 'New Co',
    websiteUrl: 'https://new.example', plan: 'free',
  });
  (globalThis as any).__signupRepo = signupRepo;

  app = express();
  app.use(express.json());
  const asOwnerA = (req: any, _res: any, next: any) => {
    req.user = { sub: ownerA.id, email: ownerA.email, name: ownerA.name, tenantId: tenantA, role: 'owner' };
    req.tenantId = tenantA;
    next();
  };
  app.use('/api/admin', asOwnerA, createAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    kbRepo, docRepo, new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
  ));
  app.use('/api/admin', asOwnerA, createActivationRoutes(
    unansweredRepo, new UnansweredQuestionClusterRepository(db),
    new KnowledgeSuggestionRepository(db), new CitationAnalyticsRepository(db),
    new ConversationInsightsRepository(db), tenantRepo, new UsageRepository(db),
    new SubscriptionRepository(db), new ConversationRepository(db),
    new MessageRepository(db),
  ));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('dashboard audit fixes', () => {
  it('cannot resolve another tenant unanswered question', async () => {
    const res = await request('PUT', `/api/admin/unanswered/${foreignQuestionId}/resolve`);
    expect(res.status).toBe(404);
    const own = await request('PUT', `/api/admin/unanswered/${ownQuestionId}/resolve`);
    expect(own.status).toBe(200);
  });

  it('deleting a document removes chunks and excludes it from counts', async () => {
    const res = await request('DELETE', `/api/admin/knowledge/documents/${docId}`);
    expect(res.status).toBe(200);
    const chunks = db.prepare('SELECT COUNT(*) as c FROM kb_chunks WHERE document_id = ?').get(docId);
    expect(chunks.c).toBe(0);
    const docs = await request('GET', '/api/admin/knowledge/documents');
    expect(docs.body.documents.map((d: any) => d.id)).not.toContain(docId);
    const monitoring = await request('GET', '/api/admin/knowledge/monitoring');
    expect(monitoring.body.totalDocuments).toBe(0);
  });

  it('signup list returns the dashboard contract shape', () => {
    const repo = (globalThis as any).__signupRepo as SignupEventRepository;
    const { items } = repo.list({});
    expect(items[0].company).toBe('New Co');
    expect(items[0].website).toBe('https://new.example');
    expect(items[0].createdAt).toBeTruthy();
    expect(items[0].scanned).toBeNull();
  });
});
