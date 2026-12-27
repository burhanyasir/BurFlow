import { describe, it, expect, vi } from 'vitest';
import { isPrivateIpAddress, assertPublicUrl } from '../parsers/ssrf';
import { WebsiteCrawler, parseSitemapUrl } from '../parsers/parsers';

// Ops 1032: injected resolver — no real DNS for *.example hosts.
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

/**
 * Batch D (deep audit P0 #5): the crawler's regex guard missed private
 * IPv6/NAT64 forms, there was no port restriction, and the total fetch
 * timer was cleared after headers so a slow-drip body hung the worker.
 * Vectors mirror saas-core's ssrf-batch-d.test.ts (the two guards are
 * deliberate mirrors — keep them in sync).
 */

const BLOCKED = [
  '192.88.99.1', '198.18.0.1', '240.0.0.1', '100.100.0.1',
  '::', '::1', 'fe90::1', 'fec0::1', 'ff02::1', 'fd00::1',
  '2001:db8::1', '2001::1', '100::1',
  '64:ff9b::a9fe:a9fe', '64:ff9b:1::a9fe:a9fe',
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', '::ffff:0:7f00:1',
  '2002:7f00:1::1',
];
const PUBLIC = ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '2002:0808:0808::1'];

describe('crawler SSRF classification (batch D vectors)', () => {
  it('blocks private/reserved/embedded-private addresses', () => {
    for (const ip of BLOCKED) expect(isPrivateIpAddress(ip), ip).toBe(true);
  });
  it('allows genuinely public addresses', () => {
    for (const ip of PUBLIC) expect(isPrivateIpAddress(ip), ip).toBe(false);
  });
  it('blocks non-standard ports', async () => {
    await expect(assertPublicUrl('https://example.com:2379/', {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    })).rejects.toThrow(/port/);
  });
});

describe('crawler SSRF enforcement', () => {
  it('never fetches a sitemap on a NAT64/metadata literal or odd port', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/xml' }),
      text: async () => '<urlset></urlset>',
    } as any));
    const budget = () => ({ remaining: 100, childSitemapsLeft: 2 });
    for (const url of [
      'http://[64:ff9b::a9fe:a9fe]/sitemap.xml',
      'http://[::ffff:7f00:1]/sitemap.xml',
      'https://93.184.216.34:2379/sitemap.xml',
    ]) {
      const urls = await parseSitemapUrl(url, 0, budget(), fetchImpl as any, {}, false);
      expect(urls, url).toEqual([]);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('crawl refuses a private/NAT64 entry URL', async () => {
    const crawler = new WebsiteCrawler();
    await expect(crawler.crawl('http://[64:ff9b::a9fe:a9fe]/', 't1', {
      useSitemap: false, respectRobotsTxt: false,
    })).rejects.toThrow(/private|DNS/);
  });

  it('slow-drip body cannot hang the crawl past the per-page deadline', async () => {
    // Reader that yields one chunk then stalls until the abort signal
    // fires — the old code cleared the total timer after headers and
    // waited here forever.
    const fetchImpl = (async (_input: any, init?: any) => {
      let first = true;
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: {
          getReader: () => ({
            read: () => {
              if (first) {
                first = false;
                return Promise.resolve({
                  done: false,
                  value: new TextEncoder().encode('<html><title>Slow</title><body>partial'),
                });
              }
              return new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
              });
            },
            cancel: async () => {},
          }),
        },
        text: async () => '',
      } as any;
    }) as any;
    const crawler = new WebsiteCrawler();
    const started = Date.now();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 0, maxPages: 1, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns,
      perPageTimeoutMs: 300,
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(Array.isArray(docs)).toBe(true);
  });

  it('one huge chunk is capped before retention', async () => {
    const huge = new Uint8Array(6 * 1024 * 1024).fill(97);
    const fetchImpl = (async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: huge };
            },
            cancel: async () => {},
          };
        },
      },
      text: async () => '',
    } as any)) as any;
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 0, maxPages: 1, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    for (const doc of docs) {
      expect(doc.content.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    }
  });
});
