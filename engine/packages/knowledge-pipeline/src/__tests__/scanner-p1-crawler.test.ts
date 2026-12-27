import { describe, it, expect } from 'vitest';
import { WebsiteCrawler, parseSitemapUrl } from '../parsers/parsers';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Regression tests for scanner hunt 2026-12-20 (crawler side):
// P1-2 link/queue caps + heap, P1-3 text/time budgets,
// P2-2 child sitemap cross-origin fetch.

const LONG = '<p>' + 'Quality products with honest pricing and fast delivery for every customer who orders. '.repeat(6) + '</p>';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1>${anchors}${body}</body></html>`;
}

function makeFetch(site: Map<string, string>, fetched: string[] = [], delayMs = 0) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    fetched.push(url);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const body = site.get(url);
    if (body === undefined) {
      return { ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '', clone() { return this; } } as any;
    }
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': url.includes('sitemap') ? 'application/xml' : 'text/html' }),
      text: async () => body,
      clone() { return this; },
    } as any;
  }) as any;
}

describe('P2-2 child sitemap origin check (crawler)', () => {
  it('never fetches a cross-origin child sitemap; www child is allowed', async () => {
    const fetched: string[] = [];
    const site = new Map<string, string>([
      ['https://93.184.216.34/sitemap.xml',
        `<?xml version="1.0"?><sitemapindex>
           <sitemap><loc>https://evil.example.net/steal.xml</loc></sitemap>
           <sitemap><loc>https://93.184.216.34/sitemap-pages.xml</loc></sitemap>
         </sitemapindex>`],
      ['https://93.184.216.34/sitemap-pages.xml',
        `<?xml version="1.0"?><urlset><url><loc>https://93.184.216.34/about</loc></url></urlset>`],
      ['https://evil.example.net/steal.xml',
        `<?xml version="1.0"?><urlset><url><loc>https://evil.example.net/x</loc></url></urlset>`],
    ]);
    const urls = await parseSitemapUrl(
      'https://93.184.216.34/sitemap.xml', 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site, fetched), {}, false,
    );
    expect(urls).toEqual(['https://93.184.216.34/about']);
    expect(fetched).not.toContain('https://evil.example.net/steal.xml');
    expect(fetched).toContain('https://93.184.216.34/sitemap-pages.xml');
  });
});

describe('P1-2/P1-3 crawler budgets', () => {
  it('link-farm homepage stays within page/queue caps', async () => {
    const fetched: string[] = [];
    const links = Array.from({ length: 5000 }, (_, i) => `/farm${i}`);
    const site = new Map<string, string>([
      ['https://farm.example/', htmlPage('Farm', LONG, links)],
    ]);
    for (let i = 0; i < 80; i++) {
      site.set(`https://farm.example/farm${i}`, htmlPage(`F${i}`, LONG + ` unique page ${i} content`));
    }
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://farm.example/', 't1', {
      maxDepth: 2, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site, fetched), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    expect(docs.length).toBeLessThanOrEqual(10);
    expect(fetched.filter((u) => /\/farm\d+$/.test(u)).length).toBeLessThanOrEqual(14);
  });

  it('total text budget truncates with an onWarning', async () => {
    const warnings: string[] = [];
    const big = '<p>' + 'word '.repeat(3000) + '</p>';
    const site = new Map<string, string>([
      ['https://big.example/', htmlPage('Big', big, ['/a', '/b'])],
      ['https://big.example/a', htmlPage('A', big + ' alpha')],
      ['https://big.example/b', htmlPage('B', big + ' beta')],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://big.example/', 't1', {
      maxDepth: 2, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site), allowPrivateHosts: true, dnsLookupImpl: fastDns,
      maxTotalTextChars: 4000,
      onWarning: (w) => warnings.push(w),
    });
    const total = docs.reduce((sum, d) => sum + d.content.length, 0);
    expect(total).toBeLessThanOrEqual(4000);
    expect(warnings.some((w) => w.includes('text budget'))).toBe(true);
  });

  it('wall-clock budget truncates with an onWarning', async () => {
    const warnings: string[] = [];
    const links = Array.from({ length: 30 }, (_, i) => `/p${i}`);
    const site = new Map<string, string>([
      ['https://slow.example/', htmlPage('Slow', LONG, links)],
    ]);
    for (let i = 0; i < 30; i++) {
      site.set(`https://slow.example/p${i}`, htmlPage(`P${i}`, LONG + ` unique ${i}`));
    }
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://slow.example/', 't1', {
      maxDepth: 2, maxPages: 30, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, concurrency: 1,
      fetchImpl: makeFetch(site, [], 30), allowPrivateHosts: true, dnsLookupImpl: fastDns,
      wallClockBudgetMs: 90,
      onWarning: (w) => warnings.push(w),
    });
    expect(docs.length).toBeLessThan(30);
    expect(warnings.some((w) => w.includes('time budget'))).toBe(true);
  });
});
