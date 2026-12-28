import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, LeadService,
} from '@conversation-engine/saas-core';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import { advanceBooking } from '../services/booking';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));
const executePipelineMock = vi.mocked(executePipeline);

// Latency hunt 0253: lat0153 moved CHAT lead writes to the async pool
// and named the residual — the WhatsApp route still ran every lead
// write (post-turn capture, STOP opt-out, booking persist before the
// reply, booking-escape tombstone, plus their prior-lead reads) on
// the sync Atomics.wait bridge, and index.ts never even passed the
// pool to createWhatsAppRoutes. A WhatsApp booking burst therefore
// froze every widget visitor/chat/health probe exactly like chat did
// pre-lat0153. This slice passes asyncDb into the WhatsApp route and
// routes its lead reads/writes through the lat0153 async twins when
// the pool (and twin) is present, exact sync fallback otherwise.
//
// Proof style: real LeadRepository/LeadService on in-memory SQLite
// with the SYNC lead methods patched to throw (the bridge must not
// run when the pool is wired); rows asserted via raw SQL. The sync
// fallback case keeps the unpatched repo and no pool.

const SECRET = 'wa-0253-secret';
const TENANT = 'tenant-0253';
const PHONE_ID = '1010101010';
const FROM = '15551234567';
const SESSION = `whatsapp:${FROM}`;

function payload(body: string, from = FROM) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba-1', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '16505558888', phone_number_id: PHONE_ID },
      messages: [{ from, id: `wamid.${Math.random()}`, timestamp: '1', type: 'text', text: { body } }],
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

function buildHarness(opts: { asyncPool: boolean }) {
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('user-0253', 'wa0253@test.com', 'x', 'WA 0253', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, 'WA 0253', 'wa-0253', 'user-0253', now, now);
  const leadRepo = new LeadRepository(db);
  const leadService = new LeadService(leadRepo);
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const send = vi.fn(async (_to: string, _text: string) => ({ ok: true, status: 200 }));
  const notifyLeadCaptured = vi.fn();
  if (opts.asyncPool) {
    const boom = () => { throw new Error('sync bridge must not run when asyncDb present'); };
    (leadRepo as any).findBySession = boom;
    (leadRepo as any).upsertBySession = boom;
    (leadRepo as any).updateLead = boom;
    (leadService as any).upsertLead = boom;
  }
  const app = express();
  app.use(express.json({ verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf; } }));
  app.use('/wa', createWhatsAppRoutes({
    conversationRepo: {
      findBySession: () => ({ id: 'conv-0253', messageCount: 0 }),
      create: () => ({ id: 'conv-0253', messageCount: 0 }),
      incrementMessageCount: vi.fn(),
    } as any,
    messageRepo: { create: vi.fn() } as any,
    usageRepo: { incrementMessages: vi.fn() } as any,
    leadOptions: { leadService, leadRepo, notifyLeadCaptured } as any,
    whatsappClient: { sendWhatsAppMessage: send } as any,
    appSecret: SECRET,
    tenantId: TENANT,
    phoneNumberId: PHONE_ID,
    ...(opts.asyncPool ? { asyncDb } : {}),
  } as any));
  const leadRow = () => db.prepare(
    'SELECT * FROM leads WHERE tenant_id = ? AND session_id = ?',
  ).get(TENANT, SESSION) as any;
  return { db, leadRepo, leadService, asyncDb, send, notifyLeadCaptured, app, leadRow };
}

beforeEach(() => {
  executePipelineMock.mockReset();
  executePipelineMock.mockResolvedValue({
    response: 'Sure, here are the details.',
    buyingIntentScore: 82,
    leadCapture: { email: 'lead@example.com', name: 'Lead Person' },
  } as any);
});

