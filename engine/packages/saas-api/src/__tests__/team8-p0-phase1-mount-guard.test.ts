/**
 * Team 8 — P0 Phase 1 mount-guard integration (LOCAL, flag default OFF).
 *
 * team8-p0-phase1-wiring.test.ts pins the flag contract with FAKE
 * auth/tenantGuard. This suite mounts the routes exactly as index.ts
 * does — real authMiddleware + real requireTenant(tenantRepo) + real
 * adminOrOwner(tenantRepo) — and proves the guard chain end to end:
 *  - Flag OFF: a real owner token still gets 404 everywhere, zero
 *    quality SQL (dark means dark, not "hidden behind auth").
 *  - Flag ON: owner sees only their tenant's gaps; cross-tenant
 *    selection via header/query/body is 403; a demoted viewer or
 *    support_agent carrying a stale 'owner' JWT claim is 403 (DB role
 *    wins); a removed/non-member with a tenant claim is 403; an admin
 *    member is 200; bad/tenant-less tokens never reach the handlers.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { createDatabase, TenantRepository } from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant, enforceTenantAccess } from '../middleware/tenant';
import { adminOrOwner } from '../middleware/roles';
import { mountKnowledgeQualityRoutes } from '../services/knowledge-quality/wiring';

const SECRET = 'team8-mount-guard-secret';
let server: http.Server | undefined;
let port = 0;

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

function request(
  method: string,
  path: string,
  opts: { token?: string; body?: any; headers?: Record<string, string> } = {},
) {
  return new Promise<{ status: number; json: any }>((resolve, reject) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(opts.headers || {}),
    };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json: any = null;
          try { json = JSON.parse(raw || '{}'); } catch { /* 404 html */ }
          resolve({ status: res.statusCode || 0, json });
        });
      },
    );
    req.on('error', reject);
    req.end(opts.body === undefined ? undefined : JSON.stringify(opts.body));
  });
}

function asyncAdapter(db: any, sqlLog: string[]) {
  const guard = (sql: string) => { sqlLog.push(sql); };
  return {
    dialect: 'sqlite',
    query: async (sql: string, params: unknown[] = []) => { guard(sql); return db.prepare(sql).all(...params); },
    get: async (sql: string, params: unknown[] = []) => { guard(sql); return db.prepare(sql).get(...params); },
    run: async (sql: string, params: unknown[] = []) => { guard(sql); return db.prepare(sql).run(...params); },
    exec: async (sql: string) => { guard(sql); return db.exec(sql); },
  } as any;
}

const now = () => new Date().toISOString();

function seedUser(db: any, id: string) {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, `${id}@example.com`, 'x', id, now(), now());
}

function seedTenant(db: any, id: string, ownerId: string) {
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, ownerId, now(), now());
}

