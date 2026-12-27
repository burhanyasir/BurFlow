import { describe, it, expect } from 'vitest';
import { WebsiteCrawler, parseSitemapUrl, formatShopifyProducts } from '../parsers/parsers';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Hunt 1353 (2026-12-25): crawl URL length bound, knowledge-pipeline
// crawler side (mirrors saas-core website-scanner). A single href or
// sitemap <loc> could be megabytes and then lived in visited/queue
// and in persisted document source URLs. House cap is 2048 chars.

const HUGE = 'a'.repeat(100_000);
const LONG = '<p>' + 'Quality products with honest pricing and fast delivery for every customer. '.repeat(6) + '</p>';

function htmlPage(title: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1>${anchors}${LONG}</body></html>`;
}

function makeFetch(site: Map<string, string>, fetched: string[] = []) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    fetched.push(url);
    if (url === 'https://shop.example/redir') {
      return {
        ok: false, status: 302,
        headers: new Headers({ location: `https://shop.example/${HUGE}` }),
        text: async () => '', clone() { return this; },
      } as any;
    }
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

describe('parseSitemapUrl length cap', () => {
  it('drops over-long locs and never fetches an over-long child sitemap', async () => {
    const fetched: string[] = [];
    const site = new Map<string, string>([
      ['https://93.184.216.34/sitemap.xml',
        `<?xml version="1.0"?><sitemapindex>`
        + `<sitemap><loc>https://93.184.216.34/${HUGE}.xml</loc></sitemap>`
        + `<sitemap><loc>https://93.184.216.34/sitemap-pages.xml</loc></sitemap>`
        + `</sitemapindex>`],
      ['https://93.184.216.34/sitemap-pages.xml',
        `<?xml version="1.0"?><urlset>`
        + `<url><loc>https://93.184.216.34/${HUGE}</loc></url>`
        + `<url><loc>https://93.184.216.34/about</loc></url></urlset>`],
    ]);
    const urls = await parseSitemapUrl(
      'https://93.184.216.34/sitemap.xml', 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site, fetched), {}, false,
    );
    expect(urls).toEqual(['https://93.184.216.34/about']);
    expect(fetched.every((u) => u.length <= 2048)).toBe(true);
  });
});

describe('products.json record URL cap (crawler copy)', () => {
  it('drops a record whose handle makes the URL over-long', () => {
    const records = formatShopifyProducts({
      products: [
        { title: 'Huge Handle', handle: HUGE, variants: [{ title: 'Default', price: '10.00', available: true }] },
        { title: 'Normal Vest', handle: 'normal-vest', variants: [{ title: 'Default', price: '59.95', available: true }] },
      ],
    }, 'https://shop.example', 'AUD');
    expect(records.map((r) => r.url)).toEqual(['https://shop.example/products/normal-vest']);
  });
});

describe('WebsiteCrawler never fetches over-long URLs', () => {
  it('huge href, huge nav href and huge redirect target are skipped; normal pages crawl', async () => {
    const fetched: string[] = [];
    const site = new Map<string, string>([
      ['https://shop.example/', htmlPage('Home', [`/${HUGE}`, '/about', '/redir'])],
      ['https://shop.example/about', htmlPage('About')],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1353', {
      maxDepth: 2, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site, fetched), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    expect(fetched.every((u) => u.length <= 2048)).toBe(true);
    expect(docs.map((d) => d.metadata?.sourceUrl)).toContain('https://shop.example/about');
  });
});
