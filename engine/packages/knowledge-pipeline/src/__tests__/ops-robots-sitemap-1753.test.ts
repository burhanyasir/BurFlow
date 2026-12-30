import { describe, it, expect } from 'vitest';
import { WebsiteCrawler } from '../parsers/parsers';

// Ops hunt 1753 (knowledge-pipeline mirror): sitemap discovery only
// tried three fixed paths and never read the robots.txt `Sitemap:`
// directive — the standard sitemaps.org discovery mechanism, and the
// ONLY place many sites declare their sitemap (custom paths like
// /sitemaps/main.xml, per-locale files, often several at once). The
// crawler already fetched robots.txt for its rules and discarded the
// Sitemap lines, so a declared-only sitemap seeded nothing and
// sitemap-only pages were silently absent from the crawl
// (silent-absence class ops0853-1653, mechanism: robots.txt Sitemap
// directive). Mirrors the saas-core website-scanner fix in
// ops1753-robots-sitemap.

const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

const LONG_TEXT = '<p>' + 'Quality pet supplies for Australian dogs and cats, with fast shipping and friendly support. '.repeat(6) + '</p>';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${anchors}${body}</body></html>`;
}

function makeFetch(site: Map<string, { body: string; type?: string }>, fetched: string[] = []) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    fetched.push(url);
    const entry = site.get(url);
    if (!entry) {
      return {
        ok: false, status: 404,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => '',
        clone() { return this; },
      } as any;
    }
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': entry.type || 'text/html' }),
      text: async () => entry.body,
      clone() { return this; },
    } as any;
  }) as any;
}

const ORIGIN = 'https://shop1753.example';
const INFO = ['/about', '/faq'];

function baseSite(robots: string): Map<string, { body: string; type?: string }> {
  const site = new Map<string, { body: string; type?: string }>([
    [`${ORIGIN}/`, { body: htmlPage('Home', LONG_TEXT, INFO) }],
    [`${ORIGIN}/robots.txt`, { body: robots, type: 'text/plain' }],
    // /help/shipping is reachable solely through a sitemap.
    [`${ORIGIN}/help/shipping`, { body: htmlPage('Shipping', LONG_TEXT + ' ROBOTSFACT delivery takes three business days.') }],
  ]);
  for (const p of INFO) site.set(`${ORIGIN}${p}`, { body: htmlPage(p.slice(1), LONG_TEXT + ` unique ${p}`) });
  return site;
}

function urlset(paths: string[]): string {
  return `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>${ORIGIN}${p}</loc></url>`).join('')}</urlset>`;
}

async function crawlUrls(site: Map<string, { body: string; type?: string }>, fetched: string[] = []): Promise<string[]> {
  const crawler = new WebsiteCrawler();
  const docs = await crawler.crawl(`${ORIGIN}/`, 't1753', {
    maxDepth: 2, maxPages: 20, useSitemap: true, respectRobotsTxt: true,
    includeProductFeed: false, fetchImpl: makeFetch(site, fetched),
    allowPrivateHosts: true, dnsLookupImpl: fastDns,
  } as any);
  return docs.map((d) => d.metadata.sourceUrl as string);
}

describe('ops1753 robots.txt Sitemap directive discovery (crawler)', () => {
  it('declared custom-path sitemap seeds the sitemap-only page', async () => {
    const site = baseSite(`User-agent: *\nDisallow: /admin\n\nSitemap: ${ORIGIN}/sitemaps/main.xml\n`);
    site.set(`${ORIGIN}/sitemaps/main.xml`, { body: urlset([...INFO, '/help/shipping']), type: 'application/xml' });
    const fetched: string[] = [];
    const urls = await crawlUrls(site, fetched);
    expect(fetched).toContain(`${ORIGIN}/sitemaps/main.xml`);
    expect(urls).toContain(`${ORIGIN}/help/shipping`);
  });

  it('every declared sitemap is read, not just the first', async () => {
    const site = baseSite(`Sitemap: ${ORIGIN}/sitemaps/info.xml\nSitemap: ${ORIGIN}/sitemaps/help.xml\nUser-agent: *\nAllow: /\n`);
    site.set(`${ORIGIN}/sitemaps/info.xml`, { body: urlset(INFO), type: 'application/xml' });
    site.set(`${ORIGIN}/sitemaps/help.xml`, { body: urlset(['/help/shipping']), type: 'application/xml' });
    const urls = await crawlUrls(site);
    expect(urls).toContain(`${ORIGIN}/help/shipping`);
  });

  it('foreign declared sitemap is never fetched (guard)', async () => {
    const site = baseSite('User-agent: *\nAllow: /\nSitemap: https://foreign1753.example/sitemap.xml\n');
    const fetched: string[] = [];
    const urls = await crawlUrls(site, fetched);
    expect(fetched.some((u) => u.includes('foreign1753.example'))).toBe(false);
    expect(urls).toContain(`${ORIGIN}/`);
  });

  it('fixed-path sitemap still seeds when robots declares none (guard)', async () => {
    const site = baseSite('User-agent: *\nAllow: /\n');
    site.set(`${ORIGIN}/sitemap.xml`, { body: urlset([...INFO, '/help/shipping']), type: 'application/xml' });
    const urls = await crawlUrls(site);
    expect(urls).toContain(`${ORIGIN}/help/shipping`);
  });
});
