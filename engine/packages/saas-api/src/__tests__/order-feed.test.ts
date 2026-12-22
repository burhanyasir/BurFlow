import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  EnhancedApiKeyRepository, AnalyticsService, LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware, serverToServerAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAnalyticsRoutes } from '../routes/analytics';
import { createOrderFeedRoutes } from '../routes/order-feed';
import {
  classifyBusinessKind, kindMayRecordOrders, validateOrderEvent,
  recordOrderEvent, summarizeOrderFeed,
} from '../services/order-feed';

/**
 * Store order feed ("bought" gate): a store reports completed orders
 * server-to-server; the visitor funnel counts them as bought.
 * Clinic/SaaS workspaces can neither ingest orders nor receive a
 * purchase stage. No checkout/payment handling anywhere here.
 */

const JWT_SECRET = 'order-feed-test-secret';

describe('order feed validation + kind classification', () => {
  it('classifies store vs booking vs saas, unknown stays unknown', () => {
    expect(classifyBusinessKind('ecommerce')).toBe('store');
    expect(classifyBusinessKind('pet')).toBe('store');
    expect(classifyBusinessKind('Home & Living')).toBe('store');
    expect(classifyBusinessKind('clinic')).toBe('booking');
    expect(classifyBusinessKind('healthcare')).toBe('booking');
    expect(classifyBusinessKind('pet grooming')).toBe('booking');
    expect(classifyBusinessKind('saas')).toBe('saas');
    expect(classifyBusinessKind('generic')).toBe('unknown');
    expect(classifyBusinessKind(null)).toBe('unknown');
    expect(kindMayRecordOrders('store')).toBe(true);
    expect(kindMayRecordOrders('unknown')).toBe(true);
    expect(kindMayRecordOrders('booking')).toBe(false);
    expect(kindMayRecordOrders('saas')).toBe(false);
  });

  it('hashes the order id, drops PII, requires amount+currency when paid', () => {
    const ok = validateOrderEvent({
      orderId: 'ORDER-1001', amount: 59.95, currency: 'aud', itemCount: 1,
      source: 'Shopify', email: 'jane@example.com', name: 'Jane',
      shippingAddress: '1 Secret St',
    }, 'tenant-a');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(JSON.stringify(ok.event)).not.toContain('ORDER-1001');
      expect(JSON.stringify(ok.event)).not.toContain('jane');
      expect(JSON.stringify(ok.event)).not.toContain('Secret');
      expect(ok.event).toMatchObject({ status: 'paid', amount: 59.95, currency: 'AUD', source: 'shopify' });
    }
    // Same order id hashes differently per tenant.
    const other = validateOrderEvent({ orderId: 'ORDER-1001', amount: 1, currency: 'AUD' }, 'tenant-b');
    expect(ok.ok && other.ok && ok.event.orderHash !== other.event.orderHash).toBe(true);

    expect(validateOrderEvent({ amount: 10, currency: 'AUD' }, 't').ok).toBe(false);
    expect(validateOrderEvent({ orderId: 'x', currency: 'AUD' }, 't').ok).toBe(false);
    expect(validateOrderEvent({ orderId: 'x', amount: -5, currency: 'AUD' }, 't').ok).toBe(false);
    expect(validateOrderEvent({ orderId: 'x', amount: 5, currency: 'dollars' }, 't').ok).toBe(false);
    expect(validateOrderEvent({ orderId: 'x', amount: 5, currency: 'AUD', status: 'shipped' }, 't').ok).toBe(false);
    // Refund/cancel notices may omit the amount.
    expect(validateOrderEvent({ orderId: 'x', status: 'refunded' }, 't').ok).toBe(true);
    // Future orders are not sales yet.
    expect(validateOrderEvent({
      orderId: 'x', amount: 5, currency: 'AUD',
      occurredAt: new Date(Date.now() + 86_400_000).toISOString(),
    }, 't').ok).toBe(false);
  });
});

// ─── API: ingest auth, per-type gate, funnel bought count ─────

let db: any;
let server: http.Server;
let port: number;
let storeTenant: string;
let clinicTenant: string;
let saasTenant: string;
let storeOwnerToken: string;
let clinicOwnerToken: string;
let viewerToken: string;
let writeKey: string;
let readKey: string;
let clinicWriteKey: string;

