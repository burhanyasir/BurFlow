import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import {
  WebsiteScannerService, extractLinks, validateRootUrl, formatShopifyProducts,
} from '../services/website-scanner';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Hunt 1353 (2026-12-25): crawl URL length bound. Link count, queue
// count and body bytes were capped, but a single href / sitemap <loc>
// could be megabytes (body cap is 5MB) and then lived in seen/queue,
// the failures map, scanned_pages.url and kb_documents.source_url.
// House cap for every other URL surface is 2048 chars.

const HUGE = 'a'.repeat(100_000);

describe('extractLinks URL length cap', () => {
  it('drops over-long resolved URLs, keeps normal and exactly-2048 ones', () => {
    const base = 'https://shop.example/';
    const exact = '/' + 'b'.repeat(2048 - base.length);
    expect(new URL(exact, base).toString().length).toBe(2048);
    const html = [
      `<a href="/${HUGE}">huge</a>`,
      `<a href="/about?x=${HUGE}">huge query</a>`,
      `<a href="${exact}">exact</a>`,
      '<a href="/pricing">pricing</a>',
    ].join('');
    const links = extractLinks(html, base);
    expect(links).toContain('https://shop.example/pricing');
    expect(links).toContain(new URL(exact, base).toString());
    expect(links.every((l) => l.length <= 2048)).toBe(true);
    expect(links.length).toBe(2);
  });

  it('a huge fragment does not kill an otherwise normal page link', () => {
    const links = extractLinks(`<a href="/about#${HUGE}">about</a>`, 'https://shop.example/');
    expect(links).toEqual(['https://shop.example/about']);
  });
});

describe('validateRootUrl length cap', () => {
  it('rejects a root URL over 2048 chars, accepts exactly 2048', () => {
    const base = 'https://shop.example/';
    const exact = base + 'b'.repeat(2048 - base.length);
    expect(validateRootUrl(exact).toString().length).toBe(2048);
    expect(() => validateRootUrl(`${base}${HUGE}`)).toThrow(/2048/);
  });
});

describe('products.json record URL cap', () => {
  it('drops a record whose handle makes the URL over-long, keeps normal ones', () => {
    const records = formatShopifyProducts({
      products: [
        { title: 'Huge Handle', handle: HUGE, variants: [{ title: 'Default', price: '10.00', available: true }] },
        { title: 'Normal Vest', handle: 'normal-vest', variants: [{ title: 'Default', price: '59.95', available: true }] },
      ],
    }, 'https://shop.example', 'AUD');
    expect(records.map((r) => r.url)).toEqual(['https://shop.example/products/normal-vest']);
  });
});

describe('crawl never fetches or stores over-long URLs (sitemap + links + redirect)', () => {
  let db: Database.Database;
  let scanRepo: WebsiteScanRepository;
  let pageRepo: ScannedPageRepository;
  let kbRepo: KnowledgeBaseRepository;
  let docRepo: KbDocumentRepository;
  let chunkRepo: KbChunkRepository;
  let tenantId: string;

  beforeEach(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    scanRepo = new WebsiteScanRepository(db);
    pageRepo = new ScannedPageRepository(db);
    kbRepo = new KnowledgeBaseRepository(db);
    docRepo = new KbDocumentRepository(db);
    chunkRepo = new KbChunkRepository(db);
    const user = userRepo.create({ email: 'url1353@test.com', password: 'password123', name: 'Owner' });
    tenantId = tenantRepo.create({ name: 'URL Tenant', ownerId: user.id }).id;
  });

  it('huge sitemap loc, huge child sitemap, huge href and huge redirect are all skipped', async () => {
    const fetched: string[] = [];
    const long = 'We sell quality products with honest pricing and fast delivery. '.repeat(4);
    const site = new Map<string, string>([
      ['https://shop.example/',
        `<html><head><title>Home</title></head><body><h1>Home</h1><p>${long}</p>`
        + `<a href="/${HUGE}">huge</a><a href="/about">about</a><a href="/redir">redir</a></body></html>`],
      ['https://shop.example/about',
        `<html><head><title>About</title></head><body><h1>About</h1><p>${long} About us page.</p></body></html>`],
      ['https://shop.example/sitemap.xml',
        `<?xml version="1.0"?><urlset>`
        + `<url><loc>https://shop.example/${HUGE}</loc></url>`
        + `<url><loc>https://shop.example/about</loc></url></urlset>`],
    ]);
    const fetchImpl = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      fetched.push(url);
      if (url === 'https://shop.example/redir') {
        return {
          ok: false, status: 302,
          headers: new Headers({ location: `https://shop.example/${HUGE}` }),
          text: async () => '',
        } as any;
      }
      const body = site.get(url);
      if (body === undefined) {
        return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
      }
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': url.includes('sitemap') ? 'application/xml' : 'text/html' }),
        text: async () => body,
      } as any;
    }) as any;

    const scanner = new WebsiteScannerService(
      { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
      { fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns } as any,
    );
    const scan = scanRepo.create({
      tenantId, rootUrl: 'https://shop.example/', crawlMode: 'discover',
      schedule: 'manual', maxDepth: 2, pageLimit: 20,
    });
    const detailed = await scanner.crawlDetailed(scan);
    expect(fetched.every((u) => u.length <= 2048)).toBe(true);
    expect(detailed.pages.every((p) => p.url.length <= 2048)).toBe(true);
    expect(detailed.pages.map((p) => p.url)).toContain('https://shop.example/about');
  });
});
