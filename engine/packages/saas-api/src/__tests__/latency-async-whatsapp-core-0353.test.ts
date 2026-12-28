import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, AsyncSqliteDatabase,
  ConversationRepository, MessageRepository, UsageRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));
const executePipelineMock = vi.mocked(executePipeline);

// Latency hunt 0353: lat0253 moved WhatsApp LEAD writes to the async
// pool and named the residual — the route still ran conversation
// find/create/increment, message create, usage increment and the
// widget-config get on the sync Atomics.wait bridge, and the prod
// quota closure in index.ts still read subscription + usage sync.
// Every WhatsApp turn therefore froze widget visitors/chat/health
// probes on the bridge several times before the reply. This slice
// wires those through the existing chat-path async twins when the
// pool (and twin) is present, exact sync fallback otherwise, and
// awaits an async quota check.
//
// Proof style: real repos on in-memory SQLite with the SYNC methods
// patched to throw (the bridge must not run when the pool is wired);
// rows asserted via raw SQL. Fallback guards keep unpatched repos.

const SECRET = 'wa-0353-secret';
const TENANT = 'tenant-0353';
const PHONE_ID = '2020202020';
const FROM = '15559876543';
const SESSION = `whatsapp:${FROM}`;

function payload(body: string, id = `wamid.${Math.random()}`) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba-1', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '16505558888', phone_number_id: PHONE_ID },
      messages: [{ from: FROM, id, timestamp: '1', type: 'text', text: { body } }],
    } }] }],
  };
}

