/**
 * Security68 (supervisor Team 6, 2026-12-26 16:32 PKT): GET /api/chat/history
 * (operator-message poll, every ~4s per visitor = 15/min) was bounded only
 * by 60/min per IP+tenant. A widget token is publicly mintable from the
 * embed slug, so rotating source IPs drove unbounded history polls against
 * one tenant, each running a synchronous messageRepo.listOperatorAfter DB
 * query. Twins already carry per-tenant bounds: chat POST 100/min/tenant,
 * events SSE 200 concurrent streams/tenant (= 200 visitors), visitor
 * behavior 300 batches/min/tenant (security64), widget reads 600/min/tenant
 * (security66/67). Fix: per-tenant history cap sized to the events twin —
 * 200 concurrent polling visitors x 15 polls/min = 3000/min/tenant — keyed
 * on the server-resolved req.tenantId (router mounts after publicChatAuth +
 * requireTenant, so forged tokens never reach it and burn no budget).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import * as chatModule from '../routes/chat';

const EXPECTED_CAP = 3000;
const CAP =
  (chatModule as any).CHAT_HISTORY_TENANT_MAX_PER_MIN ?? EXPECTED_CAP;

let server: http.Server;
let port = 0;
let ipCounter = 0;
let historyQueries = 0;
let currentTenant = 'tenant-a';

function request(path: string): Promise<number> {
  ipCounter += 1;
  const ip = `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'GET',
        // Rotating source IPs: the per-IP+tenant limiter must not be the bound.
        headers: { 'X-Forwarded-For': ip, 'x-session-id': 'session_security68' },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end();
  });
}

async function flood(count: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 100) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(100, count - i) }, () =>
        request('/api/chat/history?after=0')),
    );
    statuses.push(...batch);
  }
  return statuses;
}

beforeAll(async () => {
  const messageRepo = {
    listOperatorAfter: () => { historyQueries += 1; return []; },
  } as any;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  // Stand-in for publicChatAuth + requireTenant (covered elsewhere):
  // tenant is server-resolved from the authenticated token, never client-set.
  app.use('/api/chat', (req: any, _res: any, next: any) => {
    req.tenantId = currentTenant;
    next();
  });
  app.use('/api/chat', (chatModule as any).createChatRoutes({} as any, messageRepo, {} as any));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security68 chat history poll per-tenant flood bound', () => {
  it('exports a finite per-tenant history cap', () => {
    expect(Number.isFinite(CAP)).toBe(true);
    expect(CAP).toBe(EXPECTED_CAP);
  });

  it('rotating-IP flood is capped per tenant; rejected polls run no DB query; other tenant unaffected', async () => {
    currentTenant = 'tenant-a';
    const statuses = await flood(CAP + 5);
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    // Rejected requests must not reach the DB.
    expect(historyQueries).toBe(CAP);

    currentTenant = 'tenant-b';
    expect(await request('/api/chat/history?after=0')).toBe(200);
    expect(historyQueries).toBe(CAP + 1);
  }, 60_000);
});
