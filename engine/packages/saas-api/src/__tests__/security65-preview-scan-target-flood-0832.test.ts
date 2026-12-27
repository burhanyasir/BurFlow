/**
 * Security65 (supervisor hunt 2026-12-26 08:32): POST
 * /api/public/preview-scan is unauthenticated and was bounded only
 * per IP (5/min, mount 30/min/IP). Each accepted scan fans out into
 * up to 8 server-side fetches (homepage + 6 sub-pages +
 * /products.json, 2MB cap each), so rotating source IPs turned
 * BurFlow into an unbounded fetch amplifier against one victim site
 * (and burned its own egress/CPU) with no per-target or global
 * bound. Twins already bounded: authenticated scan-start 5/min per
 * tenant, verify-install 10/min per tenant. Preview-scan must carry
 * a per-target-host bound plus a global bound, claimed after SSRF
 * validation so invalid/private URLs burn no budget, and one host's
 * flood must not consume another host's per-host budget.
 * Synthetic only: saas-core fetch/SSRF helpers are mocked, no
 * outbound request leaves this process.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'http';

const fetchCounter = vi.hoisted(() => ({ count: 0 }));

vi.mock('@conversation-engine/saas-core', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    // Synthetic target site: counts server-side fetches, never dials out.
    // (Ops 1153: SSRF validation now goes through the route's
    // dnsLookupImpl seam below instead of a mocked assertPublicUrl.)
    fetchPublicUrl: async () => {
      fetchCounter.count += 1;
      return new Response(
        '<html><head><title>Synthetic Shop</title></head><body><h1>Synthetic Shop</h1></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    },
  };
});

import {
  createPublicRoutes,
  PREVIEW_SCAN_HOST_MAX_PER_MIN,
  PREVIEW_SCAN_GLOBAL_MAX_PER_MIN,
} from '../routes/public';

let ipCounter = 0;

function startApp(): Promise<{ server: http.Server; port: number }> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api/public', createPublicRoutes({} as any, {} as any, {
    // Synthetic public hosts: resolver seam, no real DNS (ops 1153).
    dnsLookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
  }));
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      resolve({ server, port: (server.address() as any).port });
    });
  });
}

function scan(port: number, host: string): Promise<number> {
  ipCounter += 1;
  const data = JSON.stringify({ url: `https://${host}/` });
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/public/preview-scan', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
          // Rotating source IPs: the per-IP limiter must not be the bound.
          'X-Forwarded-For': `198.51.100.${(ipCounter % 250) + 1}`,
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
}

describe('security65: preview-scan per-target-host bound', () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    ({ server, port } = await startApp());
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('bounds rotating-IP flood against one target host; other host unaffected', async () => {
    fetchCounter.count = 0;
    let accepted = 0;
    let rejected = 0;
    for (let i = 0; i < 25; i++) {
      const status = await scan(port, 'victim.synthetic.example');
      if (status === 200) accepted += 1;
      else if (status === 429) rejected += 1;
      else throw new Error(`unexpected status ${status}`);
    }
    expect(accepted).toBe(20);
    expect(rejected).toBe(5);
    // Rejected scans must not fetch: 20 accepted x (homepage +
    // products.json probe; synthetic page has no sub-page links).
    expect(fetchCounter.count).toBe(40);

    // Another target host keeps its own per-host budget.
    expect(await scan(port, 'other.synthetic.example')).toBe(200);
  }, 60_000);

  it('exports finite host/global caps', () => {
    expect(PREVIEW_SCAN_HOST_MAX_PER_MIN).toBe(20);
    expect(PREVIEW_SCAN_GLOBAL_MAX_PER_MIN).toBe(60);
  });
});

describe('security65: preview-scan global bound', () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    ({ server, port } = await startApp());
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('bounds rotating-IP + rotating-host flood globally', async () => {
    let accepted = 0;
    let rejected = 0;
    for (let i = 0; i < 65; i++) {
      const status = await scan(port, `host-${i}.synthetic.example`);
      if (status === 200) accepted += 1;
      else if (status === 429) rejected += 1;
      else throw new Error(`unexpected status ${status}`);
    }
    expect(accepted).toBe(60);
    expect(rejected).toBe(5);
  }, 60_000);
});
