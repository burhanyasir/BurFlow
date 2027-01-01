/**
 * allowedDomains class fix (2027-01-01 audit): a tenant must never
 * lock itself out of its own origin.
 *
 * Golden rule: for every creation shape x later domain-establishing
 * event (website change, onboarding, agency customDomain, scan),
 * the store origin is allowed afterwards and a foreign/other-tenant
 * origin is still refused. Covers audit gaps 1-9: domain-change
 * union, scan union, co.uk/com.au www twin, trailing-dot parity,
 * wildcard-port rejection, corrupt JSON 503, backfill app-host-only
 * repair, lockout-confirm 409, APP_URL rotation, IDN/punycode,
 * port-bearing origin, tenant isolation.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KbDocumentRepository, OnboardingProgressRepository,
  KnowledgeBaseRepository, WidgetConfigRepository, generateToken,
  normalizeDomainEntry, domainsForWebsite, unionAllowedDomains,
  evaluateWidgetOrigin, matchesAllowlist,
} from '@conversation-engine/saas-core';
import {
  requireAllowedOrigin, guardPublicWidgetRoutes, invalidateWidgetAuthCache,
  allowedDomainsForWebsite, initialAllowedDomains,
} from '../middleware/auth';
import { createWidgetRoutes, sanitizeWidgetConfig, widgetOriginGate, originAllowedForDomains } from '../routes/widget';
import { createTenantRoutes } from '../routes/tenants';
import { createOnboardingRoutes } from '../routes/onboarding';
import { createAgencyRoutes } from '../routes/agency';
import { createWebsiteScannerRoutes } from '../routes/website-scanner';
import { unionSeedAllowedDomains } from '../services/allowed-domains-seed';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const backfill = require('../../../../scripts/backfill-allowlist.js');

const JWT_SECRET = 'allowed-domains-class-test-secret';
const APP_HOST = 'bur-flow.vercel.app';

const savedAppUrl = process.env.APP_URL;
const savedLegacyMode = process.env.WIDGET_LEGACY_ALLOWLIST_MODE;
beforeEach(() => {
  process.env.APP_URL = `https://${APP_HOST}`;
  delete process.env.WIDGET_LEGACY_ALLOWLIST_MODE;
  invalidateWidgetAuthCache();
});
afterEach(() => {
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
  if (savedLegacyMode === undefined) delete process.env.WIDGET_LEGACY_ALLOWLIST_MODE;
  else process.env.WIDGET_LEGACY_ALLOWLIST_MODE = savedLegacyMode;
});

describe('canonical normalizer / seeder', () => {
  it('seeds apex+www incl. multi-part suffixes; deeper subdomains exact', () => {
    expect(domainsForWebsite('https://example.com')).toEqual(['example.com', 'www.example.com']);
    expect(domainsForWebsite('https://www.example.com')).toEqual(['www.example.com', 'example.com']);
    expect(domainsForWebsite('https://example.co.uk')).toEqual(['example.co.uk', 'www.example.co.uk']);
    expect(domainsForWebsite('https://www.example.com.au')).toEqual(['www.example.com.au', 'example.com.au']);
    expect(domainsForWebsite('https://shop.example.co.uk')).toEqual(['shop.example.co.uk']);
    expect(domainsForWebsite('https://store.myshopify.com')).toEqual(['store.myshopify.com']);
    expect(domainsForWebsite('wagbreeze.store')).toEqual(['wagbreeze.store', 'www.wagbreeze.store']);
    expect(domainsForWebsite('https://localhost:3000')).toEqual([]);
    expect(domainsForWebsite('https://203.0.113.9')).toEqual([]);
    expect(domainsForWebsite('not a url :::')).toEqual([]);
    expect(allowedDomainsForWebsite('https://example.co.uk').sort())
      .toEqual([APP_HOST, 'example.co.uk', 'www.example.co.uk'].sort());
    expect(initialAllowedDomains('https://example.co.uk')).toContain('www.example.co.uk');
  });

  it('normalizes paste shapes, punycodes IDN, rejects unmatchable entries', () => {
    expect(normalizeDomainEntry('https://Shop.Example.com:8443/path')).toBe('shop.example.com');
    expect(normalizeDomainEntry('shop.example.com.')).toBe('shop.example.com');
    expect(normalizeDomainEntry('*.example.com')).toBe('*.example.com');
    expect(normalizeDomainEntry('*.example.com:8443')).toBeNull();
    expect(normalizeDomainEntry('example.com?x=1')).toBeNull();
    expect(normalizeDomainEntry('user@example.com')).toBeNull();
    expect(normalizeDomainEntry('münchen.de')).toBe('xn--mnchen-3ya.de');
    expect(normalizeDomainEntry(123 as any)).toBeNull();
    expect(sanitizeWidgetConfig({ allowedDomains: ['*.example.com:8443'] }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ allowedDomains: ['münchen.de'] }))
      .toMatchObject({ ok: true, data: { allowedDomains: ['xn--mnchen-3ya.de'] } });
  });

  it('union never removes owner entries and guarantees the new origin a slot at cap', () => {
    expect(unionAllowedDomains(['old.myshopify.com', APP_HOST], ['wagbreeze.store', 'www.wagbreeze.store']))
      .toEqual(['old.myshopify.com', APP_HOST, 'wagbreeze.store', 'www.wagbreeze.store']);
    const full = Array.from({ length: 20 }, (_, i) => `d${i}.example.com`);
    const capped = unionAllowedDomains(full, ['new-store.example.com', 'www.new-store.example.com']);
    expect(capped).toHaveLength(20);
    expect(capped).toContain('new-store.example.com');
    expect(capped).toContain('www.new-store.example.com');
    expect(capped).toContain('d19.example.com');
  });

  it('backfill script mirror agrees with the canonical seeder (contract)', () => {
    for (const url of [
      'https://example.com', 'https://www.example.co.uk', 'https://example.com.au',
      'https://shop.example.com', 'https://store.myshopify.com', 'wagbreeze.store',
    ]) {
      expect(backfill.domainsForWebsite(url, APP_HOST).sort())
        .toEqual(domainsForWebsite(url, APP_HOST).sort());
    }
    for (const entry of ['https://Shop.Example.com/path', '*.example.com:8443', 'münchen.de', 'example.com?x=1']) {
      expect(backfill.normalizeDomainEntry(entry)).toBe(normalizeDomainEntry(entry));
    }
  });
});

describe('canonical gate parity (guard == route gate)', () => {
  const config = { allowedDomains: ['shop.example.com', 'example.co.uk', 'www.example.co.uk'], allowlistRequired: true };

  it('trailing-dot, port-bearing and IDN origins match; foreign refused', () => {
    for (const origin of [
      'https://shop.example.com', 'https://shop.example.com.',
      'https://shop.example.com:8443', 'http://shop.example.com',
      'https://www.example.co.uk',
    ]) {
      expect(widgetOriginGate(origin, config).ok, origin).toBe(true);
      expect(originAllowedForDomains(origin, config.allowedDomains), origin).toBe(true);
    }
    expect(widgetOriginGate('https://evil.example.net', config))
      .toMatchObject({ ok: false, code: 'DOMAIN_NOT_ALLOWED' });
    expect(widgetOriginGate('', config)).toMatchObject({ ok: false, code: 'DOMAIN_NOT_ALLOWED' });
    // Subdomain of an exact entry is NOT allowed (isolation).
    expect(widgetOriginGate('https://sub.shop.example.com', config).ok).toBe(false);
    expect(matchesAllowlist('xn--mnchen-3ya.de', ['xn--mnchen-3ya.de'])).toBe(true);
    expect(evaluateWidgetOrigin(
      { allowedDomains: ['xn--mnchen-3ya.de'], allowlistRequired: true },
      'https://münchen.de',
    ).ok).toBe(true);
  });

  it('legacy-deny honoured by BOTH gates; app host implicit (APP_URL rotation)', () => {
    process.env.WIDGET_LEGACY_ALLOWLIST_MODE = 'deny';
    expect(widgetOriginGate('https://shop.example.com', { allowedDomains: [] }))
      .toMatchObject({ ok: false, code: 'ALLOWLIST_NOT_CONFIGURED' });
    // Stored list predates an APP_URL change: preview still works
    // from the current app host, store origin still strict.
    process.env.APP_URL = 'https://new-app.example.com';
    expect(widgetOriginGate('https://new-app.example.com', config).ok).toBe(true);
    expect(widgetOriginGate('https://evil.example.net', config).ok).toBe(false);
  });

  it('corrupt stored config fails closed coded 503, never allow-all', () => {
    expect(widgetOriginGate('https://shop.example.com', {
      allowedDomains: [], allowlistRequired: false, allowedDomainsInvalid: true,
    })).toMatchObject({ ok: false, status: 503, code: 'WIDGET_CONFIG_INVALID' });
  });

  it('auth guard allows trailing-dot own origin, refuses other tenant domain (isolation)', () => {
    const tenantRepo: any = {
      findById: (id: string) => ({ id, slug: id, subscriptionStatus: 'active' }),
      findBySlug: (slug: string) => ({ id: slug, slug, subscriptionStatus: 'active' }),
    };
    const configs: Record<string, any> = {
      'tenant-a': { allowedDomains: ['a-store.example.com', 'www.a-store.example.com'], allowlistRequired: true },
      'tenant-b': { allowedDomains: ['b-store.example.com'], allowlistRequired: true },
    };
    const mw = requireAllowedOrigin({ get: (id: string) => configs[id] } as any, tenantRepo);
    const run = (tenantId: string, origin: string) => {
      const headers = { origin };
      const req: any = {
        method: 'GET', path: '/x', url: '/x', query: {}, body: {}, tenantId, headers,
        get: (n: string) => (headers as any)[n.toLowerCase()],
      };
      let status = 200; let body: any = null; let next = false;
      const res: any = {
        status(c: number) { status = c; return res; },
        json(p: any) { body = p; return res; },
        setHeader() {},
      };
      mw(req, res, () => { next = true; });
      return { status, body, next };
    };
    expect(run('tenant-a', 'https://a-store.example.com.').next).toBe(true);
    expect(run('tenant-a', 'https://www.a-store.example.com').next).toBe(true);
    // Other tenant's domain is foreign here.
    expect(run('tenant-a', 'https://b-store.example.com')).toMatchObject({ status: 403, next: false });
    expect(run('tenant-b', 'https://a-store.example.com').status).toBe(403);
    const guard = guardPublicWidgetRoutes(tenantRepo, { get: (id: string) => configs[id] } as any);
    const req: any = {
      method: 'GET', path: '/public-token', url: '/public-token',
      query: { tenantId: 'tenant-a' }, body: {}, headers: { origin: 'https://a-store.example.com.' },
      get: (n: string) => (n.toLowerCase() === 'origin' ? 'https://a-store.example.com.' : undefined),
    };
    let next = false;
    guard(req, { status: () => ({ json: () => {} }), setHeader() {} } as any, () => { next = true; });
    expect(next).toBe(true);
  });
});

// ─── Route-level union seeding on a real in-memory DB ─────────────
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let widgetRepo: WidgetConfigRepository;
let app: express.Express;
let owner: any;
let tenant: any;
let token: string;

async function request(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  widgetRepo = new WidgetConfigRepository(db);
  owner = userRepo.create({ email: 'owner@allowed.example', password: 'password123', name: 'Owner' });
  userRepo.update(owner.id, { emailVerified: true });
  tenant = tenantRepo.create({ name: 'Lockout Store', ownerId: owner.id, notificationEmail: owner.email });
  token = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    // Tenant/onboarding/agency/scanner mounts sit behind auth +
    // tenantGuard in production; mirror the resolved context, but
    // widget routes run their real JWT auth.
    if (!req.path.startsWith('/api/widget')) {
      req.user = { sub: owner.id, email: owner.email, tenantId: tenant.id, role: 'owner' };
      req.tenantId = tenant.id;
    }
    next();
  });
  app.use('/api/tenants', createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { widgetConfigRepo: widgetRepo }));
  app.use('/api/onboarding', createOnboardingRoutes(
    new OnboardingProgressRepository(db), new ConversationRepository(db),
    new MessageRepository(db), new UsageRepository(db), new KbDocumentRepository(db),
    userRepo, JWT_SECRET, new KnowledgeBaseRepository(db), widgetRepo, tenantRepo,
  ));
  app.use('/api/agency', createAgencyRoutes({
    tenantRepo, jwtSecret: JWT_SECRET, widgetConfigRepo: widgetRepo, userRepo,
  }));
  app.use('/api/knowledge', createWebsiteScannerRoutes({
    scanner: { startScan: (tenantId: string, url: string) => ({ id: 'scan-1', tenantId, rootUrl: url }) } as any,
    scanRepo: {} as any,
    pageRepo: {} as any,
    widgetConfigRepo: widgetRepo,
  }));
  app.use('/api/widget', createWidgetRoutes(
    widgetRepo, JWT_SECRET, tenantRepo, { primaryDb: db }, userRepo,
  ));
});
afterAll(() => { db.close(); });

describe('union seeding: domain-establishing events add the own origin', () => {
  it('WagBreeze shape: app-host-only list + tenant website change unions apex+www', async () => {
    widgetRepo.upsert(tenant.id, { allowedDomains: [APP_HOST], allowlistRequired: true });
    const res = await request('PUT', `/api/tenants/${tenant.id}`, { website: 'https://wagbreeze.store' });
    expect(res.status).toBe(200);
    expect(res.body.websiteDomainAllowed).toBe(true);
    expect(widgetRepo.get(tenant.id)?.allowedDomains)
      .toEqual(expect.arrayContaining(['wagbreeze.store', 'www.wagbreeze.store', APP_HOST]));
    expect(widgetOriginGate('https://wagbreeze.store', widgetRepo.get(tenant.id)!).ok).toBe(true);
    expect(widgetOriginGate('https://www.wagbreeze.store', widgetRepo.get(tenant.id)!).ok).toBe(true);
    expect(widgetOriginGate('https://evil.example.net', widgetRepo.get(tenant.id)!).ok).toBe(false);
  });

  it('domain change with an old entry present ADDS the new domain (was silent no-op)', async () => {
    widgetRepo.upsert(tenant.id, {
      allowedDomains: ['old-store.myshopify.com', APP_HOST], allowlistRequired: true,
    });
    const res = await request('PUT', `/api/tenants/${tenant.id}`, { website: 'https://new-store.co.uk' });
    expect(res.status).toBe(200);
    const domains = widgetRepo.get(tenant.id)?.allowedDomains || [];
    expect(domains).toEqual(expect.arrayContaining([
      'old-store.myshopify.com', 'new-store.co.uk', 'www.new-store.co.uk',
    ]));
  });

  it('onboarding website unions even when the list is already curated', async () => {
    widgetRepo.upsert(tenant.id, { allowedDomains: ['curated.example.com'], allowlistRequired: true });
    const res = await request('PUT', '/api/onboarding/progress', {
      completedSteps: ['workspace'], primaryWebsite: 'onboarded-store.com',
    }, auth());
    expect(res.status).toBe(200);
    expect(res.body.websiteDomainAllowed).toBe(true);
    expect(widgetRepo.get(tenant.id)?.allowedDomains)
      .toEqual(expect.arrayContaining(['curated.example.com', 'onboarded-store.com', 'www.onboarded-store.com']));
  });

  it('agency customDomain change unions apex+www', async () => {
    widgetRepo.upsert(tenant.id, { allowedDomains: [APP_HOST], allowlistRequired: true });
    const res = await request('PUT', '/api/agency/branding', { customDomain: 'agency-store.com' });
    expect(res.status).toBe(200);
    expect(res.body.websiteDomainAllowed).toBe(true);
    expect(widgetRepo.get(tenant.id)?.allowedDomains)
      .toEqual(expect.arrayContaining(['agency-store.com', 'www.agency-store.com']));
  });

  it('scan start unions the scanned origin (scan never touched the list before)', async () => {
    widgetRepo.upsert(tenant.id, { allowedDomains: [APP_HOST], allowlistRequired: true });
    const res = await request('POST', '/api/knowledge/scan', { url: 'https://scanned-store.com.au' });
    expect(res.status).toBe(202);
    expect(res.body.websiteDomainAllowed).toBe(true);
    expect(widgetRepo.get(tenant.id)?.allowedDomains)
      .toEqual(expect.arrayContaining(['scanned-store.com.au', 'www.scanned-store.com.au']));
    expect(widgetOriginGate('https://www.scanned-store.com.au', widgetRepo.get(tenant.id)!).ok).toBe(true);
  });

  it('unionSeed service: unusable website seeds nothing, reports honestly', () => {
    widgetRepo.upsert(tenant.id, { allowedDomains: ['keep.example.com'], allowlistRequired: true });
    const bad = unionSeedAllowedDomains(widgetRepo, tenant.id, 'https://localhost:3000');
    expect(bad.changed).toBe(false);
    expect(bad.websiteDomainAllowed).toBe(false);
    expect(widgetRepo.get(tenant.id)?.allowedDomains).toEqual(['keep.example.com']);
  });
});

describe('owner lockout guard + owner-config mismatch', () => {
  beforeEach(() => {
    tenantRepo.updateBranding(tenant.id, { customDomain: null });
    tenantRepo.update(tenant.id, {
      settings: { business: { website: 'https://wagbreeze.store' } },
    } as any);
    widgetRepo.upsert(tenant.id, {
      allowedDomains: ['wagbreeze.store', 'www.wagbreeze.store', APP_HOST],
      allowlistRequired: true, widgetPaused: false,
    });
  });

  it('owner-config surfaces websiteDomain + allowed flag', async () => {
    const res = await request('GET', '/api/widget/owner-config', undefined, auth());
    expect(res.status).toBe(200);
    expect(res.body.websiteDomain).toBe('wagbreeze.store');
    expect(res.body.websiteDomainAllowed).toBe(true);
    expect(res.body.allowedDomainsInvalid).toBe(false);
  });

  it('removing own origin 409s until confirmLockout, then saves', async () => {
    const blocked = await request('PATCH', '/api/widget/config',
      { allowedDomains: [APP_HOST] }, auth());
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('DOMAIN_LOCKOUT_CONFIRM_REQUIRED');
    expect(widgetRepo.get(tenant.id)?.allowedDomains).toContain('wagbreeze.store');

    const confirmed = await request('PATCH', '/api/widget/config',
      { allowedDomains: [APP_HOST], confirmLockout: true }, auth());
    expect(confirmed.status).toBe(200);
    expect(widgetRepo.get(tenant.id)?.allowedDomains).toEqual([APP_HOST]);

    // Mismatch is now visible to the dashboard banner.
    const cfg = await request('GET', '/api/widget/owner-config', undefined, auth());
    expect(cfg.body.websiteDomainAllowed).toBe(false);
    expect(cfg.body.websiteDomains).toEqual(['wagbreeze.store', 'www.wagbreeze.store']);
  });

  it('removing only the www twin also warns; unrelated saves pass', async () => {
    const blocked = await request('PATCH', '/api/widget/config',
      { allowedDomains: ['wagbreeze.store', APP_HOST] }, auth());
    expect(blocked.status).toBe(409);
    const ok = await request('PATCH', '/api/widget/config', { greeting: 'Hi there' }, auth());
    expect(ok.status).toBe(200);
    const add = await request('PATCH', '/api/widget/config',
      { allowedDomains: ['wagbreeze.store', 'www.wagbreeze.store', 'extra.example.com', APP_HOST] }, auth());
    expect(add.status).toBe(200);
  });
});

describe('storage hardening', () => {
  it('corrupt / wrong-shape stored JSON reads as invalid flag, owner re-save repairs', () => {
    const raw = db.prepare('UPDATE widget_configs SET allowed_domains = ? WHERE tenant_id = ?');
    for (const corrupt of ['{not json', '"x"', '[123]', '["*.example.com:8443"]']) {
      raw.run(corrupt, tenant.id);
      const config = widgetRepo.get(tenant.id);
      expect(config?.allowedDomainsInvalid, corrupt).toBe(true);
      expect(widgetOriginGate('https://wagbreeze.store', config!).ok).toBe(false);
    }
    widgetRepo.upsert(tenant.id, { allowedDomains: ['https://Shop.Example.com/path'] });
    const repaired = widgetRepo.get(tenant.id);
    expect(repaired?.allowedDomainsInvalid).toBeUndefined();
    expect(repaired?.allowedDomains).toEqual(['shop.example.com']);
  });

  it('repository write normalizes whatever the caller passes', () => {
    widgetRepo.upsert(tenant.id, {
      allowedDomains: ['HTTPS://A.Example.com:8443/x', 'a.example.com', '*.b.example.com:8443'] as any,
    });
    expect(widgetRepo.get(tenant.id)?.allowedDomains).toEqual(['a.example.com']);
  });
});

describe('backfill / repair planner', () => {
  it('app-host-only list is repair-union, not skip-configured (WagBreeze shape)', () => {
    const plan = backfill.planBackfill([
      { id: '1', slug: 'wag', name: 'Wag', settings: { business: { website: 'https://wagbreeze.store' } }, allowedDomains: [APP_HOST], hasConfigRow: true },
      { id: '2', slug: 'old', name: 'Old', settings: { business: { website: 'https://www.new-store.co.uk' } }, allowedDomains: ['old.myshopify.com', APP_HOST], hasConfigRow: true },
      { id: '3', slug: 'done', name: 'Done', settings: { business: { website: 'https://example.com' } }, allowedDomains: ['example.com', 'www.example.com'], hasConfigRow: true },
      { id: '4', slug: 'bare', name: 'Bare', settings: {}, allowedDomains: [APP_HOST], hasConfigRow: true },
    ], { appHost: APP_HOST });
    expect(plan[0]).toMatchObject({ action: 'repair-union', source: 'tenant-website' });
    expect(plan[0].seed).toEqual(expect.arrayContaining(['wagbreeze.store', 'www.wagbreeze.store', APP_HOST]));
    expect(plan[0].additions).toEqual(['wagbreeze.store', 'www.wagbreeze.store']);
    expect(plan[1].action).toBe('repair-union');
    expect(plan[1].seed).toEqual(expect.arrayContaining(['old.myshopify.com', 'www.new-store.co.uk', 'new-store.co.uk']));
    expect(plan[2].action).toBe('skip-configured');
    expect(plan[3].action).toBe('skip-configured');
  });

  it('operator override repairs a configured tenant too', () => {
    const plan = backfill.planBackfill([
      { id: '1', slug: 'wag', name: 'Wag', settings: {}, allowedDomains: [APP_HOST], hasConfigRow: true },
    ], { appHost: APP_HOST, overrides: { wag: ['wagbreeze.store', 'www.wagbreeze.store'] } });
    expect(plan[0].action).toBe('repair-union');
    expect(plan[0].seed).toEqual(expect.arrayContaining(['wagbreeze.store', 'www.wagbreeze.store', APP_HOST]));
  });

  it('applyPlan unions against the fresh row (concurrent owner edit preserved)', async () => {
    const queries: any[] = [];
    const client = {
      query: async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('FOR UPDATE')) {
          return { rows: [{ allowed_domains: JSON.stringify(['owner-added.example.com', APP_HOST]) }] };
        }
        return { rows: [] };
      },
    };
    await backfill.applyPlan(client, [{
      action: 'repair-union', tenantId: 't1',
      seed: [APP_HOST, 'wagbreeze.store', 'www.wagbreeze.store'],
    }]);
    const update = queries.find((q) => q.sql.includes('UPDATE widget_configs'));
    expect(JSON.parse(update.params[0])).toEqual(
      ['owner-added.example.com', APP_HOST, 'wagbreeze.store', 'www.wagbreeze.store'],
    );
  });
});
