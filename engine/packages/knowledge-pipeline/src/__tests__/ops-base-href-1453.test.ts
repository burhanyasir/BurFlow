import { describe, it, expect } from 'vitest';
import { WebsiteCrawler } from '../parsers/parsers';

// Ops hunt 1453 (crawler mirror): extractLinks ignored <base href>,
// so a page at /guides with <base href="/help/"> linking "shipping"
// queued /shipping (404) instead of the browser-resolved
// /help/shipping, and the live child page never entered knowledge.
// A foreign base must be ignored, never pull links off-site.

const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];
const LONG_TEXT = '<p>' + 'Quality pet supplies for Australian dogs and cats, with fast shipping and friendly support. '.repeat(6) + '</p>';

function htmlPage(title: string, body: string, links: string[] = [], head = ''): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title>${head}</head><body>${anchors}${body}</body></html>`;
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
  return crawler.crawl('https://base1453.example/', 't1', {
    maxDepth: 3, maxPages: 20, useSitemap: false, respectRobotsTxt: false,
    includeProductFeed: false, fetchImpl: makeFetch(site, seen),
    allowPrivateHosts: true, dnsLookupImpl: fastDns,
  } as any);
}

describe('ops1453 crawler <base href>', () => {
  it('resolves relative links against a same-site <base href>', async () => {
    const seen: string[] = [];
    const site = new Map([
      ['https://base1453.example/', htmlPage('Home', LONG_TEXT, ['/guides'])],
      ['https://base1453.example/guides',
        htmlPage('Guides', LONG_TEXT + ' guides unique', ['shipping'], '<base href="/help/">')],
      ['https://base1453.example/help/shipping',
        htmlPage('Shipping', LONG_TEXT + ' BASEFACT delivery takes three business days')],
    ]);
    const docs = await crawl(site, seen);
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://base1453.example/help/shipping');
    expect(seen).not.toContain('https://base1453.example/shipping');
    expect(docs.map((d) => d.content).join('\n')).toContain('BASEFACT');
  });

  it('foreign <base href> is ignored, links stay on the page base (guard)', async () => {
    const seen: string[] = [];
    const site = new Map([
      ['https://base1453.example/', htmlPage('Home', LONG_TEXT, ['/guides'])],
      ['https://base1453.example/guides',
        htmlPage('Guides', LONG_TEXT + ' guides unique', ['shipping'],
          '<base href="https://other1453.example/help/">')],
      ['https://base1453.example/shipping',
        htmlPage('Shipping', LONG_TEXT + ' PAGEFACT delivery takes three business days')],
    ]);
    const docs = await crawl(site, seen);
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://base1453.example/shipping');
    expect(seen.some((u) => u.includes('other1453.example'))).toBe(false);
  });
});
