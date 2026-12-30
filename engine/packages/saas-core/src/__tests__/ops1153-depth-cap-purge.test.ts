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

// Ops hunt 1153: the crawl depth cap was still silent. Links on a
// page at depth == maxDepth were never extracted, so after a site
// restructure that nests a previously crawled page one level deeper
// (home -> hub -> section -> deep, maxDepth 2), that page is never
// queued though it still exists and is still linked, diffs
// 'deleted', and — failures 0, truncated false, crawl under
// pageLimit, deleted share under the shrink guard — the sweep
// purges its chunks with no warning. Absence caused by our own
// depth budget proves nothing, same class as ops0853/0953/1053.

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

// 'shallow': home -> /guide -> /deep (deep at depth 2 = maxDepth).
// 'nested': home -> /hub -> /section -> /deep (deep would be depth
// 3, past the cap; still linked from the boundary page /section).
// 'nested-deep-gone': same nesting but /section no longer links
// /deep — deep and guide are genuinely unlinked and must sweep.
// 'nested-sitemap': nested, but the sitemap still lists /deep, so
// it is seeded and crawled — no depth warning may fire.
type Mode = 'shallow' | 'nested' | 'nested-deep-gone' | 'nested-sitemap';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function makeScanner(mode: Mode, origin: string) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const path = new URL(url).pathname;
    if (path === '/products.json') return resp(404, '');
    if (path.endsWith('sitemap.xml')) {
      if (mode === 'nested-sitemap' && path === '/sitemap.xml') {
        return resp(200,
          `<?xml version="1.0"?><urlset><url><loc>${origin}/deep</loc></url></urlset>`,
          'application/xml');
      }
      return resp(404, '');
    }
    if (path === '/') {
      const links = mode === 'shallow' ? [...INFO, '/guide'] : [...INFO, '/hub'];
      return resp(200, htmlPage('Home', FILLER, links));
    }
    if (path === '/guide') return resp(200, htmlPage('Guide', FILLER, ['/deep']));
    if (path === '/hub') return resp(200, htmlPage('Hub', FILLER, ['/section']));
    if (path === '/section') {
      return resp(200, htmlPage('Section', FILLER,
        mode === 'nested-deep-gone' ? [] : ['/deep']));
    }
    if (path === '/deep') {
      return resp(200, htmlPage('Deep', `${FILLER} DEPTHFACT warranty lasts three years.`));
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
  const user = userRepo.create({ email: `ops1153-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1153 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, origin: string, mode: Mode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(mode, origin).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 50 }).id);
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

describe('ops1153 crawl depth cap must not purge previously crawled pages', () => {
  it('baseline page nested past maxDepth by a restructure keeps its chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://depth1153.test';
    const first = await scan(tenant, origin, 'shallow');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('DEPTHFACT');

    const second = await scan(tenant, origin, 'nested');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('DEPTHFACT');
    expect(second.lastError).toContain('crawl depth limit');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('deep page genuinely unlinked after the restructure still sweeps', async () => {
    const tenant = newTenant();
    const origin = 'https://depthgone1153.test';
    const first = await scan(tenant, origin, 'shallow');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('DEPTHFACT');

    const second = await scan(tenant, origin, 'nested-deep-gone');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).not.toContain('DEPTHFACT');
    expect(second.lastError ?? '').not.toContain('crawl depth limit');
  });

  it('baseline page still seeded by the sitemap does not warn', async () => {
    const tenant = newTenant();
    const origin = 'https://depthmap1153.test';
    const first = await scan(tenant, origin, 'shallow');
    expect(first.status).toBe('completed');

    const second = await scan(tenant, origin, 'nested-sitemap');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('DEPTHFACT');
    expect(second.lastError ?? '').not.toContain('crawl depth limit');
  });

  it('first scan hitting the depth cap stays silent (no baseline at stake)', async () => {
    const tenant = newTenant();
    const origin = 'https://depthfirst1153.test';
    const first = await scan(tenant, origin, 'nested');
    expect(first.status).toBe('completed');
    expect(first.lastError ?? '').not.toContain('crawl depth limit');
  });
});
