import { describe, it, expect } from 'vitest';
import { WebsiteCrawler, parseSitemapUrl } from '../parsers/parsers';

// Ops 1032: same flake class as scanner-p1 (0953) — test harnesses
// crawling *.test/*.example hosts did a REAL DNS lookup on every
// fetch (allowPrivateHosts still resolves, to pin the connection),
// eating wall-clock budgets and depending on the host resolver.
// The scanner got dnsLookupImpl in 0953; the crawler had no such
// seam at all, so its harnesses could not inject one. These tests
// pin the seam: injected resolver is used for page + sitemap
// validation, and injection never weakens the SSRF answer check.

const LONG = '<p>' + 'Quality pet supplies for Australian dogs and cats, with fast shipping and friendly support. '.repeat(6) + '</p>';

function htmlPage(title: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${anchors}${LONG}</body></html>`;
}

function makeFetch(site: Map<string, string>) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    const body = site.get(url);
    return {
      ok: body !== undefined, status: body !== undefined ? 200 : 404,
      headers: new Headers({ 'content-type': url.endsWith('.xml') ? 'application/xml' : 'text/html' }),
      text: async () => body ?? '',
      clone() { return this; },
    } as any;
  }) as any;
}

const site = () => new Map<string, string>([
  ['https://shop.example/', htmlPage('Home', ['/about'])],
  ['https://shop.example/about', htmlPage('About')],
  ['https://shop.example/sitemap.xml',
    '<?xml version="1.0"?><urlset><url><loc>https://shop.example/about</loc></url></urlset>'],
]);

describe('ops 1032 crawler DNS seam', () => {
  it('strict crawl of a reserved-TLD host uses the injected resolver, not real DNS', async () => {
    const seen: string[] = [];
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1032', {
      maxDepth: 1, maxPages: 10, useSitemap: true, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site()),
      dnsLookupImpl: async (host: string) => {
        seen.push(host);
        return [{ address: '93.184.216.34', family: 4 }];
      },
    } as any);
    expect(docs.map((d) => d.metadata?.sourceUrl)).toContain('https://shop.example/');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((h) => h === 'shop.example')).toBe(true);
  });

  it('injected resolver returning a private answer is still blocked (no SSRF weakening)', async () => {
    const crawler = new WebsiteCrawler();
    await expect(crawler.crawl('https://shop.example/', 't1032', {
      maxDepth: 1, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site()),
      dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    } as any)).rejects.toThrow(/private|DNS/);
  });

  it('parseSitemapUrl honours the injected resolver in strict mode', async () => {
    const seen: string[] = [];
    const urls = await (parseSitemapUrl as any)(
      'https://shop.example/sitemap.xml', 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site()), {}, false, undefined,
      async (host: string) => {
        seen.push(host);
        return [{ address: '93.184.216.34', family: 4 }];
      },
    );
    expect(urls).toEqual(['https://shop.example/about']);
    expect(seen).toContain('shop.example');
  });
});