async function post(app: express.Express, body: unknown) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const raw = JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${port}/wa`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', SECRET).update(raw).digest('hex') },
      body: raw,
    });
    return res.status;
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool: boolean;
  quota?: (tenantId: string) => boolean | Promise<boolean>;
  seedWidget?: boolean;
  fakeRepos?: boolean;
}) {
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('user-0353', 'wa0353@test.com', 'x', 'WA 0353', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, 'WA 0353', 'wa-0353', 'user-0353', now, now);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  if (opts.seedWidget) {
    widgetConfigRepo.upsert(TENANT, {
      companyName: 'Acme Pets',
      businessProfile: { businessType: 'pet store' },
    } as any);
  }
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const send = vi.fn(async (_to: string, _text: string) => ({ ok: true, status: 200 }));
  if (opts.asyncPool && !opts.fakeRepos) {
    const boom = () => { throw new Error('sync bridge must not run when asyncDb present'); };
    (conversationRepo as any).findBySession = boom;
    (conversationRepo as any).create = boom;
    (conversationRepo as any).incrementMessageCount = boom;
    (messageRepo as any).create = boom;
    (usageRepo as any).incrementMessages = boom;
    (widgetConfigRepo as any).get = boom;
  }
  const app = express();
  app.use(express.json({ verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf; } }));
  app.use('/wa', createWhatsAppRoutes({
    conversationRepo: opts.fakeRepos ? {
      findBySession: () => ({ id: 'conv-fake', messageCount: 0 }),
      create: () => ({ id: 'conv-fake', messageCount: 0 }),
      incrementMessageCount: vi.fn(),
    } as any : conversationRepo,
    messageRepo: opts.fakeRepos ? { create: vi.fn() } as any : messageRepo,
    usageRepo: opts.fakeRepos ? { incrementMessages: vi.fn() } as any : usageRepo,
    widgetConfigRepo: opts.fakeRepos ? undefined : widgetConfigRepo,
    whatsappClient: { sendWhatsAppMessage: send } as any,
    appSecret: SECRET,
    tenantId: TENANT,
    phoneNumberId: PHONE_ID,
    ...(opts.quota ? { checkConversationQuota: opts.quota } : {}),
    ...(opts.asyncPool ? { asyncDb } : {}),
  } as any));
  const convRow = () => db.prepare(
    'SELECT * FROM conversations WHERE tenant_id = ? AND session_id = ?',
  ).get(TENANT, SESSION) as any;
  const msgRows = () => db.prepare(
    'SELECT role, content, sequence_number FROM messages WHERE tenant_id = ? ORDER BY sequence_number ASC',
  ).all(TENANT) as any[];
  const usageRow = () => db.prepare(
    'SELECT * FROM usage_records WHERE tenant_id = ?',
  ).get(TENANT) as any;
  return { db, conversationRepo, messageRepo, usageRepo, widgetConfigRepo, asyncDb, send, app, convRow, msgRows, usageRow };
}

beforeEach(() => {
  executePipelineMock.mockReset();
  executePipelineMock.mockResolvedValue({
    response: 'Sure, here are the details.',
    buyingIntentScore: 10,
    leadCapture: null,
  } as any);
});

describe('lat0353 WhatsApp conversation/message/usage/widget/quota ride the async pool', () => {
  it('plain turn: conversation create, both messages, usage and count via pool only', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('What are your opening hours?'))).toBe(200);
    const conv = h.convRow();
    expect(conv).toBeTruthy();
    expect(conv.message_count).toBe(2);
    const msgs = h.msgRows();
    expect(msgs.map((m: any) => [m.role, m.sequence_number])).toEqual([['user', 1], ['assistant', 2]]);
    expect(msgs[1].content).toBe('Sure, here are the details.');
    expect(h.usageRow().messages_used).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('second turn reuses the conversation via findBySessionAsync, sequences continue', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('Hello there'))).toBe(200);
    expect(await post(h.app, payload('And on Sundays?'))).toBe(200);
    expect(h.convRow().message_count).toBe(4);
    expect(h.msgRows().map((m: any) => m.sequence_number)).toEqual([1, 2, 3, 4]);
    expect(h.usageRow().messages_used).toBe(2);
  });

  it('STOP reply is recorded via pool (assistant message + increments)', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('STOP'))).toBe(200);
    expect(h.convRow().message_count).toBe(2);
    const msgs = h.msgRows();
    expect(msgs).toHaveLength(2);
    expect(msgs[1].role).toBe('assistant');
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(executePipelineMock).not.toHaveBeenCalled();
  });

  it('booking reply is recorded via pool before the send', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('Book a demo'))).toBe(200);
    expect(h.convRow().message_count).toBe(2);
    expect(h.msgRows()).toHaveLength(2);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('widget-config profile is read via getAsync and reaches the pipeline', async () => {
    const h = buildHarness({ asyncPool: true, seedWidget: true });
    expect(await post(h.app, payload('Do you sell dog food?'))).toBe(200);
    expect(executePipelineMock).toHaveBeenCalledTimes(1);
    const input = executePipelineMock.mock.calls[0][0] as any;
    expect(input.businessProfile).toMatchObject({ businessType: 'pet store', companyName: 'Acme Pets' });
  });

  it('async quota check returning false blocks the brain with the limit reply', async () => {
    const h = buildHarness({ asyncPool: true, quota: async () => false });
    expect(await post(h.app, payload('What are your opening hours?'))).toBe(200);
    expect(executePipelineMock).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(String(h.send.mock.calls[0][1])).toContain('monthly conversation limit');
    expect(h.convRow().message_count).toBe(2);
    expect(h.msgRows()).toHaveLength(2);
  });

  it('async quota check returning true lets the turn through', async () => {
    const h = buildHarness({ asyncPool: true, quota: async () => true });
    expect(await post(h.app, payload('What are your opening hours?'))).toBe(200);
    expect(executePipelineMock).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('prod wiring: quota closure reads subscription + usage via async twins', () => {
    const indexSrc = readFileSync(join(__dirname, '../index.ts'), 'utf8');
    const start = indexSrc.indexOf('createWhatsAppRoutes({');
    expect(start).toBeGreaterThan(-1);
    const mount = indexSrc.slice(start, indexSrc.indexOf('}));', start));
    expect(mount).toContain('findByTenantAsync');
    expect(mount).toContain('getCurrentMonthConversationsAsync');
  });

  it('sync fallback unchanged: no pool, plain turn + sync quota still work', async () => {
    const h = buildHarness({ asyncPool: false, quota: () => false });
    expect(await post(h.app, payload('What are your opening hours?'))).toBe(200);
    expect(executePipelineMock).not.toHaveBeenCalled();
    expect(h.convRow().message_count).toBe(2);
    expect(h.msgRows()).toHaveLength(2);
    expect(h.usageRow().messages_used).toBe(1);
  });

  it('partial repos without async twins keep exact sync behaviour even with a pool', async () => {
    const h = buildHarness({ asyncPool: true, fakeRepos: true });
    expect(await post(h.app, payload('What are your opening hours?'))).toBe(200);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('pool failure still fails the turn (500, no send, claim released for retry)', async () => {
    const h = buildHarness({ asyncPool: true });
    const original = h.messageRepo.createAsync.bind(h.messageRepo);
    (h.messageRepo as any).createAsync = async () => { throw new Error('pool down'); };
    expect(await post(h.app, payload('What are your opening hours?', 'wamid.retry-0353'))).toBe(500);
    expect(h.send).not.toHaveBeenCalled();
    (h.messageRepo as any).createAsync = original;
    expect(await post(h.app, payload('What are your opening hours?', 'wamid.retry-0353'))).toBe(200);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});
