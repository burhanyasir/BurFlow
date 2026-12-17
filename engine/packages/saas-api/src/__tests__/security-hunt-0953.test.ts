import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createHmac } from 'crypto';
import {
  createDatabase, UserRepository, TenantRepository, TeamMemberRepository,
  LeadRepository, ConversationRepository, MessageRepository, UsageRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { createConversationRoutes } from '../routes/conversations';
import { createActionInboxRoutes } from '../routes/action-inbox';
import { createPublicRoutes } from '../routes/public';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import {
  resolvePublicDbHost, pinnedPostgresPoolConfig,
} from '../services/db-connector';

// Security hunt 2026-12-17 regressions: viewer bulk-PII gates, public
// lead field caps, WhatsApp replay dedup, DB-connector SSRF pinning.

const TEST_DB = join(__dirname, '__test_security_hunt_0953__.db');
const JWT_SECRET = 'security-hunt-test-secret-0123456789abcdef';
const WA_SECRET = 'wa-hunt-secret';

let db: Database.Database;
let app: express.Express;
let tenantId = '';
let ownerToken = '';
let viewerToken = '';
let supportToken = '';
let waSends = 0;

async function request(method: string, path: string, body?: any, token?: string, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* raw */ }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const teamRepo = new TeamMemberRepository(db);
  const leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);

  const owner = userRepo.create({ email: 'hunt-owner@test.com', password: 'password123', name: 'Owner' });
  const tenant = tenantRepo.create({ name: 'Hunt Co', ownerId: owner.id });
  tenantId = tenant.id;
  const viewer = userRepo.create({ email: 'hunt-viewer@test.com', password: 'password123', name: 'Viewer' });
  teamRepo.add(tenantId, viewer.id, viewer.email, viewer.name, 'viewer', owner.id);
  const support = userRepo.create({ email: 'hunt-support@test.com', password: 'password123', name: 'Support' });
  teamRepo.add(tenantId, support.id, support.email, support.name, 'support_agent', owner.id);

  const { generateToken } = await import('@conversation-engine/saas-core');
  ownerToken = generateToken({ sub: owner.id, email: owner.email, name: owner.name, tenantId, role: 'owner', tv: 0 }, JWT_SECRET);
  // Stale owner-stamped claim for the viewer: DB role must win.
  viewerToken = generateToken({ sub: viewer.id, email: viewer.email, name: viewer.name, tenantId, role: 'owner', tv: 0 }, JWT_SECRET);
  supportToken = generateToken({ sub: support.id, email: support.email, name: support.name, tenantId, role: 'support_agent', tv: 0 }, JWT_SECRET);

  leadRepo.create({ tenantId, sessionId: 's1', email: 'lead@test.com', name: 'Lead', qualificationStatus: 'unqualified', leadScore: 0, buyingIntent: 'low', source: 'form' } as any);
  conversationRepo.create(tenantId, 'sess-1');

  const a = express();
  a.use(express.json({ limit: '10mb', verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const guard = requireTenant(tenantRepo);
  a.use('/api/leads', auth, guard, createLeadRoutes(leadRepo));
  a.use('/api/conversations', auth, guard, createConversationRoutes(conversationRepo, messageRepo));
  a.use('/api/admin/action-inbox', auth, guard, createActionInboxRoutes(db));
  a.use('/api/public', createPublicRoutes(leadRepo, tenantRepo));
  a.use('/api/webhooks/whatsapp', createWhatsAppRoutes({
    conversationRepo, messageRepo, usageRepo: new UsageRepository(db),
    tenantId, appSecret: WA_SECRET, verifyToken: 'vt', phoneNumberId: '1',
    whatsappClient: { sendWhatsAppMessage: async () => { waSends++; return { ok: true }; } } as any,
  }));
  app = a;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('viewer cannot read bulk visitor PII', () => {
  it.each([
    '/api/leads',
    '/api/conversations',
    '/api/admin/action-inbox',
  ])('viewer 403, support 200 on %s', async (path) => {
    expect((await request('GET', path, undefined, viewerToken)).status).toBe(403);
    expect((await request('GET', path, undefined, supportToken)).status).toBe(200);
    expect((await request('GET', path, undefined, ownerToken)).status).toBe(200);
  });
});

describe('public lead field caps', () => {
  it('rejects oversized / non-string free-text fields', async () => {
    const big = await request('POST', '/api/public/leads', {
      source: 'contact', name: 'A', email: 'a@test.com', message: 'x'.repeat(5001),
    });
    expect(big.status).toBe(400);
    const obj = await request('POST', '/api/public/leads', {
      source: 'contact', name: 'A', email: 'a@test.com', company: { nested: true },
    });
    expect(obj.status).toBe(400);
  });
});

describe('WhatsApp replay dedup', () => {
  it('same signed message id processed once', async () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ id: '1', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '16505558888', phone_number_id: '1' },
        messages: [{ from: '15551234567', id: 'wamid.hunt.1', timestamp: '1', type: 'text', text: { body: 'I have chest pain' } }],
      } }] }],
    };
    const sig = 'sha256=' + createHmac('sha256', WA_SECRET).update(JSON.stringify(payload)).digest('hex');
    const first = await request('POST', '/api/webhooks/whatsapp', payload, undefined, { 'X-Hub-Signature-256': sig });
    const replay = await request('POST', '/api/webhooks/whatsapp', payload, undefined, { 'X-Hub-Signature-256': sig });
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(waSends).toBe(1);
  });
});

describe('DB connector SSRF leftovers', () => {
  it('rejects host-override query params', async () => {
    await expect(resolvePublicDbHost(
      'postgres://u:p@db.example.com:5432/app?host=169.254.169.254',
      { lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }] },
    )).rejects.toThrow(/not allowed/);
    await expect(resolvePublicDbHost(
      'postgres://u:p@db.example.com/app?options=-c%20search_path%3Dx',
      { lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }] },
    )).rejects.toThrow(/not allowed/);
  });

  it('returns validated addresses and pins pool host to them', async () => {
    const { addresses } = await resolvePublicDbHost(
      'postgres://u:p@db.example.com:5432/app?sslmode=require',
      { lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }] },
    );
    expect(addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    const cfg = pinnedPostgresPoolConfig(
      'postgres://u:p@db.example.com:5432/app?sslmode=require', addresses,
    ) as any;
    expect(cfg.host).toBe('93.184.216.34');
    expect(cfg.ssl.servername).toBe('db.example.com');
    expect(cfg.database).toBe('app');
  });

  it('still rejects private DNS answers', async () => {
    await expect(resolvePublicDbHost(
      'postgres://u:p@db.example.com/app',
      { lookupImpl: async () => [{ address: '10.0.0.5', family: 4 }] },
    )).rejects.toThrow(/private/);
  });
});
