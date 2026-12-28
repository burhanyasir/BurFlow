import { describe, it, expect } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import {
  AsyncSqliteDatabase, LeadRepository, LeadService,
} from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';

// Latency hunt 0153: lat0032 moved visitor ingest to the async pool
// and lat2353 the last sync role reads, but chat lead WRITES stayed
// sync (chat.ts said so in a comment): LeadService.upsertLead /
// LeadRepository.upsertBySession / updateLead have no async twins, so
// every booking persist (before the reply — a completed request must
// be stored before we say it was sent), STOP opt-out write, booking
// escape/cancel tombstone and post-turn lead capture ran
// findBySession + findByEmail + INSERT/UPDATE + requery on the sync
// Atomics.wait bridge, freezing every other visitor/chat/health
// probe (load-502 class). This slice adds async twins + service
// twin, wires chat.ts through them when the pool is present, and
// keeps the exact sync fallback when no pool / no twin.
// Semantics pinned: session-only identity (unverified email never
// merges, only flags possible duplicate), metadata merge +
// bookingRequests union, leadScore max, qualificationChanged,
// provenance flags unforgeable, service sanitize/hooks/null rules,
// STOP reply + opt-out metadata, and same-session concurrent
// upserts still produce ONE lead (the sync bridge serialised them;
// the async twin must too — transaction + PG advisory xact lock).

const LEADS_DDL = `
  CREATE TABLE leads (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    conversation_id TEXT,
    email TEXT, phone TEXT, name TEXT, company TEXT,
    qualification_status TEXT DEFAULT 'unqualified',
    lead_score INTEGER DEFAULT 0,
    buying_intent TEXT DEFAULT 'low',
    source TEXT DEFAULT 'chat',
    metadata TEXT DEFAULT '{}',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`;

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(LEADS_DDL);
  return sqlite;
}

const boomDb: any = {
  dialect: 'postgres',
  prepare: () => { throw new Error('sync bridge must not run when asyncDb present'); },
};

const baseLead = {
  tenantId: 'tenant-0153', sessionId: 'sess-0153-a',
  email: '  Jane@Example.COM ', name: 'Jane',
  qualificationStatus: 'sales_qualified' as const, leadScore: 90,
  buyingIntent: 'high' as const, source: 'chat' as const,
  metadata: { bookingRequests: [{ id: 'bk-1', status: 'requested' }] },
};

describe('lat0153 lead writes ride the async pool', () => {
  it('upsertBySessionAsync creates via pool only, email normalised, isNew', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const result = await (repo as any).upsertBySessionAsync(asyncDb, baseLead);
    expect(result.isNew).toBe(true);
    expect(result.qualificationChanged).toBe(true);
    expect(result.lead.email).toBe('jane@example.com');
    expect(result.lead.metadata.bookingRequests).toEqual([{ id: 'bk-1', status: 'requested' }]);
    const rows = sqlite.prepare('SELECT COUNT(*) AS c FROM leads').get() as any;
    expect(rows.c).toBe(1);
  });

  it('existing session: metadata merge, bookingRequests union, score max, provenance unforgeable', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const first = await (repo as any).upsertBySessionAsync(asyncDb, baseLead);
    const second = await (repo as any).upsertBySessionAsync(asyncDb, {
      ...baseLead, leadScore: 40, qualificationStatus: 'unqualified',
      email: undefined, name: undefined,
      metadata: {
        message: 'hello', unverifiedEmailMatch: true, possibleDuplicateOfLeadId: 'forged',
        bookingRequests: [{ id: 'bk-2', status: 'requested' }],
      },
    });
    expect(second.isNew).toBe(false);
    expect(second.lead.id).toBe(first.lead.id);
    expect(second.lead.leadScore).toBe(90);
    expect(second.lead.email).toBe('jane@example.com');
    expect(second.lead.name).toBe('Jane');
    expect(second.qualificationChanged).toBe(true);
    expect(second.lead.metadata.message).toBe('hello');
    expect(second.lead.metadata.unverifiedEmailMatch).toBeUndefined();
    expect(second.lead.metadata.possibleDuplicateOfLeadId).toBeUndefined();
    expect(second.lead.metadata.bookingRequests.map((r: any) => r.id).sort()).toEqual(['bk-1', 'bk-2']);
  });

  it('new session with unverified matching email flags duplicate, matched lead untouched', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const first = await (repo as any).upsertBySessionAsync(asyncDb, baseLead);
    const other = await (repo as any).upsertBySessionAsync(asyncDb, {
      ...baseLead, sessionId: 'sess-0153-b', name: 'Mallory', metadata: {},
    });
    expect(other.isNew).toBe(true);
    expect(other.lead.id).not.toBe(first.lead.id);
    expect(other.lead.metadata.unverifiedEmailMatch).toBe(true);
    expect(other.lead.metadata.possibleDuplicateOfLeadId).toBe(first.lead.id);
    const row = sqlite.prepare('SELECT name FROM leads WHERE id = ?').get(first.lead.id) as any;
    expect(row.name).toBe('Jane');
  });

  it('concurrent same-session upserts produce one lead, exactly one isNew', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const [a, b] = await Promise.all([
      (repo as any).upsertBySessionAsync(asyncDb, baseLead),
      (repo as any).upsertBySessionAsync(asyncDb, { ...baseLead, metadata: { message: 'second' } }),
    ]);
    expect(a.lead.id).toBe(b.lead.id);
    expect([a.isNew, b.isNew].filter(Boolean)).toHaveLength(1);
    const rows = sqlite.prepare('SELECT COUNT(*) AS c FROM leads').get() as any;
    expect(rows.c).toBe(1);
  });

  it('updateLeadAsync: tenant guard, metadata write, no-op returns existing', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const { lead } = await (repo as any).upsertBySessionAsync(asyncDb, baseLead);
    expect(await (repo as any).updateLeadAsync(asyncDb, lead.id, 'other-tenant', { metadata: { optOut: true } })).toBeNull();
    const updated = await (repo as any).updateLeadAsync(asyncDb, lead.id, 'tenant-0153', { metadata: { optOut: true } });
    expect(updated.metadata).toEqual({ optOut: true });
    const noop = await (repo as any).updateLeadAsync(asyncDb, lead.id, 'tenant-0153', {});
    expect(noop.id).toBe(lead.id);
    expect(await (repo as any).updateLeadAsync(asyncDb, 'missing', 'tenant-0153', { metadata: {} })).toBeNull();
  });

  it('LeadService.upsertLeadAsync sanitizes, hooks fire, null rules identical', async () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(boomDb);
    const asyncDb = new AsyncSqliteDatabase(sqlite as any);
    const captured: string[] = [];
    const service = new LeadService(repo, { onLeadCaptured: (lead) => captured.push(lead.id) });
    const result = await (service as any).upsertLeadAsync(asyncDb, {
      tenantId: 'tenant-0153', sessionId: 'sess-svc', email: 'not-an-email',
      phone: '+61 400 123 456', name: '  Sam  ', leadScore: 130, source: 'chat',
    });
    expect(result.isNew).toBe(true);
    expect(result.lead.email).toBeUndefined();
    expect(result.lead.phone).toBe('+61 400 123 456');
    expect(result.lead.name).toBe('Sam');
    expect(result.lead.leadScore).toBe(100);
    expect(captured).toEqual([result.lead.id]);
    const none = await (service as any).upsertLeadAsync(asyncDb, {
      tenantId: 'tenant-0153', sessionId: 'sess-none', leadScore: 10,
    });
    expect(none).toBeNull();
  });

  it('sync fallback unchanged: upsertLead/upsertBySession still work with no pool', () => {
    const sqlite = makeDb();
    const repo = new LeadRepository(sqlite as any);
    const service = new LeadService(repo);
    const result = service.upsertLead({
      tenantId: 'tenant-0153', sessionId: 'sess-sync', email: 'sync@example.com', leadScore: 90,
    });
    expect(result?.isNew).toBe(true);
    expect(result?.lead.email).toBe('sync@example.com');
  });
});

