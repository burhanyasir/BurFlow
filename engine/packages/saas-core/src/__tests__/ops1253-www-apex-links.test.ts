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

// Ops hunt 1253: www/apex is one site everywhere except link
// following. Baseline scoping (scanHostKey), child-sitemap fetches
// (isSameSiteHost) and the redirect guard all treat www<->apex (and
// http->https) as the same site, but crawl link filtering and the
// sitemap seed filter used strict isSameOrigin. An owner who enters
// the apex root of a site whose nav/sitemap use absolute www URLs
// got a "completed" scan of the homepage alone, silently; and a
// site that switched its nav to absolute www URLs between scans
// left previously crawled pages unqueued, diffed 'deleted' and
// swept with no warning — absence caused by our own origin filter.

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
const INFO = ['/about', '/faq', '/shipping', '/returns', '/contact', '/sizing'];

// 'www-nav': apex home, nav + sitemap locs absolute www.
// 'relative-nav': home links everything relative (baseline scan).
// 'www-nav-switch': INFO still relative, /fact now absolute www.
// 'foreign': home also links a foreign host, a subdomain and an
// https->http downgrade — none of those may be fetched.
type Mode = 'www-nav' | 'relative-nav' | 'www-nav-switch' | 'foreign';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function makeScanner(mode: Mode, apex: string) {
  // Canonical www URLs are https even when the entered root is http.
  const www = apex.replace(/^https?:\/\//, 'https://www.');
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
    if (path.endsWith('sitemap.xml')) {
      if (mode === 'www-nav' && path === '/sitemap.xml') {
        return resp(200,
          `<?xml version="1.0"?><urlset><url><loc>${www}/sitemap-only</loc></url></urlset>`,
          'application/xml');
      }
      return resp(404, '');
    }
    if (path === '/') {
      if (mode === 'www-nav') {
        return resp(200, htmlPage('Home', FILLER, INFO.map((p) => `${www}${p}`)));
      }
      if (mode === 'foreign') {
        return resp(200, htmlPage('Home', FILLER, [
          ...INFO,
          'https://other1253.test/evil',
          apex.replace('://', '://shop.') + '/evil',
          `${apex.replace('https://', 'http://')}/downgrade`,
          `${www}:8443/portswap`,
        ]));
      }
      const fact = mode === 'www-nav-switch' ? `${www}/fact` : '/fact';
      return resp(200, htmlPage('Home', FILLER, [...INFO, fact]));
    }
    if (path === '/fact') {
      return resp(200, htmlPage('Fact', `${FILLER} WWWFACT warranty lasts three years.`));
    }
    if (path === '/sitemap-only') {
      return resp(200, htmlPage('SitemapOnly', `${FILLER} MAPFACT returns within sixty days.`));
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
  const user = userRepo.create({ email: `ops1253-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1253 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, apex: string, mode: Mode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(mode, apex).startScan(tenant, `${apex}/`, { maxDepth: 2, pageLimit: 50 }).id);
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

describe('ops1253 www/apex links are the same site for crawl + sitemap seeds', () => {
  it('apex root with absolute www nav and www sitemap locs crawls the site, not just home', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://apex1253.test', 'www-nav');
    expect(first.status).toBe('completed');
    expect(first.pagesScanned ?? 0).toBeGreaterThan(1);
    expect(chunkText(tenant)).toContain('MAPFACT');
  });

  it('nav switching to absolute www URLs does not purge the previously crawled page', async () => {
    const tenant = newTenant();
    const apex = 'https://switch1253.test';
    const first = await scan(tenant, apex, 'relative-nav');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('WWWFACT');

    const second = await scan(tenant, apex, 'www-nav-switch');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('WWWFACT');
  });

  it('http root follows https www links (upgrade, same site)', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'http://upgrade1253.test', 'www-nav');
    expect(first.status).toBe('completed');
    expect(first.pagesScanned ?? 0).toBeGreaterThan(1);
  });

  it('foreign host, subdomain, downgrade and port-swap links are still never fetched', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://guard1253.test', 'foreign');
    expect(first.status).toBe('completed');
    expect(fetched.some((u) => u.includes('other1253.test'))).toBe(false);
    expect(fetched.some((u) => u.includes('shop.guard1253.test'))).toBe(false);
    expect(fetched.some((u) => u.includes('/downgrade'))).toBe(false);
    expect(fetched.some((u) => u.includes(':8443'))).toBe(false);
  });
});
