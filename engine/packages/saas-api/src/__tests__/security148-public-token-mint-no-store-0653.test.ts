import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createWidgetRoutes } from '../routes/widget';
import { credentialedNoStore } from '../middleware/structured-error';

/**
 * security148 (hunt 0653): the public widget token mint is a GET whose
 * RESPONSE carries a fresh bearer credential, but the request itself
 * presents no credential — so security147's credentialedNoStore (keyed
 * on request credentials) never stamped it, and the mint response went
 * out with only an ETag and no Cache-Control. A 200 GET is storable by
 * browser and shared HTTP caches by default: the origin-bound widget
 * token persisted in cache storage and a shared cache could replay one
 * visitor's token (bound to their Origin) to another, while a cached
 * 404 for the slug could outlive the tenant becoming servable. The
 * mint path now stamps private, no-store regardless of request
 * credentials; ordinary public config stays cacheable as security147
 * deliberately left it.
 */
describe('security148 public-token mint response is private, no-store', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    delete process.env.WIDGET_SECRET;
  });

  async function start(): Promise<number> {
    process.env.WIDGET_SECRET = 'test-widget-secret-1234567890abcdef';
    const app = express();
    app.use(credentialedNoStore);
    app.use(express.json());
    const widgetConfigRepo = {
      get: () => ({ theme: 'light', position: 'bottom-right', companyName: 'Acme', greeting: 'Hi!', allowedDomains: [] }),
    };
    const tenantRepo = {
      findById: (id: string) => (id === 'tenant-internal-1' ? { id: 'tenant-internal-1', slug: 'acme' } : null),
      findBySlug: (slug: string) => (slug === 'acme' ? { id: 'tenant-internal-1', slug: 'acme' } : null),
    };
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo as any, undefined, tenantRepo as any));
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return (server.address() as any).port;
  }

  function req(port: number, path: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }> {
    return new Promise((resolve, reject) => {
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, json: raw ? JSON.parse(raw) : null }));
      });
      r.on('error', reject);
      r.end();
    });
  }

  it('minted token response carries private, no-store', async () => {
    const port = await start();
    const res = await req(port, '/api/widget/public-token?tenantId=acme');
    expect(res.status).toBe(200);
    expect(typeof res.json.token).toBe('string');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('mint errors carry it too (a cached 404 must not outlive the tenant)', async () => {
    const port = await start();
    const res = await req(port, '/api/widget/public-token?tenantId=nope');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('case/trailing-slash mint spellings are stamped (Express routing is case-insensitive)', async () => {
    const port = await start();
    const res = await req(port, '/API/WIDGET/PUBLIC-TOKEN/?tenantId=acme');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('public config without a credential stays cacheable (security147 scope kept)', async () => {
    const port = await start();
    const res = await req(port, '/api/widget/config/acme');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBeUndefined();
  });
});
