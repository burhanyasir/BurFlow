/**
 * Security36: staff lead-webhook `metadata` was stored as raw client
 * JSON with no shape/size cap. POST /api/leads/webhook spread any
 * object/array straight into leads.metadata (JSON.stringify in the
 * repository, JSON.parse on every lead read): an array became
 * numeric-string keys, a scalar was silently dropped, and a
 * support_agent could park up to the 1MB authed body limit of
 * arbitrary nested JSON per lead row. That blob is then echoed by
 * serializeLead on the lead list (up to 100 rows), the bulk export
 * (up to 10,000 rows) and outbound lead.captured/lead.qualified
 * webhook payloads, and merged/spread by booking/CRM/revenue
 * consumers — so __proto__/constructor/prototype keys persisted for
 * every merge consumer too. Staff-gated and own-tenant, so lower
 * severity — but legitimate caller metadata is a handful of CRM
 * fields (server-owned keys are already stripped at this boundary),
 * so a plain-object + serialized-size + depth + dangerous-key guard
 * (same bounds as security35's businessProfile) cannot break a
 * normal integration. Invalid = 400 and no lead is written;
 * absent/null metadata and server-key-only metadata stay legal.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';

const JWT_SECRET = 'security36-test-secret-at-least-32-chars-long!!';

let db: any;
let app: express.Express;
let leadRepo: LeadRepository;
let ownerToken: string;
let tenantId: string;
let seq = 0;

async function request(method: string, path: string, body?: any, token?: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      r.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const postLead = (metadata: any) => {
  seq += 1;
  return request('POST', '/api/leads/webhook', {
    email: `lead${seq}@sec36.example`, name: 'Sec36 Lead',
    sessionId: `sec36-${seq}`, metadata,
  }, ownerToken);
};

const storedMetadata = (email: string) =>
  leadRepo.findByEmail(tenantId, email)?.metadata as any;

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);
  const owner = userRepo.create({ email: 'owner@sec36.example', password: 'password123', name: 'Sec36 Owner' });
  const tenant = tenantRepo.create({ name: 'Sec36 Co', ownerId: owner.id, notificationEmail: owner.email });
  tenantId = tenant.id;
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
    createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
});
afterAll(() => { db.close(); });

describe('security36 lead-webhook metadata shape/size guard', () => {
  it('control: normal CRM metadata is stored and returned', async () => {
    const metadata = { utmSource: 'partner', campaign: 'winter', seats: 12, tags: ['a', 'b'] };
    const res = await postLead(metadata);
    expect(res.status).toBe(200);
    expect(res.body.lead.metadata).toEqual(metadata);
  });

  it('oversized metadata is rejected and no lead is written', async () => {
    const res = await postLead({ blob: 'a'.repeat(100_000) });
    expect(res.status).toBe(400);
    expect(storedMetadata(`lead${seq}@sec36.example`)).toBeUndefined();
  });

  it('array metadata is rejected (contract is a record)', async () => {
    const res = await postLead(['not', 'an', 'object']);
    expect(res.status).toBe(400);
    expect(storedMetadata(`lead${seq}@sec36.example`)).toBeUndefined();
  });

  it('scalar metadata is rejected, not silently dropped', async () => {
    const res = await postLead('not-an-object');
    expect(res.status).toBe(400);
    expect(storedMetadata(`lead${seq}@sec36.example`)).toBeUndefined();
  });

  it('deeply nested metadata is rejected', async () => {
    let deep: any = { leaf: true };
    for (let i = 0; i < 12; i++) deep = { nest: deep };
    const res = await postLead(deep);
    expect(res.status).toBe(400);
    expect(storedMetadata(`lead${seq}@sec36.example`)).toBeUndefined();
  });

  it('dangerous keys are rejected at any depth', async () => {
    const res = await postLead(JSON.parse('{"crm2":{"__proto__":{"polluted":true}}}'));
    expect(res.status).toBe(400);
    expect(storedMetadata(`lead${seq}@sec36.example`)).toBeUndefined();
    expect(({} as any).polluted).toBeUndefined();
  });

  it('absent and null metadata stay legal', async () => {
    seq += 1;
    const absent = await request('POST', '/api/leads/webhook', {
      email: `lead${seq}@sec36.example`, name: 'No Meta', sessionId: `sec36-${seq}`,
    }, ownerToken);
    expect(absent.status).toBe(200);
    const nul = await postLead(null);
    expect(nul.status).toBe(200);
  });

  it('server-owned keys are still stripped, not a 400', async () => {
    const res = await postLead({
      bookingRequests: [{ id: 'bk_forged', status: 'confirmed' }],
      optOut: true, utmSource: 'partner',
    });
    expect(res.status).toBe(200);
    expect(res.body.lead.metadata).toEqual({ utmSource: 'partner' });
  });
});