function request(
  method: string, path: string, body?: any, headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method, agent: false,
        headers: {
          'Content-Type': 'application/json', Connection: 'close',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw || '{}') }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function setBusinessType(tenantId: string, businessType: string) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET business_type = excluded.business_type`,
  ).run(tenantId, businessType, now, now);
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const enhancedRepo = new EnhancedApiKeyRepository(db);

  const mkTenant = (email: string, name: string, type: string) => {
    const owner = userRepo.create({ email, password: 'password123', name });
    const tenant = tenantRepo.create({ name, ownerId: owner.id });
    setBusinessType(tenant.id, type);
    return {
      tenantId: tenant.id,
      ownerId: owner.id,
      token: generateToken(
        { sub: owner.id, email, name, tenantId: tenant.id, role: 'owner' }, JWT_SECRET,
      ),
    };
  };
  const store = mkTenant('store@orderfeed.test', 'Store Co', 'ecommerce');
  const clinic = mkTenant('clinic@orderfeed.test', 'Clinic Co', 'clinic');
  const saas = mkTenant('saas@orderfeed.test', 'SaaS Co', 'saas');
  storeTenant = store.tenantId;
  clinicTenant = clinic.tenantId;
  saasTenant = saas.tenantId;
  storeOwnerToken = store.token;
  clinicOwnerToken = clinic.token;

  const viewer = userRepo.create({ email: 'viewer@orderfeed.test', password: 'password123', name: 'Viewer' });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'viewer', ?, ?, ?, ?)`,
  ).run(`tm-${viewer.id}`, storeTenant, viewer.id, viewer.email, 'Viewer', store.ownerId, now, now, now);
  viewerToken = generateToken(
    { sub: viewer.id, email: viewer.email, name: 'Viewer', tenantId: storeTenant, role: 'owner' },
    JWT_SECRET,
  );

  writeKey = enhancedRepo.create(storeTenant, 'store-orders', 'operator', store.ownerId, undefined, ['write'] as any).key;
  readKey = enhancedRepo.create(storeTenant, 'read-only', 'service', store.ownerId, undefined, ['read'] as any).key;
  clinicWriteKey = enhancedRepo.create(clinicTenant, 'clinic-orders', 'operator', clinic.ownerId, undefined, ['write'] as any).key;

  const app = express();
  app.use(express.json());
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/analytics/order-events',
    serverToServerAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo),
    tenantGuard, createOrderFeedRoutes(db));
  app.use('/api/analytics', authMiddleware(JWT_SECRET, userRepo), tenantGuard,
    createAnalyticsRoutes(new AnalyticsService(db), db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('order feed API', { timeout: 60_000 }, () => {
  it('store ingests orders via write API key; duplicates and refunds do not inflate bought', async () => {
    const first = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-1', amount: 59.95, currency: 'AUD', itemCount: 1,
      source: 'shopify', email: 'buyer@example.com', tenantId: clinicTenant,
    }, { 'x-api-key': writeKey });
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ recorded: true, duplicate: false });

    // Webhook retry of the same order: duplicate, no double count.
    const retry = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-1', amount: 59.95, currency: 'AUD', source: 'shopify',
    }, { 'x-api-key': writeKey });
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ recorded: false, duplicate: true });

    const second = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-2', amount: 99.95, currency: 'AUD', source: 'shopify',
    }, { 'x-api-key': writeKey });
    expect(second.status).toBe(202);

    // ORD-2 refunded afterwards: no longer a bought order.
    const refund = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-2', status: 'refunded',
    }, { 'x-api-key': writeKey });
    expect(refund.status).toBe(202);

    const funnel = await request('GET', '/api/analytics/visitor-funnel?days=30', undefined,
      { Authorization: `Bearer ${storeOwnerToken}` });
    expect(funnel.status).toBe(200);
    const purchase = funnel.body.engagementFunnel.stages.find((s: any) => s.type === 'purchase');
    expect(purchase).toMatchObject({ count: 1, unit: 'orders_and_recorded_sales' });
    expect(funnel.body.orderFeed).toMatchObject({
      businessKind: 'store', orders: 1,
      revenueByCurrency: [{ currency: 'AUD', amount: 59.95, orders: 1 }],
    });
    expect(funnel.body.engagementFunnel.note).toMatch(/order feed/);
    // Raw order id / buyer email never stored.
    const rows = db.prepare("SELECT properties FROM analytics_events WHERE event = 'order_purchase'").all();
    expect(JSON.stringify(rows)).not.toContain('ORD-1');
    expect(JSON.stringify(rows)).not.toContain('buyer@example.com');
    // Body tenantId was ignored: clinic got nothing.
    const clinicRows = db.prepare(
      "SELECT COUNT(*) AS c FROM analytics_events WHERE event = 'order_purchase' AND tenant_id = ?",
    ).get(clinicTenant);
    expect(clinicRows.c).toBe(0);
  });

  it('manual lead revenue still counts, and a feed order referencing that lead dedupes it', async () => {
    const leadRepo = new LeadRepository(db);
    const lead = leadRepo.create({
      tenantId: storeTenant, sessionId: 'chat-buyer', email: 'lead@example.com',
      qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
      source: 'chat',
      metadata: { revenue: { amount: 40, currency: 'AUD', recordedAt: new Date().toISOString() } },
    });
    // days=29: a fresh cache key, since the lead was written directly
    // via the repo (recorded-stage changes lag the 15s funnel cache).
    let funnel = await request('GET', '/api/analytics/visitor-funnel?days=29', undefined,
      { Authorization: `Bearer ${storeOwnerToken}` });
    // 1 feed order (ORD-1) + 1 recorded-revenue lead.
    expect(funnel.body.engagementFunnel.stages.find((s: any) => s.type === 'purchase').count).toBe(2);

    const linked = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-3', amount: 40, currency: 'AUD', leadId: lead.id,
    }, { 'x-api-key': writeKey });
    expect(linked.status).toBe(202);
    funnel = await request('GET', '/api/analytics/visitor-funnel?days=30', undefined,
      { Authorization: `Bearer ${storeOwnerToken}` });
    // Same sale now on the feed: still 2 bought, not 3.
    expect(funnel.body.engagementFunnel.stages.find((s: any) => s.type === 'purchase').count).toBe(2);
    expect(funnel.body.orderFeed.orders).toBe(2);
  });

  it('clinic and SaaS cannot ingest orders and get no purchase stage', async () => {
    const clinicPost = await request('POST', '/api/analytics/order-events', {
      orderId: 'CLINIC-1', amount: 100, currency: 'USD',
    }, { 'x-api-key': clinicWriteKey });
    expect(clinicPost.status).toBe(422);
    expect(clinicPost.body.code).toBe('ORDER_FEED_NOT_FOR_BUSINESS_TYPE');

    const clinicFunnel = await request('GET', '/api/analytics/visitor-funnel?days=30', undefined,
      { Authorization: `Bearer ${clinicOwnerToken}` });
    expect(clinicFunnel.status).toBe(200);
    expect(clinicFunnel.body.orderFeed).toBeNull();
    expect(clinicFunnel.body.engagementFunnel.stages.some((s: any) => s.type === 'purchase')).toBe(false);
    expect(clinicFunnel.body.engagementFunnel.note).not.toMatch(/purchase counts/);
  });

  it('rejects widget-token-only, read-only key, viewer JWT and anonymous callers', async () => {
    const body = { orderId: 'FORGED-1', amount: 10, currency: 'AUD' };
    const anon = await request('POST', '/api/analytics/order-events', body);
    expect(anon.status).toBe(401);
    const widgetOnly = await request('POST', '/api/analytics/order-events', body,
      { 'x-widget-token': 'public-widget-token' });
    expect(widgetOnly.status).toBe(401);
    const readOnly = await request('POST', '/api/analytics/order-events', body,
      { 'x-api-key': readKey });
    expect(readOnly.status).toBe(403);
    const viewer = await request('POST', '/api/analytics/order-events', body,
      { Authorization: `Bearer ${viewerToken}` });
    expect(viewer.status).toBe(403);
    // Staff JWT (owner) may ingest manually.
    const owner = await request('POST', '/api/analytics/order-events', {
      orderId: 'ORD-MANUAL', amount: 25, currency: 'AUD', source: 'manual',
    }, { Authorization: `Bearer ${storeOwnerToken}` });
    expect(owner.status).toBe(202);
    expect(saasTenant).toBeTruthy();
  });
});

