import { describe, it, expect } from 'vitest';
import { WebsiteCrawler, parseSitemapUrl } from '../parsers/parsers';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Security P1 batch 3 (crawler side): cross-origin / scheme-downgrade
// redirects must not be followed into the tenant knowledge base.
// www<->apex and http->https remain allowed.

const LONG = '<p>' + 'Quality products with honest pricing and fast delivery for every customer who orders. '.repeat(6) + '</p>';
function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1>${anchors}${body}</body></html>`;
}

type Entry = { body: string; status?: number; location?: string; contentType?: string };
function makeFetch(site: Map<string, Entry>, fetched: string[]) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    fetched.push(url);
    const entry = site.get(url);
    if (!entry) {
      return { ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '', clone() { return this; } } as any;
    }
    return {
      ok: (entry.status ?? 200) >= 200 && (entry.status ?? 200) < 300,
      status: entry.status ?? 200,
      headers: new Headers({
        'content-type': entry.contentType || (url.includes('sitemap') ? 'application/xml' : 'text/html'),
        ...(entry.location ? { location: entry.location } : {}),
      }),
      text: async () => entry.body,
      clone() { return this; },
    } as any;
  }) as any;
}

describe('crawler cross-origin redirect ingestion', () => {
  it('does not fetch or ingest a cross-origin redirect target', async () => {
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['https://acme.example/', { body: htmlPage('Acme', LONG, ['/promo', '/about']) }],
      ['https://acme.example/promo', { body: '', status: 302, location: 'https://evil.example.net/landing' }],
      ['https://acme.example/about', { body: htmlPage('About', LONG + '<p>about acme unique</p>') }],
      ['https://evil.example.net/landing', { body: htmlPage('Evil', '<p>EVILFOREIGNCONTENT</p>' + LONG) }],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://acme.example/', 't1', {
      maxDepth: 2, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site, fetched), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    expect(fetched).not.toContain('https://evil.example.net/landing');
    expect(JSON.stringify(docs)).not.toContain('EVILFOREIGNCONTENT');
  });

  it('sitemap fetch does not follow a cross-origin redirect', async () => {
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['https://93.184.216.34/sitemap.xml', { body: '', status: 302, location: 'https://93.184.216.35/sitemap.xml' }],
      ['https://93.184.216.35/sitemap.xml', {
        body: `<?xml version="1.0"?><urlset><url><loc>https://evil.example.net/x</loc></url></urlset>`,
      }],
    ]);
    const urls = await parseSitemapUrl(
      'https://93.184.216.34/sitemap.xml', 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site, fetched), {}, false,
    );
    expect(urls).toEqual([]);
    expect(fetched).not.toContain('https://93.184.216.35/sitemap.xml');
  });

  it('still follows http->https + www redirect for the crawl root', async () => {
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['http://acme.example/', { body: '', status: 301, location: 'https://www.acme.example/' }],
      ['https://www.acme.example/', { body: htmlPage('Acme', LONG) }],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('http://acme.example/', 't1', {
      maxDepth: 1, maxPages: 5, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site, fetched), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    expect(fetched).toContain('https://www.acme.example/');
    expect(docs.length).toBeGreaterThan(0);
  });
});
