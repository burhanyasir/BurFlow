import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import { WebsiteScannerService, extractLinks } from '../services/website-scanner';
import { WebsiteScan } from '../types';

// Ops hunt 1553: link extraction only recognised quoted href values
// (the unquoted-href residual named in hunt-1453-ops). Unquoted
// attribute values are valid HTML and HTML minifiers emit them by
// default (<a href=/shipping>), so a minified site's links were
// never queued: a first scan read the homepage alone, and a site
// that switched minification on between scans left every previously
// crawled page unqueued, diffed 'deleted' and swept with no warning
// (silent-absence class ops0853-1453, new mechanism: attribute
// quoting). data-href is not a navigation link and must not queue.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let counter = 0;
let fetched: string[] = [];

const FILLER = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);
const INFO = ['/about', '/faq', '/shipping-info', '/returns', '/contact', '/sizing'];

// 'quoted': home links every page with quoted hrefs.
// 'minified': same links, minifier-style unquoted href values.
type Mode = 'quoted' | 'minified';

function htmlPage(title: string, body: string, links: string[] = [], mode: Mode = 'quoted'): string {
  const anchors = links.map((l) => (mode === 'minified'
    ? `<a href=${l} class=nav>link</a>`
    : `<a href="${l}">link</a>`)).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function makeScanner(mode: Mode) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    fetched.push(url);
    const path = new URL(url).pathname;
    if (path === '/products.json') return resp(404, '');
    if (path.endsWith('sitemap.xml')) return resp(404, '');
    if (path === '/') return resp(200, htmlPage('Home', FILLER, [...INFO, '/help/shipping'], mode));
    if (path === '/help/shipping') {
      return resp(200, htmlPage('Shipping', `${FILLER} MINFACT delivery takes three business days.`));
    }
    if (INFO.includes(path)) return resp(200, htmlPage(path.slice(1), FILLER));
    return resp(404, '');
  }) as any;
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl, allowPrivateHosts: true, concurrency: 8,
      dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }] } as any,
  );
}

async function waitForScan(id: string): Promise<WebsiteScan> {
  for (let i = 0; i < 1000; i++) {
    const scan = scanRepo.findById(id)!;
    if (scan.status === 'completed' || scan.status === 'failed' || scan.status === 'cancelled') return scan;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('scan did not finish');
}

function chunkText(tenant: string): string {
  const rows = db.prepare('SELECT content FROM kb_chunks WHERE tenant_id = ?').all(tenant) as any[];
  return rows.map((r) => r.content).join('\n');
}

function newTenant(): string {
  counter += 1;
  const user = userRepo.create({ email: `ops1553-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1553 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, apex: string, mode: Mode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(mode).startScan(tenant, `${apex}/`, { maxDepth: 3, pageLimit: 50 }).id);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  scanRepo = new WebsiteScanRepository(db);
  pageRepo = new ScannedPageRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);
  fetched = [];
});

describe('ops1553 unquoted href link extraction', () => {
  it('site switching to minified (unquoted) hrefs does not purge linked pages', async () => {
    const tenant = newTenant();
    const apex = 'https://min1553.test';
    const first = await scan(tenant, apex, 'quoted');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('MINFACT');

    const second = await scan(tenant, apex, 'minified');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('MINFACT');
  });

  it('first scan of a minified site fetches the unquoted-linked child', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://minfirst1553.test', 'minified');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('MINFACT');
    expect(fetched.some((u) => new URL(u).pathname === '/help/shipping')).toBe(true);
  });

  it('extractLinks reads unquoted values and stops at whitespace or >', () => {
    const html = '<a href=/about>about</a><a href=/faq class=nav>faq</a>'
      + '<a href=shipping>rel</a><a href=/search?a=1&amp;b=2>s</a>';
    expect(extractLinks(html, 'https://unit1553.test/guides/')).toEqual([
      'https://unit1553.test/about',
      'https://unit1553.test/faq',
      'https://unit1553.test/guides/shipping',
      'https://unit1553.test/search?a=1&b=2',
    ]);
  });

  it('quoted, spaced and single-quoted hrefs still extract (guard)', () => {
    const html = '<a href="/about">a</a><a href = \'/faq\'>f</a><a HREF="/contact">c</a>';
    expect(extractLinks(html, 'https://unit1553.test/')).toEqual([
      'https://unit1553.test/about',
      'https://unit1553.test/faq',
      'https://unit1553.test/contact',
    ]);
  });

  it('data-href and non-navigation schemes never queue (guard)', () => {
    const html = '<a data-href="/phantom">p</a><a href=javascript:alert(1)>j</a>'
      + '<a href=mailto:hi@unit1553.test>m</a><a href=#top>t</a><a href=/real>r</a>';
    expect(extractLinks(html, 'https://unit1553.test/')).toEqual([
      'https://unit1553.test/real',
    ]);
  });
});
