import { describe, it, expect } from 'vitest';
import { WebsiteCrawler } from '../parsers/parsers';

// Ops hunt 1553 (crawler mirror): extractLinks/extractNavLinks only
// recognised href="..." with no spaces around '=', so minified
// sites (unquoted href=/shipping, valid HTML) and hand-written
// href = "/shipping" links were never queued and the live child
// pages never entered knowledge.

const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];
const LONG_TEXT = '<p>' + 'Quality pet supplies for Australian dogs and cats, with fast shipping and friendly support. '.repeat(6) + '</p>';

function htmlPage(title: string, body: string, anchors = ''): string {
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${anchors}${body}</body></html>`;
}

function makeFetch(site: Map<string, string>, seen: string[]) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    seen.push(url);
    const body = site.get(url);
    if (!body) {
      return { ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => '', clone() { return this; } } as any;
    }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => body, clone() { return this; } } as any;
  }) as any;
}

async function crawl(site: Map<string, string>, seen: string[]) {
  const crawler = new WebsiteCrawler();
  return crawler.crawl('https://min1553.example/', 't1', {
    maxDepth: 3, maxPages: 20, useSitemap: false, respectRobotsTxt: false,
    includeProductFeed: false, fetchImpl: makeFetch(site, seen),
    allowPrivateHosts: true, dnsLookupImpl: fastDns,
  } as any);
}

describe('ops1553 crawler unquoted href', () => {
  it('queues children linked with unquoted and spaced href values', async () => {
    const seen: string[] = [];
    const site = new Map([
      ['https://min1553.example/', htmlPage('Home', LONG_TEXT,
        '<a href=/help/shipping class=nav>shipping</a><a href = "/returns">returns</a>')],
      ['https://min1553.example/help/shipping',
        htmlPage('Shipping', LONG_TEXT + ' MINFACT delivery takes three business days')],
      ['https://min1553.example/returns',
        htmlPage('Returns', LONG_TEXT + ' RETFACT thirty day returns')],
    ]);
    const docs = await crawl(site, seen);
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://min1553.example/help/shipping');
    expect(urls).toContain('https://min1553.example/returns');
    expect(docs.map((d) => d.content).join('\n')).toContain('MINFACT');
  });

  it('quoted hrefs still queue; data-href does not (guard)', async () => {
    const seen: string[] = [];
    const site = new Map([
      ['https://min1553.example/', htmlPage('Home', LONG_TEXT,
        '<a href="/about">about</a><a data-href="/phantom">p</a>')],
      ['https://min1553.example/about',
        htmlPage('About', LONG_TEXT + ' ABOUTFACT family owned')],
    ]);
    const docs = await crawl(site, seen);
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://min1553.example/about');
    expect(seen.some((u) => u.includes('/phantom'))).toBe(false);
  });
});