describe('order feed latest-status wins (dash1832)', () => {
  it('paid -> refunded -> paid again records the re-payment, not a duplicate', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({ email: 'repay@orderfeed.test', password: 'password123', name: 'Repay' });
      const tenantRepay = new TenantRepository(unitDb).create({ name: 'Repay Co', ownerId: owner.id }).id;
      const at = (iso: string) => Date.parse(iso);
      const send = (body: Record<string, unknown>, nowIso: string) => {
        const v = validateOrderEvent(body, tenantRepay, at(nowIso));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenantRepay, v.event);
      };
      expect(send(
        { orderId: 'ORD-R', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-20T10:00:00Z' },
        '2026-12-20T10:00:00Z',
      )).toMatchObject({ recorded: true, duplicate: false });
      // Exact retry while paid is still a duplicate.
      expect(send(
        { orderId: 'ORD-R', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-20T10:00:00Z' },
        '2026-12-20T10:01:00Z',
      )).toMatchObject({ recorded: false, duplicate: true });
      expect(send(
        { orderId: 'ORD-R', status: 'refunded', occurredAt: '2026-12-20T12:00:00Z' },
        '2026-12-20T12:00:00Z',
      )).toMatchObject({ recorded: true, duplicate: false });
      expect(summarizeOrderFeed(unitDb as any, tenantRepay, '2026-12-01T00:00:00Z').orders).toBe(0);
      // Refund reversed / order re-paid at the same amount: the latest
      // status changed, so this must supersede the refund.
      expect(send(
        { orderId: 'ORD-R', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-20T13:00:00Z' },
        '2026-12-20T13:00:00Z',
      )).toMatchObject({ recorded: true, duplicate: false });
      expect(summarizeOrderFeed(unitDb as any, tenantRepay, '2026-12-01T00:00:00Z'))
        .toMatchObject({ orders: 1, revenueByCurrency: [{ currency: 'AUD', amount: 59.95, orders: 1 }] });
    } finally {
      unitDb.close();
    }
  });

  it('paid and refunded at the same timestamp never count as bought, either insert order', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({ email: 'tie@orderfeed.test', password: 'password123', name: 'Tie' });
      const tenantTieA = new TenantRepository(unitDb).create({ name: 'Tie A', ownerId: owner.id }).id;
      const tenantTieB = new TenantRepository(unitDb).create({ name: 'Tie B', ownerId: owner.id }).id;
      const same = '2026-12-20T10:00:00Z';
      const send = (tenant: string, body: Record<string, unknown>) => {
        const v = validateOrderEvent(body, tenant, Date.parse('2026-12-20T11:00:00Z'));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenant, v.event);
      };
      // Shopify bridge forwards refunded/cancelled with the order's
      // original processed_at unless updated_at is present, so the
      // superseding event can carry the paid event's timestamp.
      send(tenantTieA, { orderId: 'ORD-T', amount: 10, currency: 'AUD', occurredAt: same });
      send(tenantTieA, { orderId: 'ORD-T', status: 'refunded', occurredAt: same });
      send(tenantTieB, { orderId: 'ORD-T', status: 'cancelled', occurredAt: same });
      send(tenantTieB, { orderId: 'ORD-T', amount: 10, currency: 'AUD', occurredAt: same });
      expect(summarizeOrderFeed(unitDb as any, tenantTieA, '2026-12-01T00:00:00Z').orders).toBe(0);
      expect(summarizeOrderFeed(unitDb as any, tenantTieB, '2026-12-01T00:00:00Z').orders).toBe(0);
    } finally {
      unitDb.close();
    }
  });
});

