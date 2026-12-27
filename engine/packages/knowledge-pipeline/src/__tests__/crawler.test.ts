import { describe, it, expect } from 'vitest';
import {
  WebsiteCrawler,
  parseSitemapUrl,
  extractJsonLdText,
  formatShopifyProducts,
  looksLikePriceTable,
} from '../parsers/parsers';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${anchors}${body}</body></html>`;
}

const LONG_TEXT = '<p>' + 'Quality pet supplies for Australian dogs and cats, with fast shipping and friendly support. '.repeat(6) + '</p>';

function makeFetch(site: Map<string, { body: string; type?: string }>, seen?: Array<{ url: string; headers: any }>) {
  return (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    seen?.push({ url, headers: init?.headers || {} });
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

describe('extractJsonLdText', () => {
  it('extracts labelled product price and availability', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Dog Cooling Vest',
      description: 'Evaporative cooling vest',
      offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD', availability: 'https://schema.org/InStock', url: 'https://shop.example/products/vest' },
    })}</script>`;
    const text = extractJsonLdText(html);
    expect(text).toContain('Product: Dog Cooling Vest');
    expect(text).toContain('Price: AUD 59.95');
    expect(text).toContain('Availability: InStock');
  });

  it('extracts FAQ pairs and ignores malformed blocks', () => {
    const html = `<script type="application/ld+json">{broken</script>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'FAQPage',
        mainEntity: [{ '@type': 'Question', name: 'Do you ship free?', acceptedAnswer: { '@type': 'Answer', text: 'Yes, over A$50.' } }],
      })}</script>`;
    expect(extractJsonLdText(html)).toContain('Q: Do you ship free?');
  });
});

describe('formatShopifyProducts', () => {
  it('labels title, price, variants, availability and URL', () => {
    const records = formatShopifyProducts({
      products: [{
        title: 'Dog Cooling Vest',
        handle: 'dog-cooling-vest',
        product_type: 'Vests',
        body_html: '<p>Keep dogs cool.</p>',
        variants: [
          { title: 'Small', price: '54.95', compare_at_price: '64.95', available: true },
          { title: 'Large', price: '64.95', available: false },
        ],
      }],
    }, 'https://shop.example', 'AUD');
    expect(records).toHaveLength(1);
    expect(records[0].url).toBe('https://shop.example/products/dog-cooling-vest');
    // headline range is purchasable variants only (Large is unavailable)
    expect(records[0].content).toContain('Price: AUD 54.95');
    expect(records[0].content).not.toContain('AUD 54.95 - AUD 64.95');
    expect(records[0].content).toContain('Variant: Small');
    expect(records[0].content).toContain('Availability: In stock');
  });

  it('returns [] for non-Shopify payloads', () => {
    expect(formatShopifyProducts({ hello: 'world' }, 'https://x.example')).toEqual([]);
  });
});

describe('looksLikePriceTable', () => {
  it('keeps short price-table pages', () => {
    expect(looksLikePriceTable('Vest S A$54.95\nVest M A$59.95\nVest L A$64.95')).toBe(true);
    expect(looksLikePriceTable('Menu\nHome\nAbout\nContact')).toBe(false);
  });
});

