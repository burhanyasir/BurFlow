/**
 * Privacy / data-lifecycle routes: account deletion, lead and
 * conversation erasure + export, audit-log secret redaction, and the
 * knowledge-pipeline purge on workspace deletion.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WebhookRepository,
  WebhookDeliveryRepository, AuditLogRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAccountRoutes } from '../routes/account';
import { createTenantRoutes } from '../routes/tenants';
import { createLeadRoutes } from '../routes/leads';
import { createConversationRoutes } from '../routes/conversations';
import { createWebhookRoutes } from '../routes/webhooks';
import { createAuditRoutes, redactAuditDetails } from '../routes/audit';

const JWT_SECRET = 'privacy-lifecycle-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let conversationRepo: ConversationRepository;
let messageRepo: MessageRepository;
let leadRepo: LeadRepository;
let auditRepo: AuditLogRepository;
let server: any;
let base: string;

let owner: any;
let tenant: any;
let ownerToken: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers, text };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  leadRepo = new LeadRepository(db);
  auditRepo = new AuditLogRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const deliveryRepo = new WebhookDeliveryRepository(db);

  owner = userRepo.create({ email: 'owner@privacy.test', password: 'password123', name: 'Owner' });
  tenant = tenantRepo.create({ name: 'Privacy Co', ownerId: owner.id });
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/account', auth, createAccountRoutes(userRepo, tenantRepo, { knowledgeDb: db }));
  app.use('/api/tenants', auth, tenantGuard, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { knowledgeDb: db }));
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo, webhookRepo, deliveryRepo));
  app.use('/api/conversations', auth, tenantGuard, createConversationRoutes(conversationRepo, messageRepo));
  app.use('/api/webhooks', auth, tenantGuard, createWebhookRoutes(webhookRepo, deliveryRepo, auditRepo));
  app.use('/api/audit', auth, tenantGuard, createAuditRoutes(auditRepo));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('lead + conversation erasure and export', () => {
  it('exports conversations with messages and honest truncation headers', async () => {
    const conv = conversationRepo.create(tenant.id, 'sess-export');
    messageRepo.create({
      conversationId: conv.id, tenantId: tenant.id, role: 'user',
      content: 'hello export', sequenceNumber: 1,
    });
    const res = await request('GET', '/api/conversations/export', undefined, ownerToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-truncated')).toBe('false');
    const exported = res.body.find((c: any) => c.id === conv.id);
    expect(exported).toBeTruthy();
    expect(exported.messages[0].content).toBe('hello export');
  });

  it('deletes a lead and a conversation, tenant-scoped', async () => {
    const lead = leadRepo.create({
      tenantId: tenant.id, sessionId: 'sess-erase', email: 'erase@example.com', name: 'Erase Me',
    } as any);
    const del = await request('DELETE', `/api/leads/${lead.id}`, undefined, ownerToken);
    expect(del.status).toBe(204);
    expect(leadRepo.findById(lead.id)).toBeNull();
    const again = await request('DELETE', `/api/leads/${lead.id}`, undefined, ownerToken);
    expect(again.status).toBe(404);

    const conv = conversationRepo.create(tenant.id, 'sess-erase');
    const delConv = await request('DELETE', `/api/conversations/${conv.id}`, undefined, ownerToken);
    expect(delConv.status).toBe(204);
    expect(conversationRepo.findById(conv.id)).toBeNull();
  });
});

describe('audit secret redaction', () => {
  it('redacts webhook URL paths in audit details', () => {
    const details = 'Webhook created for URL: https://hooks.slack.com/services/T000/B000/secretpath';
    const redacted = redactAuditDetails(details);
    expect(redacted).toContain('hooks.slack.com');
    expect(redacted).not.toContain('secretpath');
    expect(redactAuditDetails('plain text')).toBe('plain text');
  });

  it('webhook creation audits the host only, never the secret URL', async () => {
    const secretUrl = 'https://hooks.example.com/services/very-secret-path';
    const res = await request('POST', '/api/webhooks',
      { url: secretUrl, events: ['lead.captured'] }, ownerToken);
    expect(res.status).toBe(201);
    const audit = await request('GET', '/api/audit', undefined, ownerToken);
    expect(audit.status).toBe(200);
    expect(JSON.stringify(audit.body)).not.toContain('very-secret-path');
    const exported = await request('GET', '/api/audit/export', undefined, ownerToken);
    expect(exported.text).not.toContain('very-secret-path');
  });
});

describe('workspace deletion purges the knowledge pipeline', () => {
  it('removes snapshot/vector rows for the deleted tenant', async () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_snapshots (
        knowledge_version INTEGER NOT NULL, tenant_id TEXT NOT NULL,
        chunk_data TEXT NOT NULL, PRIMARY KEY (knowledge_version, tenant_id)
      );
      CREATE TABLE IF NOT EXISTS knowledge_vectors (
        chunk_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, content TEXT NOT NULL
      );
    `);
    const victim = userRepo.create({ email: 'victim@privacy.test', password: 'password123', name: 'Victim' });
    const victimTenant = tenantRepo.create({ name: 'Victim Co', ownerId: victim.id });
    db.prepare('INSERT INTO knowledge_snapshots VALUES (1, ?, ?)').run(victimTenant.id, '[{"content":"secret"}]');
    db.prepare('INSERT INTO knowledge_vectors VALUES (?, ?, ?)').run('vc-1', victimTenant.id, 'secret chunk');
    const token = generateToken(
      { sub: victim.id, email: victim.email, name: victim.name, tenantId: victimTenant.id, role: 'owner' },
      JWT_SECRET,
    );
    const res = await request('DELETE', `/api/tenants/${victimTenant.id}`, { password: 'password123' }, token);
    expect(res.status).toBe(200);
    const snaps = db.prepare('SELECT COUNT(*) AS c FROM knowledge_snapshots WHERE tenant_id = ?').get(victimTenant.id);
    const vecs = db.prepare('SELECT COUNT(*) AS c FROM knowledge_vectors WHERE tenant_id = ?').get(victimTenant.id);
    expect(snaps.c).toBe(0);
    expect(vecs.c).toBe(0);
  });
});

describe('account deletion', () => {
  it('requires password confirmation (typed email alone is rejected for password accounts)', async () => {
    const res = await request('DELETE', '/api/account', {}, ownerToken);
    expect(res.status).toBe(400);
    // The email is inside the JWT payload: typing it must not confirm
    // deletion for an account that has a usable password.
    const emailOnly = await request('DELETE', '/api/account',
      { confirmEmail: 'owner@privacy.test' }, ownerToken);
    expect(emailOnly.status).toBe(400);
    expect(userRepo.findById(owner.id)).not.toBeNull();
  });

  it('deletes owned workspaces and the account with password confirmation', async () => {
    const res = await request('DELETE', '/api/account',
      { password: 'password123' }, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.workspacesDeleted).toBe(1);
    expect(userRepo.findById(owner.id)).toBeNull();
    expect(tenantRepo.findById(tenant.id)).toBeNull();
  });
});
