import { describe, it, expect } from 'vitest';
import express from 'express';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';
import {
  recordVisitorEvents,
  recordVisitorEventsAsync,
  validateVisitorBatch,
} from '../services/visitor-behavior';

// Latency sup-0032 (Team 3): lat2353 converted the last sync
// roleForUser handler reads, but the hottest visitor path never got
// the pool at all — POST /api/widget/behavior (every storefront
// visitor, 300 batches/min/tenant cap, up to 20 events per batch)
// still ran recordVisitorEvents on the sync bridge: one dedupe
// SELECT (json_extract scan, LIMIT 1000) plus up to 20 INSERTs, each
// an Atomics.wait that freezes the event loop for every other
// visitor/chat/health probe — the load-502 class. The factory did
// not even receive asyncDb. This slice adds recordVisitorEventsAsync
// (dedupe SELECT + ONE multi-row INSERT on the pool), wires asyncDb
// in index.ts, and keeps the exact sync fallback when no pool.
// Semantics pinned: same recorded count, same replay dedupe, same
// properties JSON, dedupe-read failure still records (sync twin
// behaviour), insert failure is the handler's existing 500 — and
// the multi-row insert is all-or-nothing instead of sync's
// partial-then-throw.

const TENANT = 'tenant-0032';

function request(app: express.Express, body: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = JSON.stringify(body);
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/', method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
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

const boomDb = {
  dialect: 'postgres',
  prepare: () => { throw new Error('sync bridge must not run when asyncDb present'); },
};

interface AsyncOpts {
  seenRows?: any[];
  failQuery?: boolean;
  failRun?: boolean;
}

function makeAsyncDb(opts: AsyncOpts = {}) {
  const calls: { kind: string; sql: string; params: any[] }[] = [];
  const asyncDb: any = {
    dialect: 'postgres',
    query: async (sql: string, params: any[] = []) => {
      calls.push({ kind: 'query', sql, params });
      if (opts.failQuery) throw new Error('pool read down');
      return opts.seenRows ?? [];
    },
    run: async (sql: string, params: any[] = []) => {
      calls.push({ kind: 'run', sql, params });
      if (opts.failRun) throw new Error('pool write down');
      return { changes: params.length / 5 };
    },
  };
  return { asyncDb, calls };
}

function makeApp(db: any, asyncDb?: any, tenantId: string | null = TENANT) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    if (tenantId) req.tenantId = tenantId;
    next();
  });
  app.use('/', createVisitorBehaviorIngestRoutes(db, asyncDb));
  return app;
}

const batchBody = (events: any[]) => ({
  consent: 'not_denied',
  sessionKey: 'sess_0032abcd',
  events,
});

