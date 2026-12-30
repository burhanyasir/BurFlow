import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import { WebsiteScannerService, extractLinks, MAX_LINKS_PER_PAGE } from '../services/website-scanner';
import { WebsiteScan } from '../types';

// Ops hunt 1053: residual named in ops0953 — the per-page link cap
// (MAX_LINKS_PER_PAGE=500 in extractLinks) was still silent. A
// baseline page linked only beyond the 500th link on its sole
// linking page is never queued, diffs 'deleted', and — when the
// links ahead of it answer 404 (gone, not failure), the queue cap
// is not hit and the crawl stays under pageLimit — the sweep purges
// its chunks with truncated=false and no warning, though the page
// still exists and is still linked. Absence caused by our own
// per-page budget proves nothing, same class as ops0853/ops0953.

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
const ORPHAN = '/orphan-a';
// Homepage links INFO (6) + 494 dead = exactly MAX_LINKS_PER_PAGE,
// so the next link (the still-linked orphan) is cut by the
// per-page cap. pageLimit 120 -> seenCap 600, so the queue cap
// (ops0953) never fires and cannot mask this defect.
const DEAD = Array.from(
  { length: MAX_LINKS_PER_PAGE - INFO.length },
  (_, i) => `/dead-${i + 1}`,
);

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

// 'ok': homepage links info + orphan. 'flood': dead links push the
// still-linked orphan past the per-page cap. 'flood-orphan-gone':
// same flood, orphan genuinely unlinked, one extra dead link is
// the one cut by the cap instead.
type Mode = 'ok' | 'flood' | 'flood-orphan-gone';

function makeScanner(mode: Mode) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const path = new URL(url).pathname;
    if (path === '/products.json' || path.endsWith('sitemap.xml')) return resp(404, '');
    if (path === '/') {
      const links = mode === 'ok' ? [...INFO, ORPHAN]
        : mode === 'flood' ? [...INFO, ...DEAD, ORPHAN]
        : [...INFO, ...DEAD, '/dead-extra'];
      return resp(200, htmlPage('Home', FILLER, links));
    }
    if (INFO.includes(path) || path === ORPHAN) {
      const body = path === ORPHAN ? `${FILLER} LINKCAPFACT returns within 45 days.` : FILLER;
      return resp(200, htmlPage(path.slice(1), body));
    }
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
  const user = userRepo.create({ email: `ops1053-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1053 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, origin: string, mode: Mode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(mode).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 120 }).id);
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

describe('ops1053 per-page link cap must not purge previously crawled pages', () => {
  it('extractLinks reports links cut by the cap via onDropped, still returns the cap', () => {
    const dropped: string[] = [];
    const html = htmlPage('Home', FILLER, [...INFO, ...DEAD, ORPHAN, ORPHAN, '/about']);
    const links = extractLinks(html, 'https://linkcap1053.test/', MAX_LINKS_PER_PAGE, {
      onDropped: (href) => dropped.push(href),
    } as any);
    expect(links.length).toBe(MAX_LINKS_PER_PAGE);
    expect(links).not.toContain('https://linkcap1053.test/orphan-a');
    expect(dropped).toContain('https://linkcap1053.test/orphan-a');
    // A link already accepted before the cap is not "dropped".
    expect(dropped).not.toContain('https://linkcap1053.test/about');
  });

  it('baseline page pushed past the per-page cap by dead links keeps its chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://linkcap1053.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('LINKCAPFACT');

    const second = await scan(tenant, origin, 'flood');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('LINKCAPFACT');
    expect(second.lastError).toContain('per-page link limit');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('orphan genuinely unlinked under the same flood still sweeps', async () => {
    const tenant = newTenant();
    const origin = 'https://linkgone1053.test';
    const first = await scan(tenant, origin, 'ok');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('LINKCAPFACT');

    const second = await scan(tenant, origin, 'flood-orphan-gone');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).not.toContain('LINKCAPFACT');
  });

  it('first scan hitting the per-page cap stays silent (no baseline at stake)', async () => {
    const tenant = newTenant();
    const origin = 'https://linkfirst1053.test';
    const first = await scan(tenant, origin, 'flood');
    expect(first.status).toBe('completed');
    expect(first.lastError ?? '').not.toContain('per-page link limit');
  });
});
