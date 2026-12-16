import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, HandoffRequestRepository, IncidentRepository,
  UptimeRepository, SecurityStatusRepository, ComplianceDocumentRepository,
  DpaRepository, SubprocessorRepository,
} from '@conversation-engine/saas-core';
import { createKbStatusRoutes } from '../routes/kb-status';
import { createTrustRoutes } from '../routes/trust';
import { KbJobQueue } from '../workers/kb-job-queue';
import { ConversationStateManager } from '../orchestrator/state-manager';

/**
 * Batch A (deep-audit P0 #2) cross-tenant isolation regressions:
 * handoff findBySession, session state keying, kb-status IDOR,
 * trust incident IDOR. (Global lead webhook covered in
 * lead-alert-service.test.ts.)
 */

const db = createDatabase(':memory:');
// kb_jobs ships as migration 011, not in createDatabase's inline schema.
db.exec(`CREATE TABLE IF NOT EXISTS kb_jobs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT, status TEXT,
  website_url TEXT, max_depth INTEGER, max_pages INTEGER, payload TEXT,
  result TEXT, error_message TEXT, created_at TEXT, updated_at TEXT, completed_at TEXT
)`);
const now = new Date().toISOString();
db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run('owner-1', 'owner@example.com', 'x', 'Owner', now, now);
for (const t of ['tenant-a', 'tenant-b']) {
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(t, t, t, 'owner-1', now, now);
}

async function request(
  app: express.Express, method: string, path: string, body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = body ? JSON.stringify(body) : undefined;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.on('error', reject);
      r.end(payload);
    });
  });
}

/** Simulates auth + tenantGuard having resolved the caller's tenant. */
function asTenant(tenantId: string) {
  return (req: any, _res: any, next: any) => {
    req.user = { sub: 'user-1', role: 'admin', tenantId };
    req.tenantId = tenantId;
    next();
  };
}

describe('handoff repository tenant scoping', () => {
  const repo = new HandoffRequestRepository(db as any);
  it('findBySession does not return another tenant\'s handoff for a reused sessionId', () => {
    repo.create({ tenantId: 'tenant-a', sessionId: 'shared-session', visitorEmail: 'a@example.com' });
    expect(repo.findBySession('tenant-b', 'shared-session')).toBeNull();
    expect(repo.findBySession('tenant-a', 'shared-session')?.visitorEmail).toBe('a@example.com');
  });
  it('resolve cannot resolve another tenant\'s handoff', () => {
    const h = repo.create({ tenantId: 'tenant-a', sessionId: 'resolve-session' });
    expect(repo.resolve(h.id, 'tenant-b', 'attacker')).toBeNull();
    expect(repo.findBySession('tenant-a', 'resolve-session')?.status).toBe('pending');
    expect(repo.resolve(h.id, 'tenant-a', 'agent-1')?.status).toBe('resolved');
  });
});

describe('incident repository tenant scoping', () => {
  const repo = new IncidentRepository(db as any);
  it('updateStatus cannot mutate another tenant\'s incident', () => {
    const inc = repo.create('tenant-a', 'Outage', 'desc', 'high' as any);
    expect(repo.updateStatus(inc.id, 'tenant-b', 'resolved' as any)).toBeNull();
    expect(repo.findById(inc.id)?.status).not.toBe('resolved');
    expect(repo.updateStatus(inc.id, 'tenant-a', 'resolved' as any)?.status).toBe('resolved');
  });
});

describe('session state tenant keying', () => {
  it('same sessionId under two tenants gets independent state', () => {
    const mgr = new ConversationStateManager();
    const a = mgr.getOrCreate('shared', 'tenant-a');
    a.conversationSummary = 'tenant-a secret';
    a.turnCount = 7;
    const b = mgr.getOrCreate('shared', 'tenant-b');
    expect(b).not.toBe(a);
    expect(b.tenantId).toBe('tenant-b');
    expect(b.conversationSummary).toBe('');
    expect(b.turnCount).toBe(0);
    expect(mgr.get('shared', 'tenant-a')?.conversationSummary).toBe('tenant-a secret');
    mgr.delete('shared', 'tenant-b');
    expect(mgr.get('shared', 'tenant-a')).toBeTruthy();
  });
});

describe('kb-status IDOR', () => {
  function app() {
    const a = express();
    a.use(express.json());
    // Mounted exactly like index.ts (params invisible to mount middleware);
    // asTenant stands in for auth + tenantGuard resolving the JWT claim.
    a.use('/api/tenants', asTenant('tenant-a'), createKbStatusRoutes({ db: db as any, kbJobQueue: new KbJobQueue(db as any) }));
    return a;
  }
  it('403 when :tenantId is another tenant', async () => {
    const res = await request(app(), 'GET', '/api/tenants/tenant-b/kb-status');
    expect(res.status).toBe(403);
  });
  it('200 for own tenant', async () => {
    const res = await request(app(), 'GET', '/api/tenants/tenant-a/kb-status');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('unconfigured');
  });
});

describe('trust incident IDOR', () => {
  it('PUT /incidents/:id/status 404s for another tenant\'s incident', async () => {
    const incidentRepo = new IncidentRepository(db as any);
    const inc = incidentRepo.create('tenant-a', 'Leak', 'desc', 'low' as any);
    const a = express();
    a.use(express.json());
    a.use('/api/trust', asTenant('tenant-b'), createTrustRoutes(
      new UptimeRepository(db as any), new SecurityStatusRepository(db as any), incidentRepo,
      new ComplianceDocumentRepository(db as any), new DpaRepository(db as any), new SubprocessorRepository(db as any),
    ));
    const res = await request(a, 'PUT', `/api/trust/incidents/${inc.id}/status`, { status: 'resolved' });
    expect(res.status).toBe(404);
    expect(incidentRepo.findById(inc.id)?.status).not.toBe('resolved');
  });
});

afterAll(() => db.close());