describe('lat0253 WhatsApp lead writes ride the async pool', () => {
  it('STOP with no prior lead creates the opt-out lead via pool only', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('STOP'))).toBe(200);
    const row = h.leadRow();
    expect(row).toBeTruthy();
    expect(row.source).toBe('whatsapp');
    const meta = JSON.parse(row.metadata);
    expect(meta.optOut).toBe(true);
    expect(meta.consent).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('STOP with a prior lead records opt-out via updateLeadAsync, metadata preserved', async () => {
    const h = buildHarness({ asyncPool: true });
    await h.leadRepo.upsertBySessionAsync(h.asyncDb, {
      tenantId: TENANT, sessionId: SESSION, phone: FROM,
      qualificationStatus: 'sales_qualified', leadScore: 80,
      buyingIntent: 'high', source: 'whatsapp',
      metadata: { message: 'earlier turn' },
    } as any);
    expect(await post(h.app, payload('STOP'))).toBe(200);
    const row = h.leadRow();
    const meta = JSON.parse(row.metadata);
    expect(meta.optOut).toBe(true);
    expect(meta.message).toBe('earlier turn');
    expect(row.lead_score).toBe(80);
  });

  it('completed booking persists bookingRequests via pool before the reply', async () => {
    const h = buildHarness({ asyncPool: true });
    const date = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const body = `I would like to book an appointment for teeth cleaning on ${date} at 10am. I'm Sara Ali and my number is 0300 1234567`;
    expect(await post(h.app, payload(body))).toBe(200);
    const row = h.leadRow();
    expect(row).toBeTruthy();
    const meta = JSON.parse(row.metadata);
    expect(meta.bookingRequests).toHaveLength(1);
    expect(meta.bookingRequests[0].source).toBe('whatsapp');
    // Saved => the reply must not be the could-not-save retry text.
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(String(h.send.mock.calls[0][1])).not.toContain('could not save');
  });

  it('booking-escape tombstone is written via pool, pipeline still answers', async () => {
    const h = buildHarness({ asyncPool: true });
    const first = advanceBooking(null, 'Book a demo', {});
    expect(first?.draft).toBeTruthy();
    await h.leadRepo.upsertBySessionAsync(h.asyncDb, {
      tenantId: TENANT, sessionId: SESSION, phone: FROM,
      qualificationStatus: 'unqualified', leadScore: 10,
      buyingIntent: 'low', source: 'whatsapp',
      metadata: { booking: { ...first!.draft, updatedAt: new Date().toISOString() } },
    } as any);
    expect(await post(h.app, payload('How much does it cost?'))).toBe(200);
    const meta = JSON.parse(h.leadRow().metadata);
    expect(meta.booking.status).toBe('cancelled');
    expect(executePipelineMock).toHaveBeenCalledTimes(1);
  });

  it('post-turn lead capture upserts via pool and notifies', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload('Show me pricing, my email is lead@example.com'))).toBe(200);
    const row = h.leadRow();
    expect(row).toBeTruthy();
    expect(row.email).toBe('lead@example.com');
    expect(row.source).toBe('whatsapp');
    expect(row.lead_score).toBe(82);
    expect(h.notifyLeadCaptured).toHaveBeenCalledTimes(1);
  });

  it('prod wiring passes the async pool into createWhatsAppRoutes', () => {
    const indexSrc = readFileSync(join(__dirname, '../index.ts'), 'utf8');
    const start = indexSrc.indexOf('createWhatsAppRoutes({');
    expect(start).toBeGreaterThan(-1);
    const mount = indexSrc.slice(start, indexSrc.indexOf('checkConversationQuota', start));
    expect(mount).toContain('asyncDb');
  });

  it('sync fallback unchanged: no pool, STOP still records opt-out', async () => {
    const h = buildHarness({ asyncPool: false });
    expect(await post(h.app, payload('STOP'))).toBe(200);
    const row = h.leadRow();
    expect(row).toBeTruthy();
    expect(JSON.parse(row.metadata).optOut).toBe(true);
  });
});
