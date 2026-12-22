import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import { createWidgetRoutes } from '../routes/widget';
import { verifyWidgetToken } from '../middleware/auth';

// Security19: internal tenant id must not leak on public widget surfaces.
// The embed carries the public slug; /public-token used to echo the
// resolved internal id in the JSON body AND mint a token whose payload
// was plain base64 JSON containing that id, and /verify echoed it back.
describe('security19 internal tenant id not leaked publicly', () => {
  const servers: http.Server[] = [];
  const SECRET = 'test-widget-secret-1234567890abcdef';
  const INTERNAL_ID = 'tenant-internal-9f8e7d6c';

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    delete process.env.WIDGET_SECRET;
  });

  async function start(): Promise<number> {
    process.env.WIDGET_SECRET = SECRET;
    const app = express();
    app.use(express.json());
    const widgetConfigRepo = {
      get: () => ({ theme: 'light', position: 'bottom-right', companyName: 'Acme', greeting: 'Hi!', allowedDomains: [] }),
    };
    const tenantRepo = {
      findById: (id: string) => (id === INTERNAL_ID ? { id: INTERNAL_ID, slug: 'acme' } : null),
      findBySlug: (slug: string) => (slug === 'acme' ? { id: INTERNAL_ID, slug: 'acme' } : null),
    };
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo as any, undefined, tenantRepo as any));
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return (server.address() as any).port;
  }

  function req(port: number, method: string, path: string, body?: unknown): Promise<{ status: number; raw: string; json: any }> {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : undefined;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode || 0, raw, json: raw ? JSON.parse(raw) : null }));
        },
      );
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
  }

  it('public-token by slug echoes slug, token payload is opaque, verify hides id', async () => {
    const port = await start();
    const minted = await req(port, 'GET', '/api/widget/public-token?tenantId=acme');
    expect(minted.status).toBe(200);
    expect(minted.json.tenantId).toBe('acme');
    expect(minted.raw).not.toContain(INTERNAL_ID);
    const token: string = minted.json.token;
    expect(token.startsWith('v2.')).toBe(true);
    for (const part of token.split('.')) {
      expect(Buffer.from(part, 'base64url').toString('utf8')).not.toContain(INTERNAL_ID);
    }
    // Server-side verification still resolves the internal id.
    expect(verifyWidgetToken(token)?.tenantId).toBe(INTERNAL_ID);

    const verified = await req(port, 'POST', '/api/widget/verify', { token });
    expect(verified.status).toBe(200);
    expect(verified.json.valid).toBe(true);
    expect(verified.raw).not.toContain(INTERNAL_ID);

    const config = await req(port, 'GET', `/api/widget/config?token=${encodeURIComponent(token)}`);
    expect(config.status).toBe(200);
    expect(config.raw).not.toContain(INTERNAL_ID);
  });

  it('tampered opaque token is rejected', async () => {
    const port = await start();
    const minted = await req(port, 'GET', '/api/widget/public-token?tenantId=acme');
    const parts = (minted.json.token as string).split('.');
    parts[2] = Buffer.from('tampered-ciphertext').toString('base64url');
    const res = await req(port, 'POST', '/api/widget/verify', { token: parts.join('.') });
    expect(res.status).toBe(401);
    expect(verifyWidgetToken(parts.join('.'))).toBeNull();
  });

  it('legacy plaintext token still verifies during transition (30min TTL)', async () => {
    const port = await start();
    const payload = { tenantId: INTERNAL_ID, type: 'widget', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', SECRET).update(encoded).digest('hex');
    const legacy = `${encoded}.${sig}`;
    expect(verifyWidgetToken(legacy)?.tenantId).toBe(INTERNAL_ID);
    const res = await req(port, 'POST', '/api/widget/verify', { token: legacy });
    expect(res.status).toBe(200);
    expect(res.raw).not.toContain(INTERNAL_ID);
  });
});
