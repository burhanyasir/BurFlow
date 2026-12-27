import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import * as http from 'http';
import {
  resolvePublicUrl, fetchPublicUrl, createPublicUrlResolver,
} from '@conversation-engine/saas-core';
import { createPublicRoutes } from '../routes/public';
import { createWidgetRoutes } from '../routes/widget';

// Ops 1153: route-level fetchers (public preview-scan, widget
// verify-install) had no resolver seam and re-resolved DNS at every
// layer: preview-scan resolved the homepage host 3x before the first
// byte (route assert + fetchPage assert + fetchPublicUrl internal
// resolve) and 2x per sub-page/products hop, all for the SAME origin.
// Every extra lookup is a fresh transient-failure surface (one flaky
// answer kills a scan of a healthy site) and up to 5s of bounded DNS
// wait outside the per-page fetch timer. Fix: one per-request
// origin-cached resolver, threaded into the pinned fetch so the
// validated address set is reused, plus a dnsLookupImpl seam on both
// route factories (mirrors scanner/crawler dnsLookupImpl, ops
// 0953/1032). Injection must never weaken the SSRF answer check.

const PUBLIC_IP = [{ address: '93.184.216.34', family: 4 }];
const PRIVATE_IP = [{ address: '169.254.169.254', family: 4 }];

function countingLookup(answer: Array<{ address: string; family: number }>) {
  const seen: string[] = [];
  const impl = async (host: string) => { seen.push(host); return answer; };
  return { seen, impl };
}

async function call(app: express.Express, path: string, body: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = JSON.stringify(body);
      const r = http.request({
        hostname: '127.0.0.1', port, path, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      }, (res) => {
        let buf = '';
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = buf ? JSON.parse(buf) : null; } catch { parsed = null; }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      r.end(data);
    });
  });
}

describe('ops 1153 per-request public URL resolver', () => {
  it('same origin, different paths: one DNS lookup total', async () => {
    const { seen, impl } = countingLookup(PUBLIC_IP);
    const resolver = createPublicUrlResolver({ lookupImpl: impl });
    const a = await resolver.resolve('https://shop.example/');
    const b = await resolver.resolve('https://shop.example/pricing');
    const c = await resolver.resolve('https://shop.example/products.json?limit=50');
    expect(seen).toEqual(['shop.example']);
    expect(b.addresses).toEqual(PUBLIC_IP);
    expect(c.url.pathname).toBe('/products.json');
    expect(a.url.href).toBe('https://shop.example/');
  });

  it('different origin (www redirect hop) resolves separately', async () => {
    const { seen, impl } = countingLookup(PUBLIC_IP);
    const resolver = createPublicUrlResolver({ lookupImpl: impl });
    await resolver.resolve('https://shop.example/');
    await resolver.resolve('https://www.shop.example/');
    expect(seen).toEqual(['shop.example', 'www.shop.example']);
  });

  it('concurrent same-origin resolves share one lookup', async () => {
    const { seen, impl } = countingLookup(PUBLIC_IP);
    const resolver = createPublicUrlResolver({ lookupImpl: impl });
    await Promise.all([
      resolver.resolve('https://shop.example/a'),
      resolver.resolve('https://shop.example/b'),
      resolver.resolve('https://shop.example/c'),
    ]);
    expect(seen).toEqual(['shop.example']);
  });

  it('a failed resolution is not cached: next attempt re-resolves', async () => {
    let calls = 0;
    const resolver = createPublicUrlResolver({
      lookupImpl: async () => {
        calls += 1;
        if (calls === 1) throw new Error('SERVFAIL');
        return PUBLIC_IP;
      },
    });
    await expect(resolver.resolve('https://shop.example/')).rejects.toThrow();
    const ok = await resolver.resolve('https://shop.example/');
    expect(ok.addresses).toEqual(PUBLIC_IP);
    expect(calls).toBe(2);
  });

  it('private DNS answer still blocked through the resolver', async () => {
    const { impl } = countingLookup(PRIVATE_IP);
    const resolver = createPublicUrlResolver({ lookupImpl: impl });
    await expect(resolver.resolve('https://shop.example/')).rejects.toThrow(/private/i);
  });
});

describe('ops 1153 fetchPublicUrl resolved threading', () => {
  let server: http.Server;
  let port = 0;
  afterAll(() => { server?.close(); });

  it('resolve + pinned fetch = one lookup, connection pinned to validated address', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><title>pinned</title></html>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as any).port;

    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const resolved = await resolvePublicUrl(`http://pinned.example:${port}/`, {
      allowPrivateHosts: true, lookupImpl: impl,
    });
    const res = await fetchPublicUrl(resolved.url, { redirect: 'manual' }, {
      allowPrivateHosts: true, lookupImpl: impl, resolved,
    } as any);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('pinned');
    // Base behaviour: fetchPublicUrl ignored the validated set and
    // resolved a second time (seen.length === 2).
    expect(seen).toEqual(['pinned.example']);
  });

  it('resolved set for a different origin fails closed, never fetched', async () => {
    const { impl } = countingLookup(PUBLIC_IP);
    const resolved = await resolvePublicUrl('https://shop.example/', { lookupImpl: impl });
    await expect(fetchPublicUrl('https://other.example/', { redirect: 'manual' }, {
      lookupImpl: impl, resolved,
    } as any)).rejects.toThrow(/resolved/i);
  });

  it('forged resolved set with private addresses fails closed', async () => {
    const forged: any = {
      url: new URL('https://shop.example/'),
      addresses: PRIVATE_IP,
    };
    await expect(fetchPublicUrl('https://shop.example/', { redirect: 'manual' }, {
      resolved: forged,
    } as any)).rejects.toThrow(/private/i);
  });
});

describe('ops 1153 route resolver seam', () => {
  it('preview-scan uses the injected resolver (private answer blocked, one lookup)', async () => {
    const { seen, impl } = countingLookup(PRIVATE_IP);
    const app = express();
    app.use(express.json());
    app.use('/api/public', createPublicRoutes({} as any, {} as any, { dnsLookupImpl: impl } as any));
    const res = await call(app, '/api/public/preview-scan', { url: 'https://shop.example' });
    expect(res.status).toBe(400);
    expect(seen).toEqual(['shop.example']);
  });

  it('verify-install uses the injected resolver (private answer blocked, one lookup)', async () => {
    const { seen, impl } = countingLookup(PRIVATE_IP);
    const tenantRepo: any = {
      findById: () => ({ id: 't1', slug: 'shop', ownerId: 'u1' }),
      findBySlug: () => null,
      findByOwner: () => [],
      roleForUser: () => 'owner',
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.user = { sub: 'u1', role: 'owner', tenantId: 't1' };
      req.tenantId = 't1';
      next();
    });
    app.use('/api/widget', createWidgetRoutes(
      { get: () => null } as any, undefined, tenantRepo, undefined, undefined,
      { dnsLookupImpl: impl } as any,
    ));
    const res = await call(app, '/api/widget/verify-install', { url: 'https://shop.example/' });
    expect(res.status).toBe(400);
    expect(res.body?.installed).toBe(false);
    expect(seen).toEqual(['shop.example']);
  });
});
