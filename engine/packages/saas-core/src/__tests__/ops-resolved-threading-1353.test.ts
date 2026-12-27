import { describe, it, expect, afterAll } from 'vitest';
import * as http from 'http';
import { WebsiteScannerService } from '../services/website-scanner';

// Ops 1353: remaining assert+fetch callers resolved DNS twice per hop
// (assertPublicUrl, then fetchPublicUrl's internal resolve) — the
// route fetchers got `resolved` threading in ops 1153, the scanner
// (and safe-webhook / webhook worker / knowledge crawler mirror) did
// not. Every redundant lookup is a fresh transient-failure surface
// and up to the bounded DNS wait outside the per-hop fetch timer.
// Threading must stay fail-closed: a private answer still blocks
// before any fetch.

let server: http.Server;
let port = 0;
let hits: string[] = [];

async function startServer() {
  if (server) return;
  server = http.createServer((req, res) => {
    hits.push(req.url || '');
    if (req.url === '/old') {
      res.writeHead(302, { location: '/new' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Shop</title></head><body>hello</body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as any).port;
}
afterAll(() => { server?.close(); });

function countingLookup(answer: Array<{ address: string; family: number }>) {
  const seen: string[] = [];
  const impl = async (host: string) => { seen.push(host); return answer; };
  return { seen, impl };
}

describe('ops 1353 website-scanner resolved threading', () => {
  it('one DNS lookup per hop, redirect hop included', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const scanner = new WebsiteScannerService({} as any, {
      allowPrivateHosts: true, dnsLookupImpl: impl,
    } as any);
    const result = await (scanner as any).fetchHtmlDetailed(
      undefined, `http://pinned.example:${port}/old`, 5000,
    );
    expect(result.text).toContain('hello');
    expect(hits).toEqual(['/old', '/new']);
    // Base: assert + fetch resolve per hop = 4 lookups for 2 hops.
    expect(seen).toEqual(['pinned.example', 'pinned.example']);
  });

  it('private DNS answer still blocks before any fetch', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '169.254.169.254', family: 4 }]);
    const scanner = new WebsiteScannerService({} as any, {
      dnsLookupImpl: impl,
    } as any);
    const result = await (scanner as any).fetchHtmlDetailed(
      undefined, 'https://sneaky.example/', 5000,
    );
    expect(result.text).toBeNull();
    expect(hits).toEqual([]);
    expect(seen).toEqual(['sneaky.example']);
  });
});
