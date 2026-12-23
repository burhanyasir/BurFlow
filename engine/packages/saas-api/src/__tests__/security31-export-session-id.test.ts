/**
 * Security31: the visitor session id is a bearer credential inside the
 * tenant (security26/27/30). Security27 stopped it leaving in webhook
 * payloads and alert email, but the owner export files still carried it
 * verbatim: leads CSV had a "Session ID" column, leads JSON and
 * conversations JSON embedded sessionId (incl. nested metadata), and
 * the dashboard conversations CSV/JSON download included it too. An
 * exported file is routinely shared/stored outside BurFlow (CRM import,
 * email, spreadsheet), so anyone holding the file could impersonate
 * the visitor. The same PII exports also lacked the private/no-store
 * cache headers the booking .ics export already sets, so browsers /
 * intermediaries could cache bulk visitor PII.
 * Dashboard-internal views keep sessionId (it is their join key);
 * only files that leave the building lose it. Lead/conversation ids
 * stay for correlation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, AuditLogRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { createConversationRoutes } from '../routes/conversations';
import { createAuditRoutes } from '../routes/audit';

const JWT_SECRET = '<redacted>';
const BEARER = 'session_bearer-do-not-export';

let db: any;
let leadRepo: LeadRepository;
let conversationRepo: ConversationRepository;
let messageRepo: MessageRepository;
let server: any;
let base: string;
let tenant: any;
let ownerToken: string;

async function request(path: string, token?: string) {
  const res = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, body, text, headers: res.headers };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  leadRepo = new LeadRepository(db);
  const auditRepo = new AuditLogRepository(db);

  const owner = userRepo.create({ email: 'owner@security31.test', password: 'password123', name: 'Owner' });
  tenant = tenantRepo.create({ name: 'Security31 Co', ownerId: owner.id });
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );

  leadRepo.create({
    tenantId: tenant.id, sessionId: BEARER, email: 'visitor@example.com', name: 'Visitor',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
    metadata: { sessionId: BEARER, note: 'keep-me' },
  } as any);
  const conv = conversationRepo.create(tenant.id, BEARER);
  messageRepo.create({
    conversationId: conv.id, tenantId: tenant.id, role: 'user',
    content: 'hello export', sequenceNumber: 1,
  });

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo));
  app.use('/api/conversations', auth, tenantGuard, createConversationRoutes(conversationRepo, messageRepo));
  app.use('/api/audit', auth, tenantGuard, createAuditRoutes(auditRepo));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security31 — export files carry no bearer session id and are no-store', () => {
  it('leads CSV export drops the Session ID column/value, keeps lead data, no-store', async () => {
    const res = await request('/api/leads/export', ownerToken);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(BEARER);
    expect(res.text.split('\r\n')[0]).not.toContain('Session ID');
    expect(res.text).toContain('visitor@example.com');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('leads JSON export strips sessionId recursively, keeps id/email/metadata, no-store', async () => {
    const res = await request('/api/leads/export?format=json', ownerToken);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(BEARER);
    expect(res.body[0].sessionId).toBeUndefined();
    expect(res.body[0].metadata.sessionId).toBeUndefined();
    expect(res.body[0].metadata.note).toBe('keep-me');
    expect(res.body[0].email).toBe('visitor@example.com');
    expect(res.body[0].id).toBeTruthy();
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('conversations JSON export strips sessionId, keeps messages/id, no-store', async () => {
    const res = await request('/api/conversations/export', ownerToken);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(BEARER);
    expect(res.body[0].sessionId).toBeUndefined();
    expect(res.body[0].id).toBeTruthy();
    expect(res.body[0].messages[0].content).toBe('hello export');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('audit CSV export is no-store + nosniff like the other PII exports', async () => {
    const res = await request('/api/audit/export', ownerToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('dashboard conversations CSV/JSON download builders omit sessionId', () => {
    const src = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..', 'frontend', 'src', 'hooks', 'useConversationIntelligence.ts'),
      'utf8',
    );
    const exportSection = src.slice(src.indexOf('export function exportSessionsJson'), src.indexOf('function downloadBlob'));
    expect(exportSection).not.toContain("'Session ID'");
    expect(exportSection).not.toContain('s.sessionId');
    expect(exportSection).toContain('sessionId: _sessionId');
  });

  it('control: dashboard-internal lead list still carries sessionId (join key)', async () => {
    const res = await request('/api/leads', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.leads[0].sessionId).toBe(BEARER);
  });
});
