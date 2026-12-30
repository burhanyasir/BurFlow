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

// Ops hunt 1753: sitemap discovery only tried three fixed paths
// (/sitemap.xml, /sitemap_index.xml, /wp-sitemap.xml) and never read
// the robots.txt `Sitemap:` directive — the standard sitemaps.org
// discovery mechanism, and the ONLY place many sites declare their
// sitemap (custom paths like /sitemaps/main.xml, per-locale files).
// A site whose sitemap lives only at a declared custom path seeded
// nothing: a first scan silently missed sitemap-only (orphan) pages,
// and a site that moved its sitemap to a declared path between scans
// answered 404 on every fixed path, which read as "genuinely no
// sitemap" (complete), so every sitemap-only page diffed 'deleted'
// and was swept with no warning (silent-absence class ops0853-1653,
// new mechanism: robots.txt Sitemap directive; not dup of ops1653
// CDATA / ops1553 unquoted href / ops1453 base href).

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

// 'fixed': sitemap at /sitemap.xml, no robots.txt.
// 'declared': fixed paths 404; robots.txt declares /sitemaps/main.xml.
// 'declared-multi': robots.txt declares two sitemaps; the sitemap-only
//   page is listed only in the second.
// 'declared-foreign': robots.txt declares only a foreign-host sitemap.
// 'declared-http': robots.txt declares the http:// twin of the https
//   site's custom sitemap path (common stale declaration).
type Mode = 'fixed' | 'declared' | 'declared-multi' | 'declared-foreign' | 'declared-http';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function urlset(origin: string, paths: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><urlset>${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`;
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
    if (path === '/robots.txt') {
      if (mode === 'declared') {
        return resp(200, `User-agent: *\nDisallow: /admin\n\nSitemap: ${parsed.origin}/sitemaps/main.xml\n`, 'text/plain');
      }
      if (mode === 'declared-multi') {
        return resp(200, `Sitemap: ${parsed.origin}/sitemaps/info.xml\nSitemap: ${parsed.origin}/sitemaps/help.xml\nUser-agent: *\nAllow: /\n`, 'text/plain');
      }
      if (mode === 'declared-foreign') {
        return resp(200, `User-agent: *\nAllow: /\nSitemap: https://foreign1753.example/sitemap.xml\n`, 'text/plain');
      }
      if (mode === 'declared-http') {
        return resp(200, `User-agent: *\nAllow: /\nSitemap: http://${parsed.host}/sitemaps/main.xml\n`, 'text/plain');
      }
      return resp(404, '');
    }
    if (path === '/sitemap.xml') {
      if (mode !== 'fixed') return resp(404, '');
      return resp(200, urlset(parsed.origin, [...INFO, '/help/shipping']), 'application/xml');
    }
    if (path === '/sitemaps/main.xml') {
      return resp(200, urlset(parsed.origin, [...INFO, '/help/shipping']), 'application/xml');
    }
    if (path === '/sitemaps/info.xml') {
      return resp(200, urlset(parsed.origin, INFO), 'application/xml');
    }
    if (path === '/sitemaps/help.xml') {
      return resp(200, urlset(parsed.origin, ['/help/shipping']), 'application/xml');
    }
    if (path.endsWith('sitemap.xml')) return resp(404, '');
    // Homepage links the INFO pages only: /help/shipping is reachable
    // solely through the sitemap.
    if (path === '/') return resp(200, htmlPage('Home', FILLER, INFO));
    if (path === '/help/shipping') {
      return resp(200, htmlPage('Shipping', `${FILLER} ROBOTSFACT delivery takes three business days.`));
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
  const user = userRepo.create({ email: `ops1753-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1753 ${counter}`, ownerId: user.id }).id;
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

describe('ops1753 robots.txt Sitemap directive discovery', () => {
  it('site moving its sitemap to a robots-declared custom path does not purge sitemap-only pages', async () => {
    const tenant = newTenant();
    const apex = 'https://robots1753.test';
    const first = await scan(tenant, apex, 'fixed');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');

    const second = await scan(tenant, apex, 'declared');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
  });

  it('first scan of a declared-only sitemap site fetches the sitemap-only page', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://robotsfirst1753.test', 'declared');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
    expect(fetched.some((u) => new URL(u).pathname === '/sitemaps/main.xml')).toBe(true);
  });

  it('every declared sitemap is read, not just the first', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://robotsmulti1753.test', 'declared-multi');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
  });

  it('a stale http declaration on an https site still seeds via the https twin', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://robotshttp1753.test', 'declared-http');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
  });

  it('foreign declared sitemap is never fetched and previous knowledge is kept', async () => {
    const tenant = newTenant();
    const apex = 'https://robotsforeign1753.test';
    const first = await scan(tenant, apex, 'fixed');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');

    fetched = [];
    const second = await scan(tenant, apex, 'declared-foreign');
    expect(second.status).toBe('completed');
    expect(fetched.some((u) => u.includes('foreign1753.example'))).toBe(false);
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
  });

  it('fixed-path sitemap with no robots.txt still seeds (guard)', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://robotsfixed1753.test', 'fixed');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROBOTSFACT');
  });
});
