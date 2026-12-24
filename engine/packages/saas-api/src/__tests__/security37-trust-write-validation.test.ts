/**
 * Security37: trust write routes stored raw client values with no
 * validation at all. POST /api/trust/security JSON.stringify'd any
 * `findings` value (object/scalar/1MB nested blob) into
 * security_status.findings and GET echoes it forever; `status` and
 * incident `severity` accepted any string despite closed enums;
 * DPA `fileUrl` accepted javascript:/data: schemes that a future
 * linkifying trust page would inherit; incident/subprocessor text
 * was unbounded; uptime numbers were unchecked and non-string /
 * non-number values 500'd on the SQLite binder instead of 400ing.
 * Admin-gated, own tenant, and no frontend producer exists, so
 * generous type/enum/size bounds cannot break a real caller.
 * Invalid = 400 and nothing is written; normal payloads unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, UptimeRepository,
  SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
} from '@conversation-engine/saas-core';
import { createTrustRoutes } from '../routes/trust';

let db: any;
let app: express.Express;
let securityRepo: SecurityStatusRepository;
let incidentRepo: IncidentRepository;
let dpaRepo: DpaRepository;
let subRepo: SubprocessorRepository;
let TENANT = '';

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const owner = new UserRepository(db).create({
    email: 'owner@sec37.example', password: 'password123', name: 'Sec37 Owner',
  });
  TENANT = new TenantRepository(db).create({
    name: 'Sec37 Co', ownerId: owner.id, notificationEmail: owner.email,
  }).id;
  securityRepo = new SecurityStatusRepository(db);
  incidentRepo = new IncidentRepository(db);
  dpaRepo = new DpaRepository(db);
  subRepo = new SubprocessorRepository(db);
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = TENANT;
    req.user = { sub: 'user-sec37', role: 'owner', name: 'Sec37 Owner' };
    next();
  });
  a.use('/api/trust', createTrustRoutes(
    new UptimeRepository(db), securityRepo, incidentRepo,
    new ComplianceDocumentRepository(db), dpaRepo, subRepo,
  ));
  app = a;
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security37 trust write validation', () => {
  it('normal payloads still work on every write route', async () => {
    expect((await request('POST', '/api/trust/uptime', {
      date: '2026-12-24', uptimePercentage: 99.95, downtimeSeconds: 43,
    })).status).toBe(201);
    const sec = await request('POST', '/api/trust/security', {
      status: 'secure', findings: ['tls ok', 'headers ok'],
    });
    expect(sec.status).toBe(201);
    expect(JSON.parse(sec.body.findings)).toEqual(['tls ok', 'headers ok']);
    expect((await request('POST', '/api/trust/incidents', {
      title: 'Elevated latency', description: 'Investigating', severity: 'medium',
    })).status).toBe(201);
    expect((await request('POST', '/api/trust/dpa', {
      version: 'v2', fileUrl: 'https://example.com/dpa.pdf',
      signedAt: '2026-12-01', expiresAt: '2027-12-01',
    })).status).toBe(201);
    const sub = await request('POST', '/api/trust/subprocessors', {
      name: 'Example Cloud', purpose: 'Hosting', location: 'EU', dataProcessed: 'Chat logs',
    });
    expect(sub.status).toBe(201);
    expect((await request('PUT', `/api/trust/subprocessors/${sub.body.id}`, {
      purpose: 'Hosting and backups', status: 'active',
    })).status).toBe(200);
  });

  it('security findings must be a bounded string array, status a known enum', async () => {
    for (const body of [
      { status: 'secure', findings: { blob: 'x'.repeat(50000) } },
      { status: 'secure', findings: 'not-an-array' },
      { status: 'secure', findings: [{ nested: true }] },
      { status: 'secure', findings: Array.from({ length: 500 }, () => 'f') },
      { status: 'banana', findings: [] },
      { status: 42, findings: [] },
    ]) {
      expect((await request('POST', '/api/trust/security', body)).status).toBe(400);
    }
    // Stored row untouched by the rejected writes.
    expect(JSON.parse(securityRepo.findByTenant(TENANT)!.findings)).toEqual(['tls ok', 'headers ok']);
  });

  it('incident severity is an enum and text is bounded strings', async () => {
    const before = incidentRepo.listByTenant(TENANT).length;
    for (const body of [
      { title: 'x', description: 'y', severity: 'banana' },
      { title: 'x'.repeat(5000), description: 'y', severity: 'low' },
      { title: { evil: 1 }, description: 'y', severity: 'low' },
      { description: 'y', severity: 'low' },
    ]) {
      expect((await request('POST', '/api/trust/incidents', body)).status).toBe(400);
    }
    expect(incidentRepo.listByTenant(TENANT).length).toBe(before);
  });

  it('dpa fileUrl must be a bounded http(s) URL without credentials', async () => {
    for (const fileUrl of [
      'javascript:alert(1)', 'data:text/html,<script>1</script>',
      'https://user:pass@example.com/dpa.pdf',
      `https://example.com/${'a'.repeat(3000)}`, 42,
    ]) {
      expect((await request('POST', '/api/trust/dpa', { version: 'v3', fileUrl })).status).toBe(400);
    }
    expect(dpaRepo.findByTenant(TENANT)!.version).toBe('v2');
  });

  it('uptime numbers are finite and in range, date is a string', async () => {
    for (const body of [
      { date: '2026-12-24', uptimePercentage: 150, downtimeSeconds: 0 },
      { date: '2026-12-24', uptimePercentage: 'high', downtimeSeconds: 0 },
      { date: '2026-12-24', uptimePercentage: 99, downtimeSeconds: -5 },
      { date: { evil: 1 }, uptimePercentage: 99, downtimeSeconds: 0 },
      { uptimePercentage: 99, downtimeSeconds: 0 },
    ]) {
      expect((await request('POST', '/api/trust/uptime', body)).status).toBe(400);
    }
  });

  it('subprocessor fields are bounded strings and status is an enum', async () => {
    const before = subRepo.listByTenant(TENANT).length;
    for (const body of [
      { name: 'x'.repeat(5000), purpose: 'p', location: 'l', dataProcessed: 'd' },
      { name: 'n', purpose: { evil: 1 }, location: 'l', dataProcessed: 'd' },
      { purpose: 'p', location: 'l', dataProcessed: 'd' },
    ]) {
      expect((await request('POST', '/api/trust/subprocessors', body)).status).toBe(400);
    }
    expect(subRepo.listByTenant(TENANT).length).toBe(before);
    const id = subRepo.listByTenant(TENANT)[0].id;
    expect((await request('PUT', `/api/trust/subprocessors/${id}`, { status: 'banana' })).status).toBe(400);
    expect((await request('PUT', `/api/trust/subprocessors/${id}`, { name: 42 })).status).toBe(400);
    expect(subRepo.listByTenant(TENANT)[0].status).toBe('active');
  });
});
