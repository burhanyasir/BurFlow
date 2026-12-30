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

// Ops hunt 0653: twin of ops0553 (product feed) on the sitemap path.
// Pages discovered only via sitemap seeds (orphan policy/landing pages
// no homepage link reaches) diff 'deleted' when the sitemap fetch
// transiently fails (500/timeout) on a rescan: sitemapSeedUrls
// swallowed the failure, failures/truncated stayed 0/false, and the
// sweep purged their chunks though the pages still exist (shrink and
// mass-delete guards pass when linked pages dominate). A sitemap that
// cannot be read proves nothing; only all-404/410 (no sitemap) or a
// readable sitemap may sweep. Child-sitemap failure is the same class.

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

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

type Sitemap = 'ok' | 'index-child-500' | '500' | 'gone';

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
      if (sitemap === '500') return resp(500, 'upstream error');
      if (sitemap === 'gone') return resp(404, '');
      if (sitemap === 'index-child-500') {
        return resp(200,
          `<?xml version="1.0"?><sitemapindex>` +
          `<sitemap><loc>${origin}/sitemap-pages.xml</loc></sitemap>` +
          `<sitemap><loc>${origin}/sitemap-orphans.xml</loc></sitemap></sitemapindex>`,
          'application/xml');
      }
      return resp(200, urlset(['/', ...INFO, ...ORPHANS]), 'application/xml');
    }
    if (path === '/sitemap-pages.xml') return resp(200, urlset(['/', ...INFO]), 'application/xml');
    if (path === '/sitemap-orphans.xml') return resp(500, 'upstream error');
    if (path === '/' || INFO.includes(path) || ORPHANS.includes(path)) {
      const body = path === '/orphan-a' ? `${FILLER} SITEMAPFACT returns within 45 days.` : FILLER;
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
  const user = userRepo.create({ email: `ops0653-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops0653 ${counter}`, ownerId: user.id }).id;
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

describe('ops0653 sitemap failure must not purge sitemap-only pages', () => {
  it('sitemap 500 on rescan keeps orphan page chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://sitemap0653.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SITEMAPFACT');

    const second = await scan(tenant, origin, '500');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SITEMAPFACT');
    expect(second.lastError).toContain('Sitemap');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('one child sitemap 500 keeps that child\'s orphan pages', async () => {
    const tenant = newTenant();
    const origin = 'https://child0653.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SITEMAPFACT');

    const second = await scan(tenant, origin, 'index-child-500');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SITEMAPFACT');
    expect(second.lastError).toContain('Sitemap');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('sitemap genuinely gone (404 everywhere) still sweeps orphans', async () => {
    const tenant = newTenant();
    const origin = 'https://gone0653.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('SITEMAPFACT');

    const second = await scan(tenant, origin, 'gone');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).not.toContain('SITEMAPFACT');
  });
});
