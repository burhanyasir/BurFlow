import { describe, it, expect, afterAll } from 'vitest';
import * as http from 'http';
import { resolvePublicUrl, fetchPublicUrl } from '../parsers/ssrf';
import { WebsiteCrawler, parseSitemapUrl } from '../parsers/parsers';

// Ops 1353: the knowledge-pipeline SSRF mirror never got the ops 1153
// `resolved` threading, so the sitemap fetcher and the crawler
// resolved DNS twice per hop (assert, then fetchPublicUrl's internal
// resolve). Mirror the saas-core semantics exactly: threading is
// fail-closed on origin mismatch / private / empty address sets.

let server: http.Server;
let port = 0;
let hits: string[] = [];

async function startServer() {
  if (server) return;
  server = http.createServer((req, res) => {
    hits.push(req.url || '');
    if (req.url === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0"?><urlset><url><loc>http://pinned.example:${port}/a</loc></url></urlset>`);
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

describe('ops 1353 knowledge-pipeline mirror resolved threading', () => {
  it('resolve + pinned fetch = one lookup', async () => {
    await startServer();
    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const resolved = await resolvePublicUrl(`http://pinned.example:${port}/`, {
      allowPrivateHosts: true, lookupImpl: impl,
    });
    const res = await fetchPublicUrl(resolved.url, { redirect: 'manual' }, {
      allowPrivateHosts: true, lookupImpl: impl, resolved,
    } as any);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('hello');
    // Base: mirror fetchPublicUrl ignored `resolved`, resolved again.
    expect(seen).toEqual(['pinned.example']);
  });

  it('resolved set for a different origin fails closed, never fetched', async () => {
    const { impl } = countingLookup([{ address: '93.184.216.34', family: 4 }]);
    const resolved = await resolvePublicUrl('https://shop.example/', { lookupImpl: impl });
    await expect(fetchPublicUrl('https://other.example/', { redirect: 'manual' }, {
      lookupImpl: async () => { throw new Error('must not resolve'); },
      resolved,
    } as any)).rejects.toThrow(/resolved/i);
  });

  it('forged resolved set with private addresses fails closed', async () => {
    const forged: any = {
      url: new URL('https://shop.example/'),
      addresses: [{ address: '169.254.169.254', family: 4 }],
    };
    await expect(fetchPublicUrl('https://shop.example/', { redirect: 'manual' }, {
      lookupImpl: async () => { throw new Error('must not resolve'); },
      resolved: forged,
    } as any)).rejects.toThrow(/private/i);
  });

  it('sitemap fetch resolves once per hop', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const urls = await parseSitemapUrl(
      `http://pinned.example:${port}/sitemap.xml`, 0,
      { remaining: 100, childSitemapsLeft: 2 },
      undefined, {}, true, undefined, impl,
    );
    expect(urls).toEqual([`http://pinned.example:${port}/a`]);
    expect(hits).toEqual(['/sitemap.xml']);
    // Base: sitemap assert + fetch resolve = 2 lookups for 1 hop.
    expect(seen).toEqual(['pinned.example']);
  });

  it('crawler fetch resolves once per hop', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const crawler = new WebsiteCrawler();
    (crawler as any).activeOptions = { allowPrivateHosts: true, dnsLookupImpl: impl };
    const result = await (crawler as any).fetchWithLimits(`http://pinned.example:${port}/page`);
    expect(result?.ok).toBe(true);
    expect(result?.body).toContain('hello');
    expect(hits).toEqual(['/page']);
    // Base: validateUrlPublic + fetch resolve = 2 lookups for 1 hop.
    expect(seen).toEqual(['pinned.example']);
  });

  it('crawler private DNS answer still blocks before any fetch', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '169.254.169.254', family: 4 }]);
    const crawler = new WebsiteCrawler();
    (crawler as any).activeOptions = { dnsLookupImpl: impl };
    const result = await (crawler as any).fetchWithLimits('https://sneaky.example/page');
    expect(result).toBeNull();
    expect(hits).toEqual([]);
    expect(seen).toEqual(['sneaky.example']);
  });
});
