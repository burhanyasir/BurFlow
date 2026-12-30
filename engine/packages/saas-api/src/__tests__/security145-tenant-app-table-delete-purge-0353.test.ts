/**
 * security145 (hunt 0353, 2026-12-30): tenant deletion relies on the
 * tenants FK cascade for DB rows, but three tenant-keyed tables are
 * created by app code (DataSourceStore.ensureTables /
 * ensureKnowledgeQualitySchema) WITHOUT a REFERENCES tenants(id)
 * clause in the shape the app actually creates on the SQLite schema
 * (database.ts builds its schema instead of running migrations, so
 * migration 022/025's FK never lands there; a fresh DB where
 * ensureTables runs first keeps the FK-less shape forever because
 * CREATE TABLE IF NOT EXISTS then no-ops the migration). None of the
 * three deletion routes purged them either, so a deleted workspace
 * left behind:
 *   - tenant_data_sources: the encrypted external-DB connection
 *     string (credentials retained after deletion),
 *   - tenant_synced_records: rows synced out of the customer's own
 *     database (fields_json/chunk_text),
 *   - conversation_quality_turns: visitor questions verbatim.
 * A same-id re-bootstrap would also inherit them.
 *
 * UPDATE after reproduce: TenantRepository.delete DOES purge these
 * tables for the NAMED tenant (repositories.ts optional list), so a
 * plain workspace delete is clean. The residual is the agency shape
 * (security144's cascade): deleting the parent cascade-deletes the
 * child tenant row, but delete() only runs its optional-table purge
 * for the parent id — the child's data-source credentials, synced
 * records and quality turns survive. Same for account delete (child
 * processed via cascade) and platform-owner delete.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Server } from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  ConversationRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createTenantRoutes } from '../routes/tenants';
import { createAccountRoutes } from '../routes/account';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

const JWT_SECRET = 'security145-test-secret';
const OWNER_EMAIL = 'platform-owner@security145.test';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let appServer: Server;
let base: string;
let ownerToken: string;
let savedOwnerEmail: string | undefined;

async function request(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

/** Victim workspace + unrelated neighbour, each with app-table rows. */
function seed(key: string) {
  const owner = userRepo.create({
    email: `${key}@security145.test`, password: 'password123', name: `${key} Owner`,
  });
  const victim = tenantRepo.create({ name: `${key} Agency`, ownerId: owner.id });
  const child = tenantRepo.create({
    name: `${key} Client`, ownerId: owner.id, parentTenantId: victim.id,
  });
  const neighbourOwner = userRepo.create({
    email: `${key}-neighbour@security145.test`, password: 'password123', name: 'Neighbour',
  });
  const neighbour = tenantRepo.create({ name: `${key} Neighbour`, ownerId: neighbourOwner.id });
  for (const [label, tenant] of Object.entries({ victim, child, neighbour })) {
    db.prepare(`INSERT INTO tenant_data_sources
      (id, tenant_id, name, dialect, encrypted_connection_string, created_at, updated_at)
      VALUES (?, ?, ?, 'postgres', ?, '2026-01-01', '2026-01-01')`)
      .run(`${key}-${label}-src`, tenant.id, `${label} db`, `enc:${key}-${label}`);
    db.prepare(`INSERT INTO tenant_synced_records
      (id, tenant_id, data_source_id, table_name, record_key, title, fields_json, chunk_text, synced_at)
      VALUES (?, ?, ?, 'customers', '1', 'Cust', '{"email":"c@example.test"}', 'chunk', '2026-01-01')`)
      .run(`${key}-${label}-rec`, tenant.id, `${key}-${label}-src`);
    db.prepare(`INSERT INTO conversation_quality_turns
      (id, tenant_id, conversation_id, question, created_at)
      VALUES (?, ?, 'conv-1', 'where is my order?', '2026-01-01')`)
      .run(`${key}-${label}-turn`, tenant.id);
  }
  return { owner, victim, child, neighbour };
}

function appRows(tenantId: string) {
  return {
    sources: db.prepare('SELECT * FROM tenant_data_sources WHERE tenant_id = ?').all(tenantId),
    records: db.prepare('SELECT * FROM tenant_synced_records WHERE tenant_id = ?').all(tenantId),
    turns: db.prepare('SELECT * FROM conversation_quality_turns WHERE tenant_id = ?').all(tenantId),
  };
}

