/**
 * Security94 (sup-2232 Team6): admin sessions-list + lead-summary
 * batch message loads tenant-scoped — bacha scope #1 from
 * security93's report (hunt-1953-sec-queue), same class
 * security92 fixed for plan/queue and security91/93 fixed for
 * listByTenant/listActiveByTenant.
 *
 * GET /api/admin/sessions (admin.ts) batch-loaded each listed
 * conversation's transcript with
 * messageRepo.listByConversations(ids, 500) — no tenantId — and
 * fed it to buildSessionSummary; enrichLeadsBatched (GET /leads
 * + GET /followups) did the same for buildLeadSummary /
 * buildFollowUpSummary. The optional tenantId parameter already
 * exists (security92); these two callers never passed it, so a
 * planted cross-tenant message row inside this tenant's
 * conversation flipped its dashboard intel: turnCount,
 * hasIntel, buyingIntentDetected/Reason (quoting the planted
 * text), objections and funnel stage.
 *
 * Fix: pass req.tenantId / the enrichLeadsBatched tenantId at
 * both call sites. Legitimate data output is unchanged: exact
 * intel fields for own-tenant transcripts pinned below.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, ApiKeyRepository, AnalyticsRepository,
  SubscriptionRepository, LeadRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';

const SECRET = 'security94-test-secret';
const MIN = 60_000;

let db: any;
let server: any;
let base = '';
let tokenA = '';
let tokenB = '';

const now0 = Date.now();
const at = (minutesAgo: number) => new Date(now0 - minutesAgo * MIN).toISOString();

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security94.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec94 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token;
  tokenB = b.token;
  const tenantAId = a.tenantId;
  const tenantBId = b.tenantId;

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  type Msg = { role: string; content: string; tenantId?: string; seq: number };
  const conv = (tenantId: string, id: string, msgs: Msg[] = []) => {
    insertConv.run(id, tenantId, `sess-${id}`, at(1440), 'active', 'ai_managed', null);
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, m.tenantId || tenantId, m.role, m.content, m.seq, at(120 - m.seq),
    ));
  };

  // Tenant A: own transcript carries NO buying signal; the planted
  // cross-tenant pair would flip intent/objections/turnCount.
  conv(tenantAId, 'conv-planted', [
    { role: 'user', content: 'hello there', seq: 1 },
    { role: 'assistant', content: 'hi, how can I help today', seq: 2 },
    { role: 'user', content: 'I want to buy this but it is too expensive', seq: 3, tenantId: tenantBId },
    { role: 'assistant', content: 'planted reply', seq: 4, tenantId: tenantBId },
  ]);
  // Tenant A: conversation whose ONLY rows are planted cross-tenant.
  conv(tenantAId, 'conv-only-planted', [
    { role: 'user', content: 'how much does it cost to buy', seq: 1, tenantId: tenantBId },
    { role: 'assistant', content: 'planted reply', seq: 2, tenantId: tenantBId },
  ]);
  // Tenant A: legitimate buying transcript — intel must stay exact.
  conv(tenantAId, 'conv-legit', [
    { role: 'user', content: 'how much does it cost', seq: 1 },
    { role: 'assistant', content: 'it is listed on the page', seq: 2 },
  ]);
  // Tenant B: its own legitimate conversation, unaffected either way.
  conv(tenantBId, 'conv-b', [
    { role: 'user', content: 'hello from b', seq: 1 },
    { role: 'assistant', content: 'hi b', seq: 2 },
  ]);

  const mkLead = (tenantId: string, convId: string) => leadRepo.create({
    tenantId, sessionId: `sess-${convId}`, conversationId: convId,
    email: `${convId}@security94.test`, qualificationStatus: 'unqualified' as any,
    leadScore: 10, buyingIntent: 'low' as any, source: 'chat' as any,
  });
  mkLead(tenantAId, 'conv-planted');
  mkLead(tenantAId, 'conv-legit');

  const app = express();
  app.use(express.json());
  app.use(
    '/api/admin',
    authMiddleware(SECRET),
    requireTenant(tenantRepo),
    createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db),
      new SubscriptionRepository(db), messageRepo, leadRepo,
      new HandoffRequestRepository(db),
    ),
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const get = async (path: string, token: string) => {
  const res = await fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: await res.json() as any };
};

describe('security94 admin batch tenant scope', () => {
  it('sessions list: planted rows do not flip intel', async () => {
    const { status, body } = await get('/api/admin/sessions', tokenA);
    expect(status).toBe(200);
    const planted = body.sessions.find((s: any) => s.sessionId === 'conv-planted');
    expect(planted).toBeTruthy();
    expect(planted.turnCount).toBe(1);
    expect(planted.hasIntel).toBe(true);
    expect(planted.buyingIntentDetected).toBe(false);
    expect(planted.buyingIntentReason).toBeNull();
    expect(planted.objections).toEqual([]);
  });

  it('sessions list: only-planted conversation has no intel', async () => {
    const { body } = await get('/api/admin/sessions', tokenA);
    const only = body.sessions.find((s: any) => s.sessionId === 'conv-only-planted');
    expect(only).toBeTruthy();
    expect(only.turnCount).toBe(0);
    expect(only.hasIntel).toBe(false);
    expect(only.buyingIntentDetected).toBe(false);
    expect(only.objections).toEqual([]);
  });

  it('sessions list: legitimate intel exact + total pinned', async () => {
    const { body } = await get('/api/admin/sessions', tokenA);
    expect(body.total).toBe(3);
    const legit = body.sessions.find((s: any) => s.sessionId === 'conv-legit');
    expect(legit.turnCount).toBe(1);
    expect(legit.hasIntel).toBe(true);
    expect(legit.buyingIntentDetected).toBe(true);
    expect(legit.buyingIntentReason).toContain('Pricing inquiry');
    expect(legit.objections).toEqual(['Pricing / High Cost']);
  });

  it('leads list: planted rows do not flip lead intel/score', async () => {
    const { status, body } = await get('/api/admin/leads', tokenA);
    expect(status).toBe(200);
    expect(body.total).toBe(2);
    const planted = body.leads.find((l: any) => l.sessionId === 'conv-planted');
    expect(planted).toBeTruthy();
    expect(planted.turnCount).toBe(1);
    expect(planted.buyingIntentDetected).toBe(false);
    expect(planted.objections).toEqual([]);
    // conversationScore rides the captured lead score (10 -> 1)
    expect(planted.conversationScore).toBe(1);
    const legit = body.leads.find((l: any) => l.sessionId === 'conv-legit');
    expect(legit.buyingIntentDetected).toBe(true);
    expect(legit.conversationScore).toBe(1);
  });

  it('tenant B view unaffected', async () => {
    const { body } = await get('/api/admin/sessions', tokenB);
    expect(body.total).toBe(1);
    expect(body.sessions[0].sessionId).toBe('conv-b');
    expect(body.sessions[0].turnCount).toBe(1);
    expect(body.sessions[0].buyingIntentDetected).toBe(false);
  });
});
