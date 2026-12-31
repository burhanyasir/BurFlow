import { describe, it, expect } from 'vitest';
import express from 'express';
import { createTenantRoutes } from '../routes/tenants';

/**
 * dash0353: Settings saves round-trip the WHOLE stored settings object
 * (saveMergedSettings in SettingsPage: Workspace language, Branding,
 * Notifications all merge into freshly-fetched settings). The PUT
 * /tenants/:id branding guard judged every branding value present,
 * including legacy stored ones no current writer could have saved
 * (svg data URI logo, named colour, >100-char company name from an
 * older/other writer). One such legacy value therefore 400'd EVERY
 * settings save forever — changing the chat language to Arabic (RTL)
 * included — with only a generic "Failed to save" toast.
 *
 * Same rule the slack/website guards in this route already follow
 * (security47): only a NEW/changed value is judged; round-tripping or
 * clearing a legacy stored value stays open. Public reads already
 * drop unsafe branding (publicImageUrl/publicHexColor), so allowing
 * the round-trip exposes nothing new.
 */

async function withServer(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0);
  try {
    const addr = server.address() as any;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.close();
  }
}

const LEGACY_BRANDING = {
  logoUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  primaryColor: 'rebeccapurple',
  companyName: 'A'.repeat(150),
};

function buildApp(storedSettings: Record<string, unknown>) {
  const tenant: any = {
    id: 'tenant-1', ownerId: 'u1', name: 'T', slug: 't',
    settings: storedSettings,
  };
  const tenantRepo: any = {
    findById: () => tenant,
    roleForUser: () => 'owner',
    update: (_id: string, data: any) => {
      if (data.settings !== undefined) tenant.settings = data.settings;
      if (data.name !== undefined) tenant.name = data.name;
      return tenant;
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = { sub: 'u1', role: 'owner', tenantId: 'tenant-1' };
    req.tenantId = 'tenant-1';
    next();
  });
  app.use('/tenants', createTenantRoutes(tenantRepo, {} as any));
  return { app, tenant };
}

describe('dash0353 legacy branding does not block settings saves', () => {
  it('Workspace language save round-tripping legacy branding succeeds', async () => {
    const { app, tenant } = buildApp({ branding: { ...LEGACY_BRANDING } });
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/tenants/tenant-1`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'T',
          settings: { branding: { ...LEGACY_BRANDING }, language: 'ar' },
        }),
      });
      expect(res.status).toBe(200);
      expect(tenant.settings.language).toBe('ar');
    });
  });

  it('clearing a legacy logo / fixing a legacy colour succeeds', async () => {
    const { app } = buildApp({ branding: { ...LEGACY_BRANDING } });
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/tenants/tenant-1`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          settings: {
            branding: { logoUrl: '', primaryColor: '#123abc', companyName: 'Acme' },
          },
        }),
      });
      expect(res.status).toBe(200);
    });
  });

  it('a NEW unsafe branding value is still rejected (guard)', async () => {
    const { app, tenant } = buildApp({ branding: { ...LEGACY_BRANDING } });
    await withServer(app, async (base) => {
      const put = (branding: unknown) => fetch(`${base}/tenants/tenant-1`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings: { branding } }),
      });
      expect((await put({ ...LEGACY_BRANDING, logoUrl: 'javascript:alert(1)' })).status).toBe(400);
      expect((await put({ ...LEGACY_BRANDING, primaryColor: 'red;}body{display:none' })).status).toBe(400);
      expect((await put({ ...LEGACY_BRANDING, companyName: 'B'.repeat(150) })).status).toBe(400);
      expect(tenant.settings.branding.logoUrl).toBe(LEGACY_BRANDING.logoUrl);
    });
  });

  it('unsafe branding on a tenant with none stored is still rejected (guard)', async () => {
    const { app } = buildApp({});
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/tenants/tenant-1`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          settings: { branding: { logoUrl: 'javascript:alert(1)' } },
        }),
      });
      expect(res.status).toBe(400);
    });
  });
});
