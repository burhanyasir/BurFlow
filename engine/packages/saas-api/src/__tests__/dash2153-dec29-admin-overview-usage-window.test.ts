import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { createAdminRoutes } from '../routes/admin';

// dash2153: GET /api/admin/overview labelled the NEWEST usage record
// (listByTenant(tenantId, 1, 1), period DESC) as totalMessages /
// totalTokens and shipped it as `usage` with no window named. A
// workspace inactive this month showed LAST month's numbers as its
// totals/current usage, and a future-period row would win the DESC
// race outright. The overview must tell the truth about windows:
// total* is the exact all-time sum through the current month,
// currentMonth* is this month only (0 when no record exists yet),
// `usage` is the current month's record or null, and `usagePeriod`
// names the month those current figures cover. A read must not mint
// a usage record for the current month either.

const TEST_DB = join(__dirname, '__test_dash2153__.db');
const OWNER_EMAIL = 'platform-owner-dash2153@test.com';

let db: any;
let app: express.Express;
const tenantIds: Record<string, string> = {};

function shiftMonth(period: string, delta: number): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

const CURRENT = new Date().toISOString().slice(0, 7);
const PREV = shiftMonth(CURRENT, -1);
const FUTURE = shiftMonth(CURRENT, 1);

function request(tenantId: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/admin/overview', method: 'GET',
          headers: { 'x-test-tenant': tenantId },
        },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      r.end();
    });
  });
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);

  app = express();
  app.use(express.json());
  // Stub the auth/tenant guards: platform-owner panel identity passes
  // adminOrOwner, tenant comes from the test header.
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: 'owner-1', email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner' };
    req.tenantId = req.headers['x-test-tenant'];
    next();
  });
  app.use('/api/admin', createAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
  ));

  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  const insertUsage = db.prepare(
    'INSERT INTO usage_records (id, tenant_id, period, messages_used, tokens_used, recorded_at) VALUES (?, ?, ?, ?, ?, ?)');
  let seq = 0;
  const seed = (key: string, rows: Array<[string, number, number]>) => {
    const tenant = tenantRepo.create({ name: `Dash2153 ${key}`, ownerId: owner.id });
    tenantIds[key] = tenant.id;
    for (const [period, messages, tokens] of rows) {
      insertUsage.run(`dash2153-usage-${seq++}`, tenant.id, period, messages, tokens,
        `${period}-15T00:00:00.000Z`);
    }
  };

  // Inactive this month: only last month's record exists.
  seed('stale', [[PREV, 500, 9000]]);
  // Active this month plus history.
  seed('active', [[PREV, 500, 9000], [CURRENT, 7, 70]]);
  // A future-period row must not pose as current or inflate totals.
  seed('future', [[PREV, 10, 100], [CURRENT, 3, 30], [FUTURE, 999, 9999]]);
  // No usage ever.
  seed('empty', []);
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash2153 admin overview usage windows', () => {
  it('inactive current month: last month is not current usage', async () => {
    const res = await request(tenantIds.stale);
    expect(res.status).toBe(200);
    expect(res.body.usagePeriod).toBe(CURRENT);
    expect(res.body.currentMonthMessages).toBe(0);
    expect(res.body.currentMonthTokens).toBe(0);
    expect(res.body.usage).toBeNull();
    // All-time totals still count the real history.
    expect(res.body.totalMessages).toBe(500);
    expect(res.body.totalTokens).toBe(9000);
  });

  it('active month: totals sum history, current month named separately', async () => {
    const res = await request(tenantIds.active);
    expect(res.status).toBe(200);
    expect(res.body.usagePeriod).toBe(CURRENT);
    expect(res.body.currentMonthMessages).toBe(7);
    expect(res.body.currentMonthTokens).toBe(70);
    expect(res.body.usage?.period).toBe(CURRENT);
    expect(res.body.usage?.messagesUsed).toBe(7);
    expect(res.body.totalMessages).toBe(507);
    expect(res.body.totalTokens).toBe(9070);
  });

  it('future-period row wins neither current month nor totals', async () => {
    const res = await request(tenantIds.future);
    expect(res.status).toBe(200);
    expect(res.body.usagePeriod).toBe(CURRENT);
    expect(res.body.currentMonthMessages).toBe(3);
    expect(res.body.currentMonthTokens).toBe(30);
    expect(res.body.usage?.period).toBe(CURRENT);
    expect(res.body.totalMessages).toBe(13);
    expect(res.body.totalTokens).toBe(130);
  });

  it('no usage ever: honest zeros, period named, no record minted by the read', async () => {
    const res = await request(tenantIds.empty);
    expect(res.status).toBe(200);
    expect(res.body.usagePeriod).toBe(CURRENT);
    expect(res.body.currentMonthMessages).toBe(0);
    expect(res.body.currentMonthTokens).toBe(0);
    expect(res.body.totalMessages).toBe(0);
    expect(res.body.totalTokens).toBe(0);
    expect(res.body.usage).toBeNull();

    await request(tenantIds.stale);
    const rows = db.prepare('SELECT COUNT(*) as c FROM usage_records WHERE tenant_id = ?')
      .get(tenantIds.stale) as any;
    expect(rows.c).toBe(1);
  });
});
