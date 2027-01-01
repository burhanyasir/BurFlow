/**
 * Typed-plan per-tenant override (Phase 4 prep, 2027-01-01).
 * Precedence tenant value (migration 031) > env > default(off);
 * tenant live still fail-safes to shadow (canary gate); boolean-only
 * legacy rows never select a mode; other tenants' rows never apply.
 * Fixture data only, paisa 0.
 */
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'module';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository, TeamMemberRepository, WidgetConfigRepository,
  AuditLogRepository, readTypedPlanModeOverride,
  readTypedPlanModeOverrideAsync, resolveTypedPlanMode,
  resolveTypedPlanModeWithSource,
  type ProductRecord, type SqlDatabase,
} from '@conversation-engine/saas-core';
import { runTypedShadowTurn } from '../services/typed-shadow';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

// node:sqlite via createRequire (same pattern as phase-1 tests).
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const TENANT = 'fixture-tenant-override';
const OTHER = 'fixture-tenant-other';
const NOW = '2027-01-01T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });

const vest: ProductRecord = {
  id: 'rec-vest', tenantId: TENANT, title: 'Dog Cooling Vest',
  sourceUrl: 'https://fixture.example/vest', sourceHash: 'fixture-hash',
  sourceKind: 'shopify-feed', observedAt: NOW, validUntil: null,
  confidence: 0.95, ownerApproved: false, status: 'active',
  kind: 'product', productId: 'dog cooling vest',
  options: [{
    optionId: 'vest-single', form: 'single', units: 1, variant: null,
    priceCents: 5995, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: null, buyUrl: null, description: null,
};
const records = [vest];

function memoryDb(withValueColumn = true): SqlDatabase {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE tenant_feature_flag_overrides (
    tenant_id TEXT NOT NULL, flag_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    ${withValueColumn ? 'value TEXT,' : ''}
    updated_by TEXT, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, flag_key))`);
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: any) => fn,
    close: () => raw.close(),
  } as SqlDatabase;
}

function setOverride(db: SqlDatabase, tenantId: string,
  enabled: number, value: string | null) {
  db.prepare(`INSERT INTO tenant_feature_flag_overrides
    (tenant_id, flag_key, enabled, value, updated_at)
    VALUES (?, 'typed_plan_mode', ?, ?, ?)`)
    .run(tenantId, enabled, value, NOW);
}

describe('precedence: tenant > env > default', () => {
  it.each([
    // [tenantOverride, env, mode, source]
    ['shadow', undefined, 'shadow', 'tenant'],
    ['shadow', 'off', 'shadow', 'tenant'],
    ['off', 'shadow', 'off', 'tenant'],
    ['off', 'live', 'off', 'tenant'],
    ['live', 'off', 'live', 'tenant'],
    [null, 'shadow', 'shadow', 'env'],
    [null, 'live', 'live', 'env'],
    [null, undefined, 'off', 'default'],
    ['banana', 'shadow', 'shadow', 'env'],
    ['banana', undefined, 'off', 'default'],
    [null, 'banana', 'off', 'default'],
    [' Shadow ', 'off', 'shadow', 'tenant'],
  ] as const)('tenant=%s env=%s -> %s (%s)',
    (tenantOverride, envMode, mode, source) => {
      const r = resolveTypedPlanModeWithSource({
        tenantOverride,
        env: envMode ? { BURFLOW_TYPED_PLAN_MODE: envMode } : {},
      });
      expect(r).toEqual({ mode, source });
      expect(resolveTypedPlanMode({
        tenantOverride,
        env: envMode ? { BURFLOW_TYPED_PLAN_MODE: envMode } : {},
      })).toBe(mode);
    });
});

describe('honoured DB reader', () => {
  it('reads only this tenant\'s typed_plan_mode value (isolation)', () => {
    const db = memoryDb();
    setOverride(db, OTHER, 1, 'shadow');
    expect(readTypedPlanModeOverride(db, TENANT)).toBeNull();
    setOverride(db, TENANT, 0, 'off');
    expect(readTypedPlanModeOverride(db, TENANT)).toBe('off');
    expect(readTypedPlanModeOverride(db, OTHER)).toBe('shadow');
    db.close();
  });

  it('boolean-only legacy row never selects a mode', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, null);
    expect(readTypedPlanModeOverride(db, TENANT)).toBeNull();
    db.close();
  });

  it('pre-031 table (no value column) fail-safes to null, no throw', () => {
    const db = memoryDb(false);
    db.prepare(`INSERT INTO tenant_feature_flag_overrides
      (tenant_id, flag_key, enabled, updated_at) VALUES (?, 'typed_plan_mode', 1, ?)`)
      .run(TENANT, NOW);
    expect(readTypedPlanModeOverride(db, TENANT)).toBeNull();
    db.close();
  });

  it('missing table fail-safes to null, no throw', () => {
    const raw = new DatabaseSync(':memory:');
    const db = {
      dialect: 'sqlite',
      prepare: (sql: string) => {
        const stmt = raw.prepare(sql);
        return { get: (...p: unknown[]) => stmt.get(...(p as any[])),
          all: () => [], run: () => ({ changes: 0 }) };
      },
      exec: (s: string) => raw.exec(s), transaction: (f: any) => f,
      close: () => raw.close(),
    } as unknown as SqlDatabase;
    expect(readTypedPlanModeOverride(db, TENANT)).toBeNull();
    db.close();
  });

  it('async twin: same value, DB error -> null', async () => {
    const ok = { get: async () => ({ value: 'shadow' }) } as any;
    expect(await readTypedPlanModeOverrideAsync(ok, TENANT)).toBe('shadow');
    const bad = { get: async () => { throw new Error('down'); } } as any;
    expect(await readTypedPlanModeOverrideAsync(bad, TENANT)).toBeNull();
    const empty = { get: async () => undefined } as any;
    expect(await readTypedPlanModeOverrideAsync(empty, TENANT)).toBeNull();
  });
});

describe('shadow turn honours the override', () => {
  it('tenant shadow with env off runs shadow, source=tenant', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'buy vest', legacyAnswer: 'A$59.95', tenantId: TENANT,
      capability: petStore, records, log, env: {},
      tenantOverride: 'shadow', now: NOW,
    });
    expect(r.requestedMode).toBe('shadow');
    expect(r.modeSource).toBe('tenant');
    expect(r.effectiveMode).toBe('shadow');
    expect(r.ran).toBe(true);
    expect(log.mock.calls[0][0]).toMatchObject({
      event: 'typed-shadow', modeSource: 'tenant',
      requestedMode: 'shadow', liveCutoverDeferred: false,
    });
  });

  it('env shadow + tenant off = off, typed path not invoked', async () => {
    const loader = vi.fn(() => records);
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'buy vest', legacyAnswer: 'x', tenantId: TENANT,
      capability: petStore, records: loader, log,
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' },
      tenantOverride: 'off', now: NOW,
    });
    expect(r.requestedMode).toBe('off');
    expect(r.modeSource).toBe('tenant');
    expect(r.ran).toBe(false);
    expect(loader).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('tenant live is recorded but deferred to shadow (canary gate)', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'buy vest', legacyAnswer: 'A$59.95', tenantId: TENANT,
      capability: petStore, records, log, env: {},
      tenantOverride: 'live', now: NOW,
    });
    expect(r.requestedMode).toBe('live');
    expect(r.effectiveMode).toBe('shadow');
    expect(r.liveCutoverDeferred).toBe(true);
    expect(r.ran).toBe(true);
    expect(log.mock.calls[0][0]).toMatchObject({
      modeSource: 'tenant', liveCutoverDeferred: true,
    });
  });

  it('invalid tenant value falls back to env, never enables alone', async () => {
    const loader = vi.fn(() => records);
    const off = await runTypedShadowTurn({
      message: 'buy vest', legacyAnswer: 'x', tenantId: TENANT,
      capability: petStore, records: loader, env: {},
      tenantOverride: 'banana', now: NOW,
    });
    expect(off.requestedMode).toBe('off');
    expect(off.ran).toBe(false);
    expect(loader).not.toHaveBeenCalled();
    const envShadow = await runTypedShadowTurn({
      message: 'buy vest', legacyAnswer: 'A$59.95', tenantId: TENANT,
      capability: petStore, records, env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' },
      tenantOverride: 'banana', now: NOW,
    });
    expect(envShadow.requestedMode).toBe('shadow');
    expect(envShadow.modeSource).toBe('env');
  });
});

// ─── Owner-admin surface (value persistence/listing) ────────────
const TEST_DB = join(__dirname, '__test_typed_plan_override_jan1__.db');
const JWT_SECRET = 'test-secret-typed-plan-override';
const OWNER_EMAIL = 'platform-owner@test.com';
let db: any; let app: express.Express; let ownerToken: string;
let tenantId: string; let otherTenantId: string;

function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* noop */ }
            resolve({ status: res.statusCode, body: parsed });
          });
        });
      if (body) r.write(JSON.stringify(body));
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
  const subRepo = new SubscriptionRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db),
    new UsageRepository(db), new KnowledgeBaseRepository(db),
    new KbDocumentRepository(db), new ApiKeyRepository(db),
    new AnalyticsRepository(db), subRepo, new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET,
    { list: () => ({ items: [], total: 0 }), getTotalCount: () => 0, getTodayCount: () => 0 },
    db, db, new WidgetConfigRepository(db), null,
    { auditRepo: new AuditLogRepository(db) },
  ));
  const owner = userRepo.create(
    { email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' });
  const customer = userRepo.create(
    { email: 'customer@test.com', password: 'password123', name: 'Customer' });
  tenantId = tenantRepo.create({ name: 'Override Co', ownerId: customer.id }).id;
  otherTenantId = tenantRepo.create({ name: 'Other Co', ownerId: customer.id }).id;
  subRepo.init(tenantId, 'free' as any);
  subRepo.init(otherTenantId, 'free' as any);
});

afterAll(() => {
  try { db?.close(); } catch { /* noop */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('owner-admin typed_plan_mode value', () => {
  it('value-only write persists, lists, and is honoured by the reader', async () => {
    const set = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'typed_plan_mode', value: 'shadow' }, ownerToken);
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ ok: true, value: 'shadow', enabled: true });
    const list = await request('GET',
      `/api/owner/feature-flags?tenantId=${tenantId}`, undefined, ownerToken);
    expect(list.body.tenantOverrides).toContainEqual(expect.objectContaining({
      tenantId, flagKey: 'typed_plan_mode', value: 'shadow', enabled: true,
    }));
    expect(list.body.globalFlags).toContainEqual(expect.objectContaining({
      key: 'BURFLOW_TYPED_PLAN_MODE', readOnly: true,
    }));
    // The stored row is what the chat reader honours; other tenant: none.
    expect(readTypedPlanModeOverride(db, tenantId)).toBe('shadow');
    expect(readTypedPlanModeOverride(db, otherTenantId)).toBeNull();
  });

  it('invalid mode value is rejected 400 and stores nothing new', async () => {
    const res = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'typed_plan_mode', value: 'banana' }, ownerToken);
    expect(res.status).toBe(400);
    expect(readTypedPlanModeOverride(db, tenantId)).toBe('shadow');
  });

  it('off mirrors enabled=false; enabled:null removes the row', async () => {
    const off = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'typed_plan_mode', value: 'off' }, ownerToken);
    expect(off.body).toMatchObject({ value: 'off', enabled: false });
    expect(readTypedPlanModeOverride(db, tenantId)).toBe('off');
    const removed = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'typed_plan_mode', enabled: null }, ownerToken);
    expect(removed.body).toMatchObject({ ok: true, enabled: null, value: null });
    expect(readTypedPlanModeOverride(db, tenantId)).toBeNull();
  });

  it('boolean-only write still works and selects no mode', async () => {
    const set = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'typed_plan_mode', enabled: true }, ownerToken);
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ enabled: true, value: null });
    expect(readTypedPlanModeOverride(db, tenantId)).toBeNull();
  });
});