function seedMember(db: any, tenantId: string, userId: string, role: string) {
  db.prepare(
    `INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`tm-${tenantId}-${userId}`, tenantId, userId, `${userId}@example.com`, userId, role, 'owner-a', now(), now(), now());
}

function seedGap(db: any, tenantId: string, topic: string, question: string) {
  db.prepare(
    'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(`cluster-${tenantId}`, tenantId, topic, question, 1, 0.2, now(), now());
  db.prepare(
    'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(`q-${tenantId}`, tenantId, 'conv-1', question, 0.2, 'unanswered', 'none', `cluster-${tenantId}`, now());
}

function seedSuggestion(db: any, id: string, tenantId: string) {
  db.prepare(
    `INSERT INTO knowledge_suggestions (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
     VALUES (?, ?, ?, 'update_faq', 'Shipping', '', 10, 'active', 1, ?)`,
  ).run(id, tenantId, `cluster-${tenantId}`, now());
}

const token = (claims: any, secret = SECRET) =>
  jwt.sign(claims, secret, { algorithm: 'HS256', expiresIn: '1h' });

/** Mount exactly as index.ts does, with the real middleware chain. */
function mountApp(env: Record<string, string | undefined>) {
  const db = createDatabase(':memory:');
  seedUser(db, 'owner-a'); seedUser(db, 'owner-b');
  seedUser(db, 'viewer-a'); seedUser(db, 'support-a'); seedUser(db, 'admin-a');
  seedTenant(db, 'tenant-a', 'owner-a');
  seedTenant(db, 'tenant-b', 'owner-b');
  seedMember(db, 'tenant-a', 'viewer-a', 'viewer');
  seedMember(db, 'tenant-a', 'support-a', 'support_agent');
  seedMember(db, 'tenant-a', 'admin-a', 'admin');
  seedGap(db, 'tenant-a', 'shipping', 'How long does shipping take?');
  seedGap(db, 'tenant-b', 'returns', 'What is the returns window?');
  seedSuggestion(db, 'sug-b', 'tenant-b');

  const tenantRepo = new TenantRepository(db);
  const sqlLog: string[] = [];
  const app = express();
  app.use(express.json());
  const mounted = mountKnowledgeQualityRoutes(app, {
    auth: authMiddleware(SECRET),
    tenantGuard: requireTenant(tenantRepo),
    tenantAccessGuard: enforceTenantAccess(),
    ownerGate: adminOrOwner(tenantRepo),
    asyncDb: asyncAdapter(db, sqlLog),
    kbWriter: async () => {},
    env,
  });
  server = app.listen(0);
  port = (server.address() as any).port;
  return { db, mounted, sqlLog };
}

const ownerA = () => token({ sub: 'owner-a', email: 'owner-a@example.com', tenantId: 'tenant-a', role: 'owner' });

describe('P0 Phase1 mount guard — real middleware chain, flag OFF', () => {
  it('flag OFF: real owner token gets 404 everywhere, zero quality SQL', async () => {
    const { mounted, sqlLog } = mountApp({});
    expect(mounted).toBe(false);
    for (const [method, path, body] of [
      ['GET', '/api/knowledge-quality/gaps', undefined],
      ['GET', '/api/knowledge-quality/quality/summary', undefined],
      ['POST', '/api/knowledge-quality/suggestions/sug-b/dismiss', {}],
      ['POST', '/api/knowledge-quality/gaps/cluster-tenant-a/draft', {}],
    ] as const) {
      const res = await request(method, path, { token: ownerA(), body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(sqlLog).toEqual([]);
  });
});

describe('P0 Phase1 mount guard — real middleware chain, flag ON', () => {
  it('owner sees only own tenant gaps (no cross-tenant leak)', async () => {
    const { mounted } = mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    expect(mounted).toBe(true);
    const res = await request('GET', '/api/knowledge-quality/gaps', { token: ownerA() });
    expect(res.status).toBe(200);
    expect(res.json.gaps).toHaveLength(1);
    expect(res.json.gaps[0].topic).toBe('shipping');
    expect(JSON.stringify(res.json)).not.toContain('returns window');
  });

  it('cross-tenant selection via header or query is 403', async () => {
    mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    const viaHeader = await request('GET', '/api/knowledge-quality/gaps', {
      token: ownerA(), headers: { 'x-tenant-id': 'tenant-b' },
    });
    expect(viaHeader.status).toBe(403);
    const viaQuery = await request('GET', '/api/knowledge-quality/gaps?tenantId=tenant-b', {
      token: ownerA(),
    });
    expect(viaQuery.status).toBe(403);
  });

  it('body tenantId mismatch on a write is 403 and the other tenant row is untouched', async () => {
    const { db } = mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    const res = await request('POST', '/api/knowledge-quality/suggestions/sug-b/dismiss', {
      token: ownerA(), body: { tenantId: 'tenant-b' },
    });
    expect(res.status).toBe(403);
    const row = db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get('sug-b');
    expect(row.status).toBe('active');
    // Same write without the body claim is tenant-scoped: not found, not acted on.
    const scoped = await request('POST', '/api/knowledge-quality/suggestions/sug-b/dismiss', {
      token: ownerA(), body: {},
    });
    expect(scoped.status).toBe(404);
    expect(db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get('sug-b').status).toBe('active');
  });

  it('demoted viewer / support_agent with stale owner JWT claim is 403 (DB role wins)', async () => {
    mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    for (const sub of ['viewer-a', 'support-a']) {
      const stale = token({ sub, tenantId: 'tenant-a', role: 'owner' });
      const res = await request('GET', '/api/knowledge-quality/gaps', { token: stale });
      expect(res.status, sub).toBe(403);
    }
  });

  it('admin member is 200; non-member with tenant claim is 403', async () => {
    mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    const admin = token({ sub: 'admin-a', tenantId: 'tenant-a', role: 'viewer' });
    expect((await request('GET', '/api/knowledge-quality/gaps', { token: admin })).status).toBe(200);
    const outsider = token({ sub: 'owner-b', tenantId: 'tenant-a', role: 'owner' });
    expect((await request('GET', '/api/knowledge-quality/gaps', { token: outsider })).status).toBe(403);
  });

  it('no token / wrong-secret token / tenant-less token never reach handlers', async () => {
    mountApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' });
    expect((await request('GET', '/api/knowledge-quality/gaps')).status).toBe(401);
    const forged = token({ sub: 'owner-a', tenantId: 'tenant-a', role: 'owner' }, 'wrong-secret');
    expect((await request('GET', '/api/knowledge-quality/gaps', { token: forged })).status).toBe(401);
    const tenantless = token({ sub: 'owner-a', role: 'owner' });
    const res = await request('GET', '/api/knowledge-quality/gaps', {
      token: tenantless, headers: { 'x-tenant-id': 'tenant-a' },
    });
    expect(res.status).toBe(403);
  });
});