describe('WebsiteCrawler', () => {
  it('honours maxDepth instead of crawling to a hardcoded depth', async () => {
    const site = new Map<string, { body: string }>([
      ['https://shop.example/', { body: htmlPage('Home', LONG_TEXT, ['/a']) }],
      ['https://shop.example/a', { body: htmlPage('A', LONG_TEXT + ' page a unique content here', ['/b']) }],
      ['https://shop.example/b', { body: htmlPage('B', LONG_TEXT + ' page b unique content here', ['/c']) }],
      ['https://shop.example/c', { body: htmlPage('C', LONG_TEXT + ' page c unique content here') }],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 1, maxPages: 20, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://shop.example/');
    expect(urls).toContain('https://shop.example/a');
    expect(urls).not.toContain('https://shop.example/b');
    expect(urls).not.toContain('https://shop.example/c');
  });

  it('always queues the homepage and caps/prioritises sitemap URLs', async () => {
    const sitemapUrls = [
      ...Array.from({ length: 30 }, (_, i) => `https://shop.example/blogs/news/post-${i}`),
      'https://shop.example/products/dog-cooling-vest',
      'https://shop.example/collections/summer',
    ];
    const site = new Map<string, { body: string; type?: string }>([
      ['https://shop.example/', { body: htmlPage('Home', LONG_TEXT) }],
      ['https://shop.example/sitemap.xml', {
        body: `<?xml version="1.0"?><urlset>${sitemapUrls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`,
        type: 'application/xml',
      }],
    ]);
    for (const u of sitemapUrls) {
      site.set(u, { body: htmlPage(u, LONG_TEXT + ` unique ${u}`) });
    }
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 2, maxPages: 8, useSitemap: true, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    const urls = docs.map((d) => d.metadata.sourceUrl as string);
    expect(urls[0]).toBe('https://shop.example/');
    expect(urls).toContain('https://shop.example/products/dog-cooling-vest');
    expect(urls).toContain('https://shop.example/collections/summer');
    expect(docs.length).toBeLessThanOrEqual(8);
    // Blog posts must not eat the whole job.
    expect(urls.filter((u) => u.includes('/blogs/')).length).toBeLessThan(docs.length);
  });

  it('adds labelled product records from /products.json and sends locale/currency headers', async () => {
    const seen: Array<{ url: string; headers: any }> = [];
    const site = new Map<string, { body: string; type?: string }>([
      ['https://shop.example/', { body: htmlPage('Home', LONG_TEXT) }],
      ['https://shop.example/products.json?limit=250', {
        body: JSON.stringify({
          products: [{
            title: 'Dog Cooling Vest', handle: 'dog-cooling-vest',
            variants: [{ title: 'Medium', price: '59.95', available: true }],
          }],
        }),
        type: 'application/json',
      }],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 1, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      locale: 'en-AU', currency: 'AUD',
      fetchImpl: makeFetch(site, seen), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    const record = docs.find((d) => d.metadata.kind === 'product-record');
    expect(record).toBeTruthy();
    expect(record!.content).toContain('Product: Dog Cooling Vest');
    expect(record!.content).toContain('AUD 59.95');
    expect(record!.metadata.sourceUrl).toBe('https://shop.example/products/dog-cooling-vest');
    const homeFetch = seen.find((s) => s.url === 'https://shop.example/');
    expect(homeFetch!.headers['Accept-Language']).toContain('en-AU');
    expect(homeFetch!.headers.Cookie).toContain('cart_currency=AUD');
  });

  it('warns with the dropped count when the product feed exceeds the 100 cap', async () => {
    const products = Array.from({ length: 150 }, (_, i) => ({
      title: `Product ${i}`, handle: `product-${i}`,
      variants: [{ title: 'Default', price: '10.00', available: true }],
    }));
    const site = new Map<string, { body: string; type?: string }>([
      ['https://shop.example/', { body: htmlPage('Home', LONG_TEXT) }],
      ['https://shop.example/products.json?limit=250', {
        body: JSON.stringify({ products }), type: 'application/json',
      }],
    ]);
    const warnings: string[] = [];
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 1, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      fetchImpl: makeFetch(site), allowPrivateHosts: true, dnsLookupImpl: fastDns,
      onWarning: (w) => warnings.push(w),
    });
    expect(docs.filter((d) => d.metadata.kind === 'product-record')).toHaveLength(100);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('first 100 of 150');
    expect(warnings[0]).toContain('50 product(s) were not indexed');
  });

  it('keeps a short pricing-table page that the quality gate used to drop', async () => {
    const pricing = htmlPage('Pricing',
      '<table><tr><td>Cooling Vest S</td><td>A$54.95</td></tr>' +
      '<tr><td>Cooling Vest M</td><td>A$59.95</td></tr>' +
      '<tr><td>Cooling Vest L</td><td>A$64.95</td></tr></table>');
    const site = new Map<string, { body: string }>([
      ['https://shop.example/', { body: htmlPage('Home', LONG_TEXT, ['/pricing']) }],
      ['https://shop.example/pricing', { body: pricing }],
    ]);
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 1, maxPages: 10, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, fetchImpl: makeFetch(site), allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    const urls = docs.map((d) => d.metadata.sourceUrl);
    expect(urls).toContain('https://shop.example/pricing');
  });

  it('fetches pages in parallel with bounded concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const links = Array.from({ length: 8 }, (_, i) => `/p${i}`);
    const fetchImpl = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 30));
      inFlight--;
      const body = url.endsWith('/')
        ? htmlPage('Home', LONG_TEXT, links)
        : htmlPage(url, LONG_TEXT + ` unique ${url}`);
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => body,
        clone() { return this; },
      } as any;
    }) as any;
    const crawler = new WebsiteCrawler();
    const docs = await crawler.crawl('https://shop.example/', 't1', {
      maxDepth: 1, maxPages: 20, useSitemap: false, respectRobotsTxt: false,
      includeProductFeed: false, concurrency: 4,
      fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns,
    });
    expect(docs.length).toBe(9);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });
});


describe('parseSitemapUrl SSRF guard', () => {
  const budget = () => ({ remaining: 1000, childSitemapsLeft: 12 });

  it('never fetches a child sitemap pointing at a private/metadata host', async () => {
    const fetched: string[] = [];
    const fetchImpl = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      fetched.push(url);
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'application/xml' }),
        text: async () => `<?xml version="1.0"?><sitemapindex>
          <sitemap><loc>http://169.254.169.254/latest/meta-data/</loc></sitemap>
          <sitemap><loc>http://127.0.0.1:8080/admin</loc></sitemap>
        </sitemapindex>`,
      } as any;
    }) as any;
    const urls = await parseSitemapUrl('https://93.184.216.34/sitemap.xml', 0, budget(), fetchImpl, {}, false);
    expect(urls).toEqual([]);
    expect(fetched).toEqual(['https://93.184.216.34/sitemap.xml']);
  });

  it('does not follow a redirect into a private host', async () => {
    const fetched: string[] = [];
    const fetchImpl = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      fetched.push(url);
      expect(init?.redirect).toBe('manual');
      return {
        ok: false, status: 302,
        headers: new Headers({ location: 'http://10.0.0.5/internal' }),
        text: async () => '',
      } as any;
    }) as any;
    const urls = await parseSitemapUrl('https://93.184.216.34/sitemap.xml', 0, budget(), fetchImpl, {}, false);
    expect(urls).toEqual([]);
    expect(fetched).toEqual(['https://93.184.216.34/sitemap.xml']);
  });

  it('still collects URLs from a public sitemap', async () => {
    const fetchImpl = (async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/xml' }),
      text: async () => `<?xml version="1.0"?><urlset><url><loc>https://93.184.216.34/products/vest</loc></url></urlset>`,
    } as any)) as any;
    const urls = await parseSitemapUrl('https://93.184.216.34/sitemap.xml', 0, budget(), fetchImpl, {}, false);
    expect(urls).toEqual(['https://93.184.216.34/products/vest']);
  });
});
