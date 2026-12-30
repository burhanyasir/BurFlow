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

// Ops hunt 1653: sitemap <loc> values wrapped in CDATA are valid XML
// and emitted by real sitemap generators
// (<loc><![CDATA[https://shop.example/shipping]]></loc>), but
// parseLocs dropped every loc whose inner text contains '<', so a
// CDATA sitemap seeded nothing. The sitemap still parsed as a
// readable urlset, so the scan verdict was complete: a first scan
// silently missed sitemap-only (orphan) pages, and a site whose
// generator switched to CDATA between scans left every sitemap-only
// page unqueued, diffed 'deleted' and swept with no warning
// (silent-absence class ops0853-1553, new mechanism: XML CDATA).
// Child-sitemap locs in an index were dropped the same way.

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

// 'plain': urlset with plain-text locs.
// 'cdata': same urlset, every loc CDATA-wrapped.
// 'index-cdata': sitemap index whose child loc is CDATA-wrapped,
// pointing at a child urlset whose locs are CDATA-wrapped too.
type Mode = 'plain' | 'cdata' | 'index-cdata';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function urlset(origin: string, cdata: boolean): string {
  const loc = (p: string) => (cdata
    ? `<url><loc><![CDATA[${origin}${p}]]></loc></url>`
    : `<url><loc>${origin}${p}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?><urlset>${[...INFO, '/help/shipping'].map(loc).join('')}</urlset>`;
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
    const parsed = new URL(url);
    const path = parsed.pathname;
    if (path === '/products.json') return resp(404, '');
    if (path === '/sitemap.xml') {
      if (mode === 'index-cdata') {
        return resp(200, `<?xml version="1.0"?><sitemapindex><sitemap><loc><![CDATA[${parsed.origin}/sitemap-pages.xml]]></loc></sitemap></sitemapindex>`, 'application/xml');
      }
      return resp(200, urlset(parsed.origin, mode === 'cdata'), 'application/xml');
    }
    if (path === '/sitemap-pages.xml') return resp(200, urlset(parsed.origin, true), 'application/xml');
    if (path.endsWith('sitemap.xml')) return resp(404, '');
    // Homepage links the INFO pages only: /help/shipping is reachable
    // solely through the sitemap.
    if (path === '/') return resp(200, htmlPage('Home', FILLER, INFO));
    if (path === '/help/shipping') {
      return resp(200, htmlPage('Shipping', `${FILLER} CDATAFACT delivery takes three business days.`));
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
  const user = userRepo.create({ email: `ops1653-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1653 ${counter}`, ownerId: user.id }).id;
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

describe('ops1653 sitemap CDATA locs', () => {
  it('site switching its sitemap to CDATA locs does not purge sitemap-only pages', async () => {
    const tenant = newTenant();
    const apex = 'https://cdata1653.test';
    const first = await scan(tenant, apex, 'plain');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('CDATAFACT');

    const second = await scan(tenant, apex, 'cdata');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('CDATAFACT');
  });

  it('first scan of a CDATA sitemap site fetches the sitemap-only child', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://cdatafirst1653.test', 'cdata');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('CDATAFACT');
    expect(fetched.some((u) => new URL(u).pathname === '/help/shipping')).toBe(true);
  });

  it('CDATA child-sitemap loc in an index is fetched and its CDATA locs seeded', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://cdataindex1653.test', 'index-cdata');
    expect(first.status).toBe('completed');
    expect(fetched.some((u) => new URL(u).pathname === '/sitemap-pages.xml')).toBe(true);
    expect(chunkText(tenant)).toContain('CDATAFACT');
  });
});
