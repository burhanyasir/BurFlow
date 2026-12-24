/**
 * Security38: POST /api/admin/unanswered/record stored raw client
 * values with no validation at all. `question` was unbounded (up to
 * the authed body limit per row, echoed by GET /unanswered which has
 * no LIMIT, and fed to topic derivation), a missing/object question
 * 500'd on .slice/.trim instead of 400ing, `confidence` accepted any
 * value (999/-5 skew cluster avg_confidence and stats AVG, a string/
 * object 500'd on the SQLite binder), and `conversationId` was any
 * string at all — a foreign tenant's conversation id could be planted
 * into this tenant's gap list. The only real producer is internal
 * (chat.ts capture(), question sliced to 500, confidence 0.15, real
 * conversation id) and no frontend caller exists, so generous bounds
 * cannot break a real caller. Invalid = 400 and nothing is written;
 * normal payloads unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, SubscriptionRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { createActivationRoutes } from '../routes/admin-activation';

let db: any;
let app: express.Express;
let unansweredRepo: UnansweredQuestionRepository;
let TENANT = '';
let CONV = '';
let FOREIGN_CONV = '';

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({
    email: 'owner@sec38.example', password: 'password123', name: 'Sec38 Owner',
  });
  TENANT = tenantRepo.create({
    name: 'Sec38 Co', ownerId: owner.id, notificationEmail: owner.email,
  }).id;
  const otherOwner = userRepo.create({
    email: 'other@sec38.example', password: 'password123', name: 'Sec38 Other',
  });
  const otherTenant = tenantRepo.create({
    name: 'Sec38 Other Co', ownerId: otherOwner.id, notificationEmail: otherOwner.email,
  }).id;
  const conversationRepo = new ConversationRepository(db);
  CONV = conversationRepo.create(TENANT, 'sec38-session').id;
  FOREIGN_CONV = conversationRepo.create(otherTenant, 'sec38-foreign-session').id;
  unansweredRepo = new UnansweredQuestionRepository(db);
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = TENANT;
    req.user = { sub: owner.id, role: 'owner', name: 'Sec38 Owner' };
    next();
  });
  a.use('/api/admin', createActivationRoutes(
    unansweredRepo,
    new UnansweredQuestionClusterRepository(db),
    new KnowledgeSuggestionRepository(db),
    new CitationAnalyticsRepository(db),
    new ConversationInsightsRepository(db),
    tenantRepo, new UsageRepository(db), new SubscriptionRepository(db),
    conversationRepo, new MessageRepository(db),
  ));
  app = a;
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security38 unanswered record validation', () => {
  it('normal payload still works, absent confidence defaults to 0', async () => {
    const ok = await request('POST', '/api/admin/unanswered/record', {
      conversationId: CONV, question: 'Do you ship to Lahore?', confidence: 0.15,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.question).toBe('Do you ship to Lahore?');
    expect(ok.body.confidence).toBe(0.15);
    const noConf = await request('POST', '/api/admin/unanswered/record', {
      conversationId: CONV, question: 'What are your hours?',
    });
    expect(noConf.status).toBe(201);
    expect(noConf.body.confidence).toBe(0);
  });

  it('question must be a bounded non-empty string', async () => {
    const before = unansweredRepo.listByTenant(TENANT).length;
    for (const body of [
      { conversationId: CONV, question: 'x'.repeat(50000) },
      { conversationId: CONV, question: { evil: 1 } },
      { conversationId: CONV, question: 42 },
      { conversationId: CONV, question: '   ' },
      { conversationId: CONV },
    ]) {
      expect((await request('POST', '/api/admin/unanswered/record', body)).status).toBe(400);
    }
    expect(unansweredRepo.listByTenant(TENANT).length).toBe(before);
  });

  it('confidence must be a finite number in [0,1]', async () => {
    const before = unansweredRepo.listByTenant(TENANT).length;
    for (const confidence of [999, -5, 'high', { evil: 1 }, true]) {
      expect((await request('POST', '/api/admin/unanswered/record', {
        conversationId: CONV, question: 'Valid question?', confidence,
      })).status).toBe(400);
    }
    expect(unansweredRepo.listByTenant(TENANT).length).toBe(before);
  });

  it('conversationId must be a real conversation of this tenant', async () => {
    const before = unansweredRepo.listByTenant(TENANT).length;
    for (const body of [
      { conversationId: FOREIGN_CONV, question: 'Foreign?' },
      { conversationId: 'not-an-id', question: 'Bad id?' },
      { conversationId: 'x'.repeat(5000), question: 'Huge id?' },
      { conversationId: 42, question: 'Numeric id?' },
      { question: 'No conversation?' },
    ]) {
      expect((await request('POST', '/api/admin/unanswered/record', body)).status).toBe(400);
    }
    expect(unansweredRepo.listByTenant(TENANT).length).toBe(before);
  });
});
