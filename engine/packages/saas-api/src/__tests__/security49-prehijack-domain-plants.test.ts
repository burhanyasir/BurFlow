import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
  WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { createAgencyRoutes } from '../routes/agency';
import { createWidgetRoutes } from '../routes/widget';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import type Database from 'better-sqlite3';

/**
 * Security49 (supervisor round 2026-12-25 04:32, agency/widget twin of
 * security46/47/48): the claim purge revokes access/exfil persistence,
 * but two DOMAIN plants were still open to an unverified squatter
 * (full owner session from signup):
 *  1. Agency customDomain — POST /api/agency/workspaces and
 *     PUT /api/agency/branding claim a globally-unique domain with no
 *     verified-email gate and no ownership proof, so unverified
 *     accounts can squat domains (legit agency tenants then get 409
 *     "already in use") and a squatter's claimed domain survives the
 *     mailbox owner's claim (purge never touches custom_domain).
 *  2. Widget allowedDomains — PUT/PATCH /api/widget/config let an
 *     unverified actor ADD embed origins. The allowlist is the access
 *     control for token mint/chat; a planted squatter origin keeps
 *     embedding the claimed workspace's widget (impersonation + quota
 *     burn) after claim, and purge does not reset it. Notification
 *     targets on the same route already require a verified email.
 * Fix shape matches security47/48: only NEW plants are gated —
 * round-tripping stored values, removing domains, clearing
 * customDomain, and branding-only saves stay open so onboarding is
 * not blocked; verified actors are unaffected; an unreadable account
 * row fails closed. Website-seeded allowlist entries (tenant create /
 * onboarding) are core onboarding and deliberately untouched.
 */
const JWT_SECRET = 'security49-test-secret';
let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let widgetConfigRepo: WidgetConfigRepository;
let server: any;
let baseUrl: string;

async function request(path: string, opts: { method?: string; token?: string; body?: any } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* no json */ }
  return { status: res.status, body };
}

function makeUser(email: string, verified: boolean) {
  const user = userRepo.create({ email, password: 'password123', name: 'Owner' });
  if (verified) userRepo.update(user.id, { emailVerified: true });
  const tenant = tenantRepo.create({ name: `${email} Org`, ownerId: user.id });
  const token = generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner', tv: 0 } as any,
    JWT_SECRET,
  );
  return { user, tenant, token };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET, userRepo);
  // Mirrors the production mounts in index.ts (asserted below).
  app.use('/api/agency', auth, requireTenant(tenantRepo), createAgencyRoutes({
    tenantRepo, jwtSecret: JWT_SECRET, widgetConfigRepo, userRepo,
  } as any));
  app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo, { primaryDb: db } as any, userRepo));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('security49: unverified domain plants', () => {
  it('unverified actor cannot claim a customDomain via agency workspace create or branding; no-domain and verified still work', async () => {
    const squatter = makeUser('squatter49a@example.com', false);

    const planted = await request('/api/agency/workspaces', {
      method: 'POST', token: squatter.token,
      body: { name: 'Client', customDomain: 'victim-brand.example.com' },
    });
    expect(planted.status).toBe(403);
    expect(planted.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(tenantRepo.findByCustomDomain('victim-brand.example.com')).toBeNull();

    const branding = await request('/api/agency/branding', {
      method: 'PUT', token: squatter.token,
      body: { customDomain: 'victim-brand.example.com' },
    });
    expect(branding.status).toBe(403);
    expect(branding.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(tenantRepo.findById(squatter.tenant.id)?.customDomain || null).toBeNull();

    // Onboarding stays open: workspace without a domain, branding-only
    // save, and clearing customDomain are not plants.
    const plain = await request('/api/agency/workspaces', {
      method: 'POST', token: squatter.token, body: { name: 'Plain Client' },
    });
    expect(plain.status).toBe(201);
    const brandOnly = await request('/api/agency/branding', {
      method: 'PUT', token: squatter.token, body: { companyName: 'Acme' },
    });
    expect(brandOnly.status).toBe(200);
    const clear = await request('/api/agency/branding', {
      method: 'PUT', token: squatter.token, body: { customDomain: '' },
    });
    expect(clear.status).toBe(200);

    const verified = makeUser('verified49a@example.com', true);
    const ok = await request('/api/agency/branding', {
      method: 'PUT', token: verified.token,
      body: { customDomain: 'verified-brand.example.com' },
    });
    expect(ok.status).toBe(200);
    expect(tenantRepo.findByCustomDomain('verified-brand.example.com')?.id).toBe(verified.tenant.id);
    // Round-tripping the stored domain stays open even if the account
    // later reads unverified (defensive: same value is not a new plant).
    userRepo.update(verified.user.id, { emailVerified: false });
    const roundTrip = await request('/api/agency/branding', {
      method: 'PUT', token: verified.token,
      body: { customDomain: 'verified-brand.example.com', companyName: 'Acme 2' },
    });
    expect(roundTrip.status).toBe(200);
  });

  it('unverified actor cannot ADD widget allowedDomains; round-trip/remove open, verified can add', async () => {
    const squatter = makeUser('squatter49b@example.com', false);
    widgetConfigRepo.upsert(squatter.tenant.id, {
      companyName: 'Org', allowedDomains: ['shop.example.com'], allowlistRequired: true,
    });

    const planted = await request('/api/widget/config', {
      method: 'PATCH', token: squatter.token,
      body: { allowedDomains: ['shop.example.com', 'squatter.example.net'] },
    });
    expect(planted.status).toBe(403);
    expect(planted.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(widgetConfigRepo.get(squatter.tenant.id)?.allowedDomains).toEqual(['shop.example.com']);

    const wildcard = await request('/api/widget/config', {
      method: 'PUT', token: squatter.token,
      body: { allowedDomains: ['*.squatter.example.net'] },
    });
    expect(wildcard.status).toBe(403);
    expect(widgetConfigRepo.get(squatter.tenant.id)?.allowedDomains).toEqual(['shop.example.com']);

    // Round-trip and removal are not plants.
    const roundTrip = await request('/api/widget/config', {
      method: 'PATCH', token: squatter.token,
      body: { allowedDomains: ['shop.example.com'], greeting: 'Hi' },
    });
    expect(roundTrip.status).toBe(200);
    const removal = await request('/api/widget/config', {
      method: 'PATCH', token: squatter.token,
      body: { allowedDomains: [] },
    });
    expect(removal.status).toBe(200);

    const verified = makeUser('verified49b@example.com', true);
    widgetConfigRepo.upsert(verified.tenant.id, {
      companyName: 'Org', allowedDomains: ['shop.example.com'], allowlistRequired: true,
    });
    const ok = await request('/api/widget/config', {
      method: 'PATCH', token: verified.token,
      body: { allowedDomains: ['shop.example.com', 'extra.example.com'] },
    });
    expect(ok.status).toBe(200);
    expect(widgetConfigRepo.get(verified.tenant.id)?.allowedDomains)
      .toEqual(['shop.example.com', 'extra.example.com']);
  });

  it('production wiring passes userRepo to the agency routes', () => {
    const indexSrc = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    const agencyMount = indexSrc.slice(indexSrc.indexOf("createAgencyRoutes({"));
    expect(agencyMount.slice(0, 300)).toContain('userRepo');
  });
});