describe('order feed partial refunds (dash2032)', () => {
  it('partial refund keeps the bought order at its net amount; full refund then removes it', () => {
    // Net-amount contract: amount on partially_refunded is what
    // REMAINS of the sale, and it is required like a paid amount.
    expect(validateOrderEvent({ orderId: 'x', status: 'partially_refunded' }, 't').ok).toBe(false);
    expect(validateOrderEvent(
      { orderId: 'x', status: 'partially_refunded', amount: 59.95, currency: 'AUD' }, 't').ok).toBe(true);

    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({ email: 'partial@orderfeed.test', password: 'password123', name: 'Partial' });
      const tenant = new TenantRepository(unitDb).create({ name: 'Partial Co', ownerId: owner.id }).id;
      const send = (body: Record<string, unknown>, nowIso: string) => {
        const v = validateOrderEvent(body, tenant, Date.parse(nowIso));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenant, v.event);
      };
      const summary = () => summarizeOrderFeed(unitDb as any, tenant, '2026-12-01T00:00:00Z');
      send({ orderId: 'ORD-P', amount: 119.9, currency: 'AUD', occurredAt: '2026-12-20T10:00:00Z' }, '2026-12-20T10:00:00Z');
      // One of two vests refunded: still bought, revenue is the net.
      expect(send(
        { orderId: 'ORD-P', status: 'partially_refunded', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-20T12:00:00Z' },
        '2026-12-20T12:00:00Z',
      )).toMatchObject({ recorded: true, duplicate: false });
      expect(summary()).toMatchObject({
        orders: 1, revenueByCurrency: [{ currency: 'AUD', amount: 59.95, orders: 1 }],
      });
      // Webhook retry of the same partial refund: duplicate, no change.
      expect(send(
        { orderId: 'ORD-P', status: 'partially_refunded', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-20T12:00:00Z' },
        '2026-12-20T12:01:00Z',
      )).toMatchObject({ recorded: false, duplicate: true });
      // Second partial refund lowers the net further.
      send(
        { orderId: 'ORD-P', status: 'partially_refunded', amount: 29.95, currency: 'AUD', occurredAt: '2026-12-20T13:00:00Z' },
        '2026-12-20T13:00:00Z',
      );
      expect(summary()).toMatchObject({
        orders: 1, revenueByCurrency: [{ currency: 'AUD', amount: 29.95, orders: 1 }],
      });
      // Rest refunded: no longer bought.
      send({ orderId: 'ORD-P', status: 'refunded', occurredAt: '2026-12-20T14:00:00Z' }, '2026-12-20T14:00:00Z');
      expect(summary().orders).toBe(0);
    } finally {
      unitDb.close();
    }
  });

  it('paid and partially_refunded at the same timestamp resolve to the net amount, either insert order', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({ email: 'ptie@orderfeed.test', password: 'password123', name: 'PTie' });
      const tenantA = new TenantRepository(unitDb).create({ name: 'PTie A', ownerId: owner.id }).id;
      const tenantB = new TenantRepository(unitDb).create({ name: 'PTie B', ownerId: owner.id }).id;
      const same = '2026-12-20T10:00:00Z';
      const send = (tenant: string, body: Record<string, unknown>) => {
        const v = validateOrderEvent(body, tenant, Date.parse('2026-12-20T11:00:00Z'));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenant, v.event);
      };
      send(tenantA, { orderId: 'ORD-T', amount: 119.9, currency: 'AUD', occurredAt: same });
      send(tenantA, { orderId: 'ORD-T', status: 'partially_refunded', amount: 59.95, currency: 'AUD', occurredAt: same });
      send(tenantB, { orderId: 'ORD-T', status: 'partially_refunded', amount: 59.95, currency: 'AUD', occurredAt: same });
      send(tenantB, { orderId: 'ORD-T', amount: 119.9, currency: 'AUD', occurredAt: same });
      for (const tenant of [tenantA, tenantB]) {
        expect(summarizeOrderFeed(unitDb as any, tenant, '2026-12-01T00:00:00Z')).toMatchObject({
          orders: 1, revenueByCurrency: [{ currency: 'AUD', amount: 59.95, orders: 1 }],
        });
      }
    } finally {
      unitDb.close();
    }
  });
});

