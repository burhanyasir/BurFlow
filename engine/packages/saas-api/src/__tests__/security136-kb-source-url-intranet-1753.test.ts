/**
 * Security136: KB document sourceUrl stored-URL residual of the
 * security131-135 intranet class.
 *
 * POST /knowledge-bases/:id/documents fenced sourceUrl only to
 * http(s) without embedded credentials, so
 * `http://192.168.1.1/admin/reboot`, `http://169.254.169.254/`,
 * `http://127.0.0.1:2375/...` and `https://router.local/...` were
 * stored verbatim and handed back by GET .../documents and the
 * admin document list as a clickable dashboard link for other staff
 * (agency admins manage client workspaces), and the admin retry
 * path enqueued a server-side crawl of the stored private URL.
 * Every other stored URL (widget/agency/tenant branding images,
 * profile avatar, tenant website) already requires a public host.
 *
 * Fix: write side requires a public http(s) host (literal-host
 * check, same residual as security131-135); document list reads
 * drop legacy private sourceUrls; retry refuses a legacy private
 * sourceUrl instead of enqueueing a crawl of it. Public source
 * URLs stay byte-identical.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { createKnowledgeBaseRoutes } from '../routes/knowledge-base';
import { createAdminRoutes } from '../routes/admin';

const TEST_DB = join(__dirname, '__test_security136__.db');
let TENANT = '';

let db: any;
let app: express.Express;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let kbId: string;
const enqueued: any[] = [];

function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const owner = new UserRepository(db).create({ email: 'sec136@test.com', password: 'password123', name: 'Sec136' });
  TENANT = new TenantRepository(db).create({ name: 'Sec136 Co', ownerId: owner.id }).id;
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  const kb = kbRepo.create(TENANT, 'Sec136 KB');
  kbId = kb.id;
  const fakeQueue = { enqueueCrawl: (o: any) => { enqueued.push(o); return { id: 'job-sec136' }; } };
  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: 'user-sec136', tenantId: TENANT, role: 'owner' };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/knowledge-bases', createKnowledgeBaseRoutes(kbRepo, docRepo));
  app.use('/api/admin', createAdminRoutes(
    new UserRepository(db), { roleForUser: () => 'owner' } as any,
    new ConversationRepository(db), new UsageRepository(db), kbRepo, docRepo,
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
    fakeQueue as any,
  ));
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('security136 KB document sourceUrl intranet URL', () => {
  it('control: a public https sourceUrl is accepted and returned verbatim', async () => {
    const res = await request('POST', `/api/knowledge-bases/${kbId}/documents`, {
      filename: 'pricing.html', sourceType: 'url', sourceUrl: 'https://acme.example.com/pricing',
    });
    expect(res.status).toBe(201);
    expect(res.body.document.sourceUrl).toBe('https://acme.example.com/pricing');
  });

  it('private/loopback/link-local/local sourceUrls are refused, nothing stored', async () => {
    for (const sourceUrl of [
      'http://192.168.1.1/admin/reboot',
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:2375/v1.24/containers/json',
      'https://router.local/admin',
      'https://nas.internal/share',
      'http://[::ffff:127.0.0.1]/admin',
      'http://10.0.0.5/internal',
    ]) {
      const res = await request('POST', `/api/knowledge-bases/${kbId}/documents`, {
        filename: 'evil.html', sourceType: 'url', sourceUrl,
      });
      expect(res.status, sourceUrl).toBe(400);
    }
    const docs = docRepo.listByKnowledgeBase(kbId, TENANT);
    expect(docs.map((d: any) => d.sourceUrl)).toEqual(['https://acme.example.com/pricing']);
  });

  it('legacy stored private sourceUrl is dropped on list reads and retry refuses to crawl it', async () => {
    const legacy = docRepo.create({
      knowledgeBaseId: kbId, tenantId: TENANT, filename: 'legacy.html',
      sourceType: 'url', sourceUrl: 'http://192.168.1.1/admin/reboot',
    } as any);

    const list = await request('GET', `/api/knowledge-bases/${kbId}/documents`);
    expect(list.status).toBe(200);
    const listed = list.body.documents.find((d: any) => d.id === legacy.id);
    expect(listed).toBeTruthy();
    expect(listed.sourceUrl ?? null).toBeNull();

    const adminList = await request('GET', '/api/admin/knowledge/documents');
    expect(adminList.status).toBe(200);
    const adminListed = adminList.body.documents.find((d: any) => d.id === legacy.id);
    expect(adminListed).toBeTruthy();
    expect(adminListed.sourceUrl ?? null).toBeNull();
    // Public control still verbatim in the same payload.
    expect(adminList.body.documents.some((d: any) => d.sourceUrl === 'https://acme.example.com/pricing')).toBe(true);

    enqueued.length = 0;
    const retry = await request('POST', `/api/admin/knowledge/documents/${legacy.id}/retry`, {});
    expect(retry.status).toBe(409);
    expect(enqueued).toEqual([]);
  });
});
