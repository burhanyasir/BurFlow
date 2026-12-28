/**
 * security97 (hunt 0153): tenant deletion must clear the in-process
 * tenant caches, not only the DB rows + auth/tenant-row caches.
 *
 * Workspace/account/owner deletion invalidated invalidateWidgetAuthCache
 * + invalidateTenantCache and purged the knowledge-pipeline tables, but
 * never touched:
 *  - DbKnowledgeBaseProvider chunk/topic/dump/relevant caches (10-min
 *    TTL, and the async sync getters serve the cached dump with NO TTL
 *    expiry, re-warming it on every call), nor the widget route's
 *    chunksCache registered beside them;
 *  - the widget route's configCache/companyNameCache (60s fresh,
 *    15-min stale-on-error);
 *  - chat starter/widget-config/plan caches and 2h booking drafts,
 *    conversation state, dashboard TTL caches, quota counts.
 *
 * So a deleted tenant's full knowledge corpus and widget greeting kept
 * serving from memory: GET /api/widget/config/:deletedId returned the
 * cached config, and a same-id re-bootstrap (the fixed demo tenant ids
 * are re-created by ensureDemoTenant on the next visitor) inherited the
 * deleted tenant's knowledge/config. Tenant B must stay exact-untouched.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, WidgetConfigRepository,
  TopicResponseTemplateRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAccountRoutes } from '../routes/account';
import { createTenantRoutes } from '../routes/tenants';
import { createWidgetRoutes } from '../routes/widget';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { persistCrawledPages } from '../utils/knowledge-indexing';

const JWT_SECRET = 'security97-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let widgetConfigRepo: WidgetConfigRepository;
let provider: DbKnowledgeBaseProvider;
let server: any;
let base: string;

const tenants: Record<string, { owner: any; tenant: any; token: string }> = {};

async function request(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

async function seedTenant(key: string, marker: string) {
  const owner = userRepo.create({
    email: `${key}@security97.test`, password: 'password123', name: `${key} Owner`,
  });
  const tenant = tenantRepo.create({ name: `${key} Co`, ownerId: owner.id });
  widgetConfigRepo.upsert(tenant.id, {
    companyName: `${key} Co`,
    greeting: `Hello from ${marker}`,
    allowedDomains: [],
  } as any);
  await persistCrawledPages({
    db: db as any,
    tenantId: tenant.id,
    crawledBy: 'test',
    embedTexts: null,
    pages: [{
      content: `Product: ${marker} Widget\nPrice: A$42.00\nThe ${marker} widget is unique to this tenant.`,
      title: `${marker} Widget`,
      sourceUrl: `https://${key}.example/products/widget`,
    }],
  });
  const token = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  tenants[key] = { owner, tenant, token };
  return tenants[key];
}

/** Warm every cache the deletion must clear; returns the warm payloads. */
async function warm(key: string, marker: string) {
  const { tenant } = tenants[key];
  const knowledge = provider.getBusinessKnowledge(tenant.id);
  expect(knowledge).toContain(marker);
  const config = await request('GET', `/api/widget/config/${tenant.id}`);
  expect(config.status).toBe(200);
  expect(config.body.greeting).toBe(`Hello from ${marker}`);
  return { knowledge, config: config.body };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  provider = new DbKnowledgeBaseProvider(
    new TopicResponseTemplateRepository(db), db, undefined, db,
  );

  await seedTenant('alpha', 'AlphaMarker');
  await seedTenant('bravo', 'BravoMarker');
  await seedTenant('charlie', 'CharlieMarker');

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/account', auth, createAccountRoutes(userRepo, tenantRepo, { knowledgeDb: db }));
  app.use('/api/tenants', auth, tenantGuard,
    createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { knowledgeDb: db, widgetConfigRepo }));
  app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo,
    { primaryDb: db, knowledgeDb: db }, userRepo));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security97: tenant deletion clears in-process tenant caches', () => {
  it('workspace deletion drops cached knowledge + widget config; tenant B exact-untouched', async () => {
    const bravoWarm = await warm('bravo', 'BravoMarker');
    await warm('alpha', 'AlphaMarker');

    const { tenant, token } = tenants.alpha;
    const del = await request('DELETE', `/api/tenants/${tenant.id}`,
      { password: 'password123' }, token);
    expect(del.status).toBe(200);
    expect(tenantRepo.findById(tenant.id)).toBeNull();

    // Cached corpus must not keep answering for the deleted tenant.
    expect(provider.getBusinessKnowledge(tenant.id)).not.toContain('AlphaMarker');
    expect(provider.getBusinessKnowledge(tenant.id)).toBe('');
    // Cached public config must not keep serving the deleted tenant.
    const config = await request('GET', `/api/widget/config/${tenant.id}`);
    expect(config.status).toBe(404);
    expect(JSON.stringify(config.body)).not.toContain('AlphaMarker');

    // Tenant B exact-untouched: same knowledge, same public config.
    expect(provider.getBusinessKnowledge(tenants.bravo.tenant.id)).toBe(bravoWarm.knowledge);
    const bravoConfig = await request('GET', `/api/widget/config/${tenants.bravo.tenant.id}`);
    expect(bravoConfig.status).toBe(200);
    expect(bravoConfig.body).toEqual(bravoWarm.config);
  });

  it('account deletion drops cached knowledge + widget config; tenant B exact-untouched', async () => {
    const bravoWarm = await warm('bravo', 'BravoMarker');
    await warm('charlie', 'CharlieMarker');

    const { tenant, token } = tenants.charlie;
    const del = await request('DELETE', '/api/account', { password: 'password123' }, token);
    expect(del.status).toBe(200);
    expect(tenantRepo.findById(tenant.id)).toBeNull();

    expect(provider.getBusinessKnowledge(tenant.id)).toBe('');
    const config = await request('GET', `/api/widget/config/${tenant.id}`);
    expect(config.status).toBe(404);
    expect(JSON.stringify(config.body)).not.toContain('CharlieMarker');

    expect(provider.getBusinessKnowledge(tenants.bravo.tenant.id)).toBe(bravoWarm.knowledge);
    const bravoConfig = await request('GET', `/api/widget/config/${tenants.bravo.tenant.id}`);
    expect(bravoConfig.status).toBe(200);
    expect(bravoConfig.body).toEqual(bravoWarm.config);
  });
});