function expectPurged(victimId: string, childId: string, neighbourId: string) {
  expect(tenantRepo.findById(victimId)).toBeNull();
  expect(tenantRepo.findById(childId)).toBeNull();
  expect(appRows(victimId)).toEqual({ sources: [], records: [], turns: [] });
  expect(appRows(childId)).toEqual({ sources: [], records: [], turns: [] });
  const kept = appRows(neighbourId);
  expect(kept.sources).toHaveLength(1);
  expect(kept.records).toHaveLength(1);
  expect(kept.turns).toHaveLength(1);
  expect(tenantRepo.findById(neighbourId)).not.toBeNull();
}

beforeAll(async () => {
  savedOwnerEmail = process.env.OWNER_EMAIL;
  process.env.OWNER_EMAIL = OWNER_EMAIL;

  db = createDatabase(':memory:');
  // Exact app-created shapes (db-connector ensureTables /
  // ensureKnowledgeQualitySchema): no FK to tenants.
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_data_sources (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
      dialect TEXT NOT NULL, encrypted_connection_string TEXT NOT NULL,
      allowlist_json TEXT NOT NULL DEFAULT '[]',
      sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
      last_sync_at TEXT, last_sync_status TEXT, last_sync_error TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tenant_synced_records (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      data_source_id TEXT NOT NULL, table_name TEXT NOT NULL,
      record_key TEXT NOT NULL, title TEXT NOT NULL,
      fields_json TEXT NOT NULL DEFAULT '{}',
      chunk_text TEXT NOT NULL DEFAULT '', synced_at TEXT NOT NULL,
      UNIQUE (tenant_id, data_source_id, table_name, record_key));
    CREATE TABLE IF NOT EXISTS conversation_quality_turns (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, question TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'general', score INTEGER NOT NULL DEFAULT 100,
      flag_unavailable INTEGER NOT NULL DEFAULT 0,
      flag_decline_in_scope INTEGER NOT NULL DEFAULT 0,
      flag_wrong_price INTEGER NOT NULL DEFAULT 0,
      flag_leak INTEGER NOT NULL DEFAULT 0,
      is_knowledge_gap INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL);
  `);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);

  const platformOwner = userRepo.create({
    email: OWNER_EMAIL, password: 'password123', name: 'Platform Owner',
  });
  ownerToken = jwt.sign(
    { sub: platformOwner.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  const app = express();
  app.use(express.json());
  const stubUser = (req: any, _res: any, next: any) => {
    req.user = { sub: req.headers['x-test-user'], role: 'owner' };
    next();
  };
  app.use('/api/tenants', stubUser, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, {
    knowledgeDb: db, apiKeyRepo,
  }));
  app.use('/api/account', stubUser, createAccountRoutes(userRepo, tenantRepo, {
    knowledgeDb: db, apiKeyRepo,
  }));
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db), apiKeyRepo,
    new AnalyticsRepository(db), new SubscriptionRepository(db),
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db, db,
  ));
  await new Promise<void>((resolve) => { appServer = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(appServer.address() as any).port}`;
});

afterAll(async () => {
  if (savedOwnerEmail === undefined) delete process.env.OWNER_EMAIL;
  else process.env.OWNER_EMAIL = savedOwnerEmail;
  await new Promise<void>((resolve) => appServer.close(() => resolve()));
});

describe('security145 tenant app tables purged on deletion', () => {
  it('workspace delete purges data sources, synced records, quality turns', async () => {
    const s = seed('alpha');
    const res = await request('DELETE', `/api/tenants/${s.victim.id}`,
      { password: 'password123' }, { 'x-test-user': s.owner.id });
    expect(res.status).toBe(200);
    expectPurged(s.victim.id, s.child.id, s.neighbour.id);
  });

  it('account delete purges them too', async () => {
    const s = seed('bravo');
    const res = await request('DELETE', '/api/account',
      { password: 'password123' }, { 'x-test-user': s.owner.id });
    expect(res.status).toBe(200);
    expectPurged(s.victim.id, s.child.id, s.neighbour.id);
  });

  it('platform-owner delete purges them too', async () => {
    const s = seed('charlie');
    const res = await request('DELETE', `/api/owner/tenants/${s.victim.id}`, undefined,
      { Authorization: `Bearer ${ownerToken}` });
    expect(res.status).toBe(200);
    expectPurged(s.victim.id, s.child.id, s.neighbour.id);
  });
});
