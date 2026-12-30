import { describe, it, expect } from 'vitest';
import express from 'express';
import { createActionInboxRoutes } from '../routes/action-inbox';
import { getActionInbox, getActionInboxAsync } from '../services/action-inbox';
import { resolveTenantBusinessKindAsync } from '../services/order-feed';

// Latency sup-0232 (Team 3): lat0032 moved visitor ingest and
// hunt0153 (not in this base) chat lead writes to the async pool,
// but the dashboard bell every open dashboard polls every 30s —
// GET /api/admin/action-inbox — never received asyncDb at all.
// getActionInbox ran SEVEN sync-bridge queries per poll (handoff
// count+rows, unanswered count+rows, business-kind resolve, the
// 50k-window candidate-lead join, truncated count), each an
// Atomics.wait freezing every visitor chat/health probe behind an
// owner's bell poll — the load-502 class, multiplied by every
// signed-in dashboard. This slice adds getActionInboxAsync +
// resolveTenantBusinessKindAsync twins sharing SQL/shaping with
// sync, wires asyncDb in index.ts, exact sync fallback with no pool.

const TENANT = 'tenant-0232';
const NOW = new Date('2026-12-28T02:32:00.000Z');

const boomDb: any = {
  dialect: 'postgres',
  prepare: () => { throw new Error('sync bridge must not run when asyncDb present'); },
};

function rowsFor(sql: string): any[] {
  if (sql.includes('FROM handoff_requests') && sql.includes('COUNT')) return [{ c: 1 }];
  if (sql.includes('FROM handoff_requests')) return [{
    id: 'h1', visitor_email: 'a@b.co', conversation_summary: 'need human',
    created_at: '2026-12-28T02:00:00.000Z',
  }];
  if (sql.includes('FROM unanswered_questions') && sql.includes('COUNT')) return [{ c: 1 }];
  if (sql.includes('FROM unanswered_questions')) return [{
    id: 'u1', question: 'price?', created_at: '2026-12-28T01:00:00.000Z',
  }];
  if (sql.includes('FROM onboarding_progress')) return [{ business_type: 'dental clinic' }];
  if (sql.includes('FROM leads l')) return [
    {
      id: 'l-book', name: 'Booker', email: null, qualification_status: null,
      lead_score: 10, buying_intent: 'low', created_at: '2026-12-27T00:00:00.000Z',
      metadata: JSON.stringify({ bookingRequests: [{
        id: 'b1', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-30', time: '10:00',
        requestedAt: '2026-12-28T02:10:00.000Z',
      }] }),
    },
    {
      id: 'l-hot', name: 'Hot', email: null, qualification_status: 'sales_qualified',
      lead_score: 90, buying_intent: 'high', created_at: '2026-12-28T02:20:00.000Z',
      metadata: '{}',
    },
    {
      id: 'l-store-booking-only', name: 'Cold', email: null,
      qualification_status: 'disqualified', lead_score: 0,
      buying_intent: 'low', created_at: '2026-12-26T00:00:00.000Z',
      metadata: JSON.stringify({ bookingRequests: [{
        id: 'b2', status: 'requested', requestedAt: '2026-12-28T02:15:00.000Z',
      }] }),
    },
  ];
  if (sql.includes('capped')) return [{ c: 3 }];
  throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
}

function makeAsyncDb(opts: { failOn?: string } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const asyncDb: any = {
    dialect: 'postgres',
    query: async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (opts.failOn && sql.includes(opts.failOn)) throw new Error('pool read down');
      return rowsFor(sql);
    },
    get: async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (opts.failOn && sql.includes(opts.failOn)) throw new Error('pool read down');
      return rowsFor(sql)[0];
    },
  };
  return { asyncDb, calls };
}

/** Sync double answering the same rows, for parity comparison. */
function makeSyncDb() {
  return {
    dialect: 'postgres',
    prepare: (sql: string) => ({
      get: (..._p: unknown[]) => rowsFor(sql)[0],
      all: (..._p: unknown[]) => rowsFor(sql),
      run: () => ({ changes: 0 }),
    }),
  } as any;
}

function request(app: express.Express) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      http.get({ hostname: '127.0.0.1', port, path: '/' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
    });
  });
}

describe('lat0232 action-inbox bell rides async pool', () => {
  it('async twin returns identical inbox to sync (counts, items, order, truncated)', async () => {
    const { asyncDb, calls } = makeAsyncDb();
    const viaAsync = await getActionInboxAsync(asyncDb, TENANT, { now: NOW });
    const viaSync = getActionInbox(makeSyncDb(), TENANT, { now: NOW });
    expect(viaAsync).toEqual(viaSync);
    expect(viaAsync.counts).toEqual({ handoff: 1, booking: 2, unanswered: 1, followup: 1, order: 0 });
    expect(viaAsync.total).toBe(5);
    expect(viaAsync.truncated).toBe(false);
    // booking kind (clinic): hot-lead wording is booking, not buying
    expect(viaAsync.items.find((i) => i.id === 'followup:l-hot')?.detail)
      .toBe('High booking intent');
    // every query tenant-scoped
    for (const c of calls) expect(c.params).toContain(TENANT);
    expect(calls.length).toBe(7);
  });

  it('route with asyncDb never touches sync bridge', async () => {
    const { asyncDb } = makeAsyncDb();
    const app = express();
    app.use((req: any, _res, next) => {
      req.tenantId = TENANT;
      req.user = { sub: 'u1', role: 'owner', tenantId: TENANT };
      next();
    });
    app.use(createActionInboxRoutes(boomDb, asyncDb));
    const r = await request(app);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(5);
  });

  it('route without asyncDb keeps exact sync fallback', async () => {
    const app = express();
    app.use((req: any, _res, next) => {
      req.tenantId = TENANT;
      req.user = { sub: 'u1', role: 'owner', tenantId: TENANT };
      next();
    });
    app.use(createActionInboxRoutes(makeSyncDb()));
    const r = await request(app);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(5);
  });

  it('pool failure is the handler existing 500, not a sync-bridge retry', async () => {
    const { asyncDb } = makeAsyncDb({ failOn: 'handoff_requests' });
    const app = express();
    app.use((req: any, _res, next) => {
      req.tenantId = TENANT;
      req.user = { sub: 'u1', role: 'owner', tenantId: TENANT };
      next();
    });
    app.use(createActionInboxRoutes(boomDb, asyncDb));
    const r = await request(app);
    expect(r.status).toBe(500);
    expect(r.body.error).toBe('Failed to load action inbox');
  });

  it('business-kind async twin: unreadable table is honest unknown, like sync', async () => {
    const { asyncDb } = makeAsyncDb({ failOn: 'onboarding_progress' });
    await expect(resolveTenantBusinessKindAsync(asyncDb, TENANT)).resolves.toBe('unknown');
    const ok = makeAsyncDb();
    await expect(resolveTenantBusinessKindAsync(ok.asyncDb, TENANT)).resolves.toBe('booking');
  });

  it('kind-resolve failure inside inbox degrades to unknown wording, poll still answers', async () => {
    const { asyncDb } = makeAsyncDb({ failOn: 'onboarding_progress' });
    const inbox = await getActionInboxAsync(asyncDb, TENANT, { now: NOW });
    expect(inbox.items.find((i) => i.id === 'followup:l-hot')?.detail)
      .toBe('High buying intent');
    expect(inbox.total).toBe(5);
  });
});
