import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import { WebsiteScannerService } from '../services/website-scanner';
import { WebsiteScan } from '../types';

// Ops hunt 0853: residual named in ops0753 — sitemap SEED CAPS were
// still silent. Seeds are prioritised and sliced to ~3/4 of the page
// budget, only the first 8 child sitemaps are read, and loc collection
// stops at 1000. When a site grows, a previously seeded orphan page
// can fall past a cap while still existing (and still listed in the
// sitemap): it diffs 'deleted', truncated stays false, no warning is
// recorded, and — when the crawl stays under pageLimit so the
// page-capped sweep guard passes — its chunks are purged. Absence
// caused by our own budget proves nothing about deletion.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let counter = 0;

const FILLER = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);
const INFO = ['/about', '/faq', '/shipping', '/returns', '/contact', '/sizing'];
const ORPHANS = ['/orphan-a', '/orphan-b'];
const PRODUCTS = Array.from({ length: 12 }, (_, i) => `/products/p${i + 1}`);

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

// 'ok' small sitemap; 'grown' adds 12 high-priority product URLs so the
// orphans fall past the seed slice (pageLimit 20 -> cap 15) while the
// crawl itself stays at 19 pages; 'grown-orphans-gone' is the same
// grown sitemap with the orphans genuinely removed from it;
// 'index-9-children' puts the orphans in a 9th, unread child sitemap.
type Sitemap = 'ok' | 'grown' | 'grown-orphans-gone' | 'index-9-children';

function makeScanner(origin: string, sitemap: Sitemap) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const urlset = (paths: string[]) =>
    `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`;
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const path = new URL(url).pathname;
    if (path === '/products.json') return resp(404, '');
    if (path === '/sitemap.xml') {
      if (sitemap === 'index-9-children') {
        const children = [
          ...Array.from({ length: 8 }, (_, i) => `/sitemap-products-${i + 1}.xml`),
          '/sitemap-orphans.xml',
        ];
        return resp(200,
          `<?xml version="1.0"?><sitemapindex>` +
          children.map((c) => `<sitemap><loc>${origin}${c}</loc></sitemap>`).join('') +
          `</sitemapindex>`, 'application/xml');
      }
      if (sitemap === 'grown') {
        return resp(200, urlset(['/', ...PRODUCTS, ...INFO, ...ORPHANS]), 'application/xml');
      }
      if (sitemap === 'grown-orphans-gone') {
        return resp(200, urlset(['/', ...PRODUCTS, ...INFO]), 'application/xml');
      }
      return resp(200, urlset(['/', ...INFO, ...ORPHANS]), 'application/xml');
    }
    const childMatch = path.match(/^\/sitemap-products-(\d+)\.xml$/);
    if (childMatch) {
      return resp(200, urlset([PRODUCTS[Number(childMatch[1]) - 1]]), 'application/xml');
    }
    if (path === '/sitemap-orphans.xml') return resp(200, urlset(ORPHANS), 'application/xml');
    if (path === '/' || INFO.includes(path) || ORPHANS.includes(path) || PRODUCTS.includes(path)) {
      const body = path === '/orphan-a' ? `${FILLER} SEEDCAPFACT returns within 45 days.` : FILLER;
      return resp(200, htmlPage(path === '/' ? 'Home' : path.slice(1), body, path === '/' ? INFO : []));
    }
    return resp(404, '');
  }) as any;
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl, allowPrivateHosts: true, concurrency: 1,
      dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }] } as any,
  );
}

async function waitForScan(id: string): Promise<WebsiteScan> {
  for (let i = 0; i < 500; i++) {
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
  const user = userRepo.create({ email: `ops0853-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops0853 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, origin: string, sitemap: Sitemap): Promise<WebsiteScan> {
  return waitForScan(makeScanner(origin, sitemap).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id);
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
});

describe('ops0853 sitemap seed caps must not purge previously seeded pages', () => {
  it('orphan pushed past the seed slice by site growth keeps its chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://seedcap0853.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SEEDCAPFACT');

    const second = await scan(tenant, origin, 'grown');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SEEDCAPFACT');
    expect(second.lastError).toContain('Sitemap');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('orphan in a 9th (unread) child sitemap keeps its chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://childcap0853.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SEEDCAPFACT');

    const second = await scan(tenant, origin, 'index-9-children');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SEEDCAPFACT');
    expect(second.lastError).toContain('Sitemap');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('orphans genuinely removed from a grown sitemap still sweep', async () => {
    const tenant = newTenant();
    const origin = 'https://seedgone0853.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SEEDCAPFACT');

    const second = await scan(tenant, origin, 'grown-orphans-gone');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).not.toContain('SEEDCAPFACT');
  });
});
