import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createWidgetRoutes } from '../routes/widget';

// Security23 (2026-12-22 20:32 PKT): security19 made the internal tenant
// id opaque on /public-token, the token payload, /verify and /config,
// but GET /api/widget/context still echoed `tenantId` straight from the
// verified token payload — i.e. the internal id. Anyone can mint a
// public token from the public slug in the embed snippet, so
// slug -> public-token -> /context resolved slug -> internal id,
// undoing security19. /context must echo only the public identifier
// (slug), never the internal id.
describe('security23 widget /context does not leak internal tenant id', () => {
  const servers: http.Server[] = [];
  const SECRET = 'test-widget-secret-1234567890abcdef';
  const INTERNAL_ID = 'tenant-internal-9f8e7d6c';

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    delete process.env.WIDGET_SECRET;
  });

  async function start(tenantRow: any = { id: INTERNAL_ID, slug: 'acme' }): Promise<number> {
    process.env.WIDGET_SECRET = SECRET;
    const app = express();
    app.use(express.json());
    const widgetConfigRepo = {
      get: () => ({ theme: 'light', position: 'bottom-right', companyName: 'Acme', greeting: 'Hi!', allowedDomains: [] }),
    };
    const tenantRepo = {
      findById: (id: string) => (tenantRow && id === tenantRow.id ? tenantRow : null),
      findBySlug: (slug: string) => (tenantRow && slug === tenantRow.slug ? tenantRow : null),
    };
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo as any, undefined, tenantRepo as any));
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return (server.address() as any).port;
  }

  function req(port: number, method: string, path: string): Promise<{ status: number; raw: string; json: any }> {
    return new Promise((resolve, reject) => {
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode || 0, raw, json: raw ? JSON.parse(raw) : null }));
        },
      );
      r.on('error', reject);
      r.end();
    });
  }

  it('slug -> public-token -> /context echoes slug, never internal id', async () => {
    const port = await start();
    const minted = await req(port, 'GET', '/api/widget/public-token?tenantId=acme');
    expect(minted.status).toBe(200);
    const token: string = minted.json.token;

    const ctx = await req(port, 'GET', `/api/widget/context?token=${encodeURIComponent(token)}`);
    expect(ctx.status).toBe(200);
    expect(ctx.json.tenantId).toBe('acme');
    expect(ctx.raw).not.toContain(INTERNAL_ID);
    // The rest of the public context still works.
    expect(ctx.json.companyName).toBe('Acme');
    expect(ctx.json.greeting).toBe('Hi!');
  });

  it('tenant without a slug does not fall back to the internal id', async () => {
    const port = await start({ id: INTERNAL_ID, slug: null });
    const minted = await req(port, 'GET', `/api/widget/public-token?tenantId=${INTERNAL_ID}`);
    expect(minted.status).toBe(200);
    const ctx = await req(port, 'GET', `/api/widget/context?token=${encodeURIComponent(minted.json.token)}`);
    expect(ctx.status).toBe(200);
    expect(ctx.json.tenantId).not.toBe(INTERNAL_ID);
    expect(ctx.raw).not.toContain(INTERNAL_ID);
  });
});