describe('order feed replay corrections (dash2232)', () => {
  it('a lead-link correction is not swallowed as a duplicate; a bare replay cannot erase it', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const users = new UserRepository(unitDb);
      const tenants = new TenantRepository(unitDb);
      const owner = users.create({ email: 'leadlink@test.example', password: 'password123', name: 'LeadLink' });
      const tenantId = tenants.create({ name: 'LeadLink Co', ownerId: owner.id }).id;
      const send = (body: any) => {
        const validated = validateOrderEvent(body, tenantId);
        expect(validated.ok).toBe(true);
        if (!validated.ok) throw new Error(validated.error);
        return recordOrderEvent(unitDb as any, tenantId, validated.event);
      };
      const since = new Date(Date.now() - 86_400_000).toISOString();

      // Store reports the paid order first without the BurFlow lead id,
      // then corrects it with the link at the SAME order timestamp.
      // Swallowing the correction as a duplicate (or losing the
      // equal-timestamp tie to the bare row) leaves the lead's manual
      // revenue double-counted.
      const orderedAt = new Date(Date.now() - 3_600_000).toISOString();
      expect(send({ orderId: 'LL-1', amount: 59.95, currency: 'AUD', occurredAt: orderedAt }))
        .toEqual({ recorded: true, duplicate: false });
      expect(send({ orderId: 'LL-1', amount: 59.95, currency: 'AUD', leadId: 'lead-1', occurredAt: orderedAt }))
        .toEqual({ recorded: true, duplicate: false });
      expect(summarizeOrderFeed(unitDb as any, tenantId, since).leadIds).toEqual(['lead-1']);
      // A bare retry of the original payload must not erase the link.
      expect(send({ orderId: 'LL-1', amount: 59.95, currency: 'AUD', occurredAt: orderedAt }))
        .toEqual({ recorded: false, duplicate: true });
      expect(summarizeOrderFeed(unitDb as any, tenantId, since).leadIds).toEqual(['lead-1']);
      // Moving the link to another lead is a real correction.
      expect(send({ orderId: 'LL-1', amount: 59.95, currency: 'AUD', leadId: 'lead-2' }))
        .toEqual({ recorded: true, duplicate: false });
      const summary = summarizeOrderFeed(unitDb as any, tenantId, since);
      expect(summary.orders).toBe(1);
      expect(summary.leadIds).toEqual(['lead-2']);
    } finally {
      unitDb.close();
    }
  });

  it('past the scan cap the newest state wins: a recent refund is never lost behind old paid rows', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const users = new UserRepository(unitDb);
      const tenants = new TenantRepository(unitDb);
      const owner = users.create({ email: 'cap@test.example', password: 'password123', name: 'Cap' });
      const tenantId = tenants.create({ name: 'Cap Co', ownerId: owner.id }).id;
      const insert = unitDb.prepare(
        'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
      );
      const base = Date.now() - 86_400_000;
      const at = (i: number) => new Date(base + i * 1000).toISOString();
      const props = (orderHash: string, status: string) => JSON.stringify({
        orderHash, status, amount: 59.95, currency: 'AUD', source: 'api',
      });
      // Oldest row: order A paid. Then 20,000 other paid orders push
      // the scan past its cap, and A's refund is the newest row. An
      // oldest-first scan counts A as bought forever; a newest-first
      // scan sees the refund (older orders undercount, flagged
      // truncated, but no included order shows a stale state).
      insert.run('cap-a-paid', tenantId, 'order_purchase', props('hash-a', 'paid'), at(0));
      for (let i = 0; i < 20_000; i += 1) {
        insert.run(`cap-${i}`, tenantId, 'order_purchase', props(`hash-${i}`, 'paid'), at(i + 1));
      }
      insert.run('cap-a-refund', tenantId, 'order_purchase', props('hash-a', 'refunded'), at(20_001));
      const summary = summarizeOrderFeed(
        unitDb as any, tenantId, new Date(base - 1000).toISOString(),
      );
      expect(summary.truncated).toBe(true);
      // 19,999 of the other orders fit beside the refund; A is not bought.
      expect(summary.orders).toBe(19_999);
    } finally {
      unitDb.close();
    }
  });
});
