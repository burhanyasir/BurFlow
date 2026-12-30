import { describe, it, expect } from 'vitest';
import { parseSitemapUrl } from '../parsers/parsers';

// Ops hunt 1653 (knowledge-pipeline mirror): sitemap <loc> values
// wrapped in CDATA are valid XML and emitted by real sitemap
// generators, but parseSitemapUrl skipped every loc whose inner
// text contains '<', so a CDATA sitemap seeded nothing and a CDATA
// child-sitemap loc in an index was never fetched — sitemap-only
// pages silently absent from the crawl (silent-absence class
// ops0853-1553, mechanism: XML CDATA). Mirrors the saas-core
// website-scanner fix in ops1653-sitemap-cdata.

function makeFetch(site: Map<string, string>, fetched: string[] = []) {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    fetched.push(url);
    const body = site.get(url);
    if (body === undefined) {
      return { ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '', clone() { return this; } } as any;
    }
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/xml' }),
      text: async () => body,
      clone() { return this; },
    } as any;
  }) as any;
}

const HOST = 'https://93.184.216.34';

describe('ops1653 parseSitemapUrl CDATA locs', () => {
  it('reads CDATA-wrapped locs in a urlset', async () => {
    const site = new Map<string, string>([
      [`${HOST}/sitemap.xml`,
        `<?xml version="1.0"?><urlset>`
        + `<url><loc><![CDATA[${HOST}/about]]></loc></url>`
        + `<url><loc><![CDATA[ ${HOST}/shipping ]]></loc></url>`
        + `</urlset>`],
    ]);
    const urls = await parseSitemapUrl(
      `${HOST}/sitemap.xml`, 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site), {}, false,
    );
    expect(urls).toEqual([`${HOST}/about`, `${HOST}/shipping`]);
  });

  it('fetches a CDATA child-sitemap loc from an index and reads its CDATA locs', async () => {
    const fetched: string[] = [];
    const site = new Map<string, string>([
      [`${HOST}/sitemap.xml`,
        `<?xml version="1.0"?><sitemapindex>`
        + `<sitemap><loc><![CDATA[${HOST}/sitemap-pages.xml]]></loc></sitemap>`
        + `</sitemapindex>`],
      [`${HOST}/sitemap-pages.xml`,
        `<?xml version="1.0"?><urlset>`
        + `<url><loc><![CDATA[${HOST}/products/vest]]></loc></url>`
        + `</urlset>`],
    ]);
    const urls = await parseSitemapUrl(
      `${HOST}/sitemap.xml`, 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site, fetched), {}, false,
    );
    expect(fetched).toContain(`${HOST}/sitemap-pages.xml`);
    expect(urls).toEqual([`${HOST}/products/vest`]);
  });

  it('plain locs still read and markup-wrapped locs stay dropped (guard)', async () => {
    const site = new Map<string, string>([
      [`${HOST}/sitemap.xml`,
        `<?xml version="1.0"?><urlset>`
        + `<url><loc>${HOST}/about</loc></url>`
        + `<url><loc><b>${HOST}/phantom</b></loc></url>`
        + `<url><loc>${HOST}/search?a=1&amp;b=2</loc></url>`
        + `</urlset>`],
    ]);
    const urls = await parseSitemapUrl(
      `${HOST}/sitemap.xml`, 0,
      { remaining: 1000, childSitemapsLeft: 12 },
      makeFetch(site), {}, false,
    );
    expect(urls).toEqual([`${HOST}/about`, `${HOST}/search?a=1&b=2`]);
  });
});