function request(app: express.Express, body: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = JSON.stringify(body);
      const r = http.request(
        { hostname: '127.0.0.1', port, path: '/', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode, body: parsed });
          });
        });
      r.end(payload);
    });
  });
}

function stopApp(leadRepo: any, asyncDb: any) {
  const conversationRepo: any = {
    findBySessionAsync: async () => ({ id: 'conv-0153', messageCount: 0 }),
    findBySession: () => ({ id: 'conv-0153', messageCount: 0 }),
    createAsync: async () => ({ id: 'conv-0153', messageCount: 0 }),
    create: () => ({ id: 'conv-0153', messageCount: 0 }),
    incrementMessageCountAsync: async () => {},
    incrementMessageCount: () => {},
  };
  const messageRepo: any = { createAsync: async () => ({}), create: () => ({}) };
  const usageRepo: any = {
    getOrCreateAsync: async () => ({}), getOrCreate: () => ({}),
    incrementMessagesAsync: async () => {}, incrementMessages: () => {},
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-0153'; next(); });
  app.use('/', createChatRoutes(
    conversationRepo, messageRepo, usageRepo, undefined,
    { leadRepo } as any, undefined, undefined, undefined, undefined, asyncDb,
  ));
  return app;
}

describe('lat0153 chat STOP opt-out write', () => {
  it('asyncDb present: updateLeadAsync used, sync updateLead untouched, reply unchanged', async () => {
    const calls: any[] = [];
    const leadRepo: any = {
      findBySessionAsync: async () => ({ id: 'lead-0153', metadata: { keep: 1 } }),
      findBySession: () => { throw new Error('sync find must not run'); },
      updateLead: () => { throw new Error('sync updateLead must not run when asyncDb present'); },
      updateLeadAsync: async (_db: any, id: string, tenantId: string, updates: any) => {
        calls.push({ id, tenantId, updates });
        return { id };
      },
      upsertBySession: () => { throw new Error('sync upsert must not run'); },
    };
    const res = await request(stopApp(leadRepo, { dialect: 'postgres' }), { message: 'STOP', sessionId: 'sess-stop' });
    expect(res.status).toBe(200);
    expect(res.body.strategy).toBe('opt_out');
    expect(calls).toHaveLength(1);
    expect(calls[0].id).toBe('lead-0153');
    expect(calls[0].updates.metadata.keep).toBe(1);
    expect(calls[0].updates.metadata.optOut).toBe(true);
    expect(calls[0].updates.metadata.consent).toBe(false);
  });

  it('no asyncDb: exact sync fallback still records opt-out', async () => {
    const calls: any[] = [];
    const leadRepo: any = {
      findBySession: () => ({ id: 'lead-0153', metadata: {} }),
      updateLead: (id: string, tenantId: string, updates: any) => {
        calls.push({ id, tenantId, updates });
        return { id };
      },
    };
    const res = await request(stopApp(leadRepo, null), { message: 'STOP', sessionId: 'sess-stop' });
    expect(res.status).toBe(200);
    expect(res.body.strategy).toBe('opt_out');
    expect(calls).toHaveLength(1);
    expect(calls[0].updates.metadata.optOut).toBe(true);
  });
});
