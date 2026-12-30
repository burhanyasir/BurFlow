/**
 * security137: the stored-URL class's remaining writers.
 * security131-136 fenced every dedicated URL field to a public host
 * (payment screenshot, branding/profile images, business website,
 * widget links, KB sourceUrl), but two writers still stored raw:
 *  1. PUT /tenants/:id wholesale settings — settings.slackWebhookUrl
 *     (the Settings > Notifications lead-alert dispatch target, twin
 *     of the widget-config Slack URL that has a save-time https/
 *     public-host guard) accepted http://, private/loopback hosts,
 *     embedded credentials, nonstandard ports and javascript: with no
 *     validation at all; settings.business.website likewise bypassed
 *     the security133 website guard that the top-level `website`
 *     field on the same route goes through.
 *  2. POST /trust/dpa fileUrl — http(s)/no-credentials only, so a
 *     private/loopback/.local URL was stored and handed back by
 *     GET /trust/dpa (any tenant member) and the compliance list
 *     carried legacy fileUrls verbatim.
 * Fix: new/changed settings values must pass the same guards as
 * their dedicated twins (round-tripping a legacy stored value and
 * clearing stay open so wholesale settings saves never break);
 * DPA write requires a public http(s) URL and both trust reads drop
 * legacy non-public fileUrls. Public values byte-identical.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, generateToken,
  UptimeRepository, SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
} from '@conversation-engine/saas-core';
import { createTenantRoutes } from '../routes/tenants';
import { createTrustRoutes } from '../routes/trust';
import { authMiddleware } from '../middleware/auth';

const JWT_SECRET = 'security137-test-secret';
let db: any;
let tenantRepo: TenantRepository;
let dpaRepo: DpaRepository;
let complianceRepo: ComplianceDocumentRepository;
let server: any;
let baseUrl: string;
let tenantId = '';
let token = '';

async function request(path: string, opts: { method?: string; body?: any } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* no json */ }
  return { status: res.status, body };
}

const settingsOf = () => (tenantRepo.findById(tenantId) as any).settings || {};

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({ email: 'owner@sec137.example', password: 'password123', name: 'Sec137 Owner' });
  // Verified so the security47 pre-hijack gate is not what blocks us.
  (db as any).prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(owner.id);
  tenantId = tenantRepo.create({ name: 'Sec137 Co', ownerId: owner.id, notificationEmail: owner.email }).id;
  token = generateToken({ sub: owner.id, email: owner.email, name: owner.name, tenantId, role: 'owner', tv: 0 } as any, JWT_SECRET);
  dpaRepo = new DpaRepository(db);
  complianceRepo = new ComplianceDocumentRepository(db);
  const app = express();
  app.use(express.json());
  app.use('/api/tenants', authMiddleware(JWT_SECRET, userRepo), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  app.use('/api/trust', (req: any, _res: any, next: any) => {
    req.tenantId = tenantId;
    req.user = { sub: owner.id, role: 'owner', name: owner.name };
    next();
  }, createTrustRoutes(
    new UptimeRepository(db), new SecurityStatusRepository(db), new IncidentRepository(db),
    complianceRepo, dpaRepo, new SubprocessorRepository(db),
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('security137 settings + trust stored URLs', () => {
  it('rejects new private/plaintext/credential settings.slackWebhookUrl and business.website, stores nothing', async () => {
    for (const slackWebhookUrl of [
      'https://192.168.1.1/services/x',
      'https://169.254.169.254/latest/meta-data/',
      'http://hooks.slack.com/services/x',
      'https://user:pass@hooks.slack.com/services/x',
      'https://hooks.slack.com:8443/services/x',
      'https://router.local/services/x',
      'javascript:alert(1)',
    ]) {
      const res = await request(`/api/tenants/${tenantId}`, { method: 'PUT', body: { settings: { slackWebhookUrl } } });
      expect(res.status, slackWebhookUrl).toBe(400);
      expect(settingsOf().slackWebhookUrl ?? '').toBe('');
    }
    for (const website of [
      'http://192.168.1.1/admin',
      'https://169.254.169.254/',
      'https://router.local/',
      'javascript:alert(1)',
      'https://trusted.example@evil.example/',
    ]) {
      const res = await request(`/api/tenants/${tenantId}`, { method: 'PUT', body: { settings: { business: { website } } } });
      expect(res.status, website).toBe(400);
      expect(settingsOf().business?.website ?? '').toBe('');
    }
  });

  it('rejects private DPA fileUrl on write and drops legacy non-public fileUrls on trust reads', async () => {
    for (const fileUrl of [
      'http://192.168.1.1/dpa.pdf',
      'https://169.254.169.254/dpa.pdf',
      'http://127.0.0.1:2375/dpa.pdf',
      'https://nas.internal/dpa.pdf',
    ]) {
      const res = await request('/api/trust/dpa', { method: 'POST', body: { version: 'v1', fileUrl } });
      expect(res.status, fileUrl).toBe(400);
    }
    // Legacy rows planted before the guard (direct repo writes).
    dpaRepo.upsert(tenantId, 'legacy', 'http://192.168.1.1/dpa.pdf');
    complianceRepo.create(tenantId, 'soc2', 'Legacy SOC2', 'http://10.0.0.5/report.pdf', 'v1', '2026-01-01');
    const dpa = await request('/api/trust/dpa');
    expect(dpa.status).toBe(200);
    expect(dpa.body.fileUrl ?? null).toBeNull();
    const docs = await request('/api/trust/compliance');
    expect(docs.status).toBe(200);
    expect(docs.body[0].fileUrl ?? null).toBeNull();
  });

  it('public values stay byte-identical; legacy round-trip and clearing stay open', async () => {
    const slack = 'https://hooks.slack.com/services/T000/B000/SECRET';
    let res = await request(`/api/tenants/${tenantId}`, {
      method: 'PUT',
      body: { settings: { slackWebhookUrl: slack, business: { website: 'https://example.com' } } },
    });
    expect(res.status).toBe(200);
    expect(settingsOf().slackWebhookUrl).toBe(slack);
    expect(settingsOf().business.website).toBe('https://example.com');

    res = await request('/api/trust/dpa', { method: 'POST', body: { version: 'v2', fileUrl: 'https://example.com/dpa.pdf' } });
    expect(res.status).toBe(201);
    expect(res.body.fileUrl).toBe('https://example.com/dpa.pdf');
    expect((await request('/api/trust/dpa')).body.fileUrl).toBe('https://example.com/dpa.pdf');

    // A legacy stored settings value round-tripping through a wholesale
    // save (and clearing it) must not 400 unrelated settings saves.
    tenantRepo.update(tenantId, { settings: { slackWebhookUrl: 'http://192.168.1.1/legacy', business: { website: 'http://10.0.0.5/' } } } as any);
    res = await request(`/api/tenants/${tenantId}`, {
      method: 'PUT',
      body: { settings: { slackWebhookUrl: 'http://192.168.1.1/legacy', business: { website: 'http://10.0.0.5/' }, emailLeadAlerts: true } },
    });
    expect(res.status).toBe(200);
    res = await request(`/api/tenants/${tenantId}`, { method: 'PUT', body: { settings: { slackWebhookUrl: '' } } });
    expect(res.status).toBe(200);
  });
});
