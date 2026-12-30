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

// Ops hunt 0353: a rescan whose chunk budget truncates a changed page
// kept that page's OLD chunks (room<=0) or a partial head, yet
// persistPageStates had already advanced the baseline hash to the new
// content. The next rescan diffed the page as 'unchanged', never
// re-synced it, and the stale facts (old price) served forever despite
// the site having changed. Incomplete sync must not advance baseline.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let counter = 0;

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}
const LONG = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);

function fetchFromSite(site: Map<string, string>): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const body = site.get(url);
    if (body === undefined) {
      return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
    }
    const isXml = url.includes('sitemap');
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': isXml ? 'application/xml' : 'text/html' }),
      text: async () => body,
    } as any;
  }) as any;
}

function makeScanner(site: Map<string, string>, options: Record<string, unknown> = {}) {
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl: fetchFromSite(site), allowPrivateHosts: true, concurrency: 1,
      dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }], ...options } as any,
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

describe('ops0353 truncated rescan does not strand stale chunks', () => {
  it('page skipped by chunk budget re-syncs on the next rescan', async () => {
    counter += 1;
    const user = userRepo.create({ email: `ops0353-${counter}@test.com`, password: 'password123', name: 'Owner' });
    const tenant = tenantRepo.create({ name: `Ops0353 ${counter}`, ownerId: user.id }).id;

    const siteV1 = new Map<string, string>([
      ['https://shop0353.test/', htmlPage('Home', LONG, ['/vest'])],
      ['https://shop0353.test/vest', htmlPage('Vest', `Cooling vest OLDPRICE59. ${LONG}`)],
    ]);
    const first = await waitForScan(makeScanner(siteV1).startScan(tenant, 'https://shop0353.test/', { maxDepth: 2, pageLimit: 10 }).id);
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('OLDPRICE59');

    // Site changes: homepage grows past the tiny chunk budget and the
    // vest price changes. Budget 2 is eaten by the homepage, so the
    // vest page cannot sync this scan (old chunks kept, warning shown).
    const siteV2 = new Map<string, string>([
      ['https://shop0353.test/', htmlPage('Home', `${'Fresh seasonal catalogue copy for every pet owner today. '.repeat(60)}`, ['/vest'])],
      ['https://shop0353.test/vest', htmlPage('Vest', `Cooling vest NEWPRICE79. ${LONG}`)],
    ]);
    const second = await waitForScan(
      makeScanner(siteV2, { maxTotalChunks: 2 }).startScan(tenant, 'https://shop0353.test/', { maxDepth: 2, pageLimit: 10 }).id,
    );
    expect(second.status).toBe('completed');
    expect(second.lastError).toContain('Indexing truncated');

    // Next rescan with a normal budget: the vest page must be seen as
    // changed again and its stale price purged.
    const third = await waitForScan(makeScanner(siteV2).startScan(tenant, 'https://shop0353.test/', { maxDepth: 2, pageLimit: 10 }).id);
    expect(third.status).toBe('completed');
    expect(chunkText(tenant)).toContain('NEWPRICE79');
    expect(chunkText(tenant)).not.toContain('OLDPRICE59');
  });
});