describe('lat0032 visitor ingest rides the async pool', () => {
  it('asyncDb present: sync bridge untouched, one multi-row insert, 202 recorded', async () => {
    const { asyncDb, calls } = makeAsyncDb();
    const res = await request(makeApp(boomDb, asyncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
      { type: 'product_view', path: '/products/vest', seq: 2 },
      { type: 'add_to_cart', path: '/products/vest', seq: 3 },
    ]));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 3 });
    const queries = calls.filter((c) => c.kind === 'query');
    const runs = calls.filter((c) => c.kind === 'run');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('analytics_events');
    expect(queries[0].params[0]).toBe(TENANT);
    expect(runs).toHaveLength(1);
    expect(runs[0].sql).toContain('INSERT INTO analytics_events');
    expect(runs[0].params).toHaveLength(15);
    expect(runs[0].params[1]).toBe(TENANT);
    expect(runs[0].params[2]).toBe('visitor_page_view');
    expect(runs[0].params[7]).toBe('visitor_product_view');
    expect(runs[0].params[12]).toBe('visitor_add_to_cart');
    const props = JSON.parse(runs[0].params[3]);
    expect(props.seq).toBe(1);
    expect(props.sessionHash).toBeTruthy();
    expect(props.type).toBeUndefined();
  });

  it('replay dedupe: seen seq skipped, fully-seen batch inserts nothing', async () => {
    const partial = makeAsyncDb({ seenRows: [{ event: 'visitor_page_view', seq: 1 }] });
    const res = await request(makeApp(boomDb, partial.asyncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
      { type: 'widget_open', path: '/', seq: 2 },
    ]));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 1 });
    const runs = partial.calls.filter((c) => c.kind === 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0].params).toHaveLength(5);
    expect(runs[0].params[2]).toBe('visitor_widget_open');

    const full = makeAsyncDb({
      seenRows: [
        { event: 'visitor_page_view', seq: 1 },
        { event: 'visitor_widget_open', seq: 2 },
      ],
    });
    const res2 = await request(makeApp(boomDb, full.asyncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
      { type: 'widget_open', path: '/', seq: 2 },
    ]));
    expect(res2.status).toBe(202);
    expect(res2.body).toEqual({ recorded: 0 });
    expect(full.calls.filter((c) => c.kind === 'run')).toHaveLength(0);
  });

  it('no seq (legacy client): no dedupe read, events still record', async () => {
    const { asyncDb, calls } = makeAsyncDb();
    const res = await request(makeApp(boomDb, asyncDb), batchBody([
      { type: 'page_view', path: '/' },
      { type: 'page_view', path: '/' },
    ]));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 2 });
    expect(calls.filter((c) => c.kind === 'query')).toHaveLength(0);
    expect(calls.filter((c) => c.kind === 'run')).toHaveLength(1);
  });

  it('dedupe read failure still records (sync twin behaviour)', async () => {
    const { asyncDb, calls } = makeAsyncDb({ failQuery: true });
    const res = await request(makeApp(boomDb, asyncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
    ]));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 1 });
    expect(calls.filter((c) => c.kind === 'run')).toHaveLength(1);
  });

  it('pool insert failure: existing 500, never a fake 202', async () => {
    const { asyncDb } = makeAsyncDb({ failRun: true });
    const res = await request(makeApp(boomDb, asyncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
    ]));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to record visitor events' });
  });

  it('invalid batch / missing tenant: 400/403 before any pool call', async () => {
    const { asyncDb, calls } = makeAsyncDb();
    const bad = await request(makeApp(boomDb, asyncDb), {
      consent: 'denied', sessionKey: 'sess_0032abcd',
      events: [{ type: 'page_view', path: '/' }],
    });
    expect(bad.status).toBe(400);
    const noTenant = await request(makeApp(boomDb, asyncDb, null), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
    ]));
    expect(noTenant.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('no asyncDb: exact sync fallback records as before', async () => {
    const inserted: any[][] = [];
    const syncDb: any = {
      dialect: 'sqlite',
      prepare: (sql: string) => ({
        all: () => [],
        get: () => undefined,
        run: (...params: any[]) => { inserted.push(params); return { changes: 1 }; },
      }),
    };
    const res = await request(makeApp(syncDb), batchBody([
      { type: 'page_view', path: '/', seq: 1 },
      { type: 'add_to_cart', path: '/cart', seq: 2 },
    ]));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 2 });
    expect(inserted).toHaveLength(2);
    expect(inserted[0][2]).toBe('visitor_page_view');
  });

  it('service twin stores byte-identical properties to the sync recorder', async () => {
    const validated = validateVisitorBatch(batchBody([
      { type: 'hesitation', path: '/products/vest', seq: 7, dwellMs: 40_000 },
    ]), TENANT);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const now = new Date('2026-12-28T00:32:00.000Z');

    const syncRows: any[][] = [];
    const syncDb: any = {
      dialect: 'postgres',
      prepare: () => ({
        all: () => [],
        run: (...params: any[]) => { syncRows.push(params); return { changes: 1 }; },
      }),
    };
    expect(recordVisitorEvents(syncDb, TENANT, validated.batch, now)).toBe(1);

    const { asyncDb, calls } = makeAsyncDb();
    expect(await recordVisitorEventsAsync(asyncDb, TENANT, validated.batch, now)).toBe(1);
    const run = calls.find((c) => c.kind === 'run')!;
    // id (randomUUID) differs; tenant/event/properties/occurred_at identical.
    expect(run.params.slice(1)).toEqual(syncRows[0].slice(1));
    // Postgres dialect: jsonb extraction, not sqlite json_extract.
    const query = calls.find((c) => c.kind === 'query')!;
    expect(query.sql).toContain('jsonb');
  });
});
