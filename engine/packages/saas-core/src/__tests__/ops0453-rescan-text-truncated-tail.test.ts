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

// Ops hunt 0453 (residual of 0353): crawl-level text-budget truncation
// sliced a changed page's text before diff/sync. Sync then deleted the
// page's previous chunks and indexed only the sliced head, so facts in
// the unsliced tail (returns window, warranty) vanished from the
// knowledge base, the sliced hash was persisted as the new baseline,
// and no warning named the slice when it happened on the last page.
// A text-truncated page must keep its previous chunks (updated) or
// index its head without advancing the baseline (added), warn, and
// retry on the next scan.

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
const FILLER = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(6);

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

describe('ops0453 text-budget truncated rescan keeps tail facts', () => {
  it('updated page sliced by text budget keeps previous chunks, warns, retries next scan', async () => {
    counter += 1;
    const user = userRepo.create({ email: `ops0453-${counter}@test.com`, password: 'password123', name: 'Owner' });
    const tenant = tenantRepo.create({ name: `Ops0453 ${counter}`, ownerId: user.id }).id;

    const siteV1 = new Map<string, string>([
      ['https://shop0453.test/', htmlPage('Home', FILLER, ['/vest'])],
      ['https://shop0453.test/vest', htmlPage('Vest', `Cooling vest OLDPRICE59. ${FILLER} TAILFACT thirty day returns window.`)],
    ]);
    const first = await waitForScan(makeScanner(siteV1).startScan(tenant, 'https://shop0453.test/', { maxDepth: 2, pageLimit: 10 }).id);
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT');

    // Price changes in the head; a tight text budget slices the vest
    // page before its tail. The tail fact must not be deleted from
    // the knowledge base, and the slice must be warned about.
    const siteV2 = new Map<string, string>([
      ['https://shop0453.test/', htmlPage('Home', FILLER, ['/vest'])],
      ['https://shop0453.test/vest', htmlPage('Vest', `Cooling vest NEWPRICE79. ${FILLER} TAILFACT thirty day returns window.`)],
    ]);
    const second = await waitForScan(
      makeScanner(siteV2, { maxTotalTextChars: 900 }).startScan(tenant, 'https://shop0453.test/', { maxDepth: 2, pageLimit: 10 }).id,
    );
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT');
    expect(second.lastError).toContain('text budget');

    // Next rescan with a normal budget picks up the new head price
    // and still holds the tail fact.
    const third = await waitForScan(makeScanner(siteV2).startScan(tenant, 'https://shop0453.test/', { maxDepth: 2, pageLimit: 10 }).id);
    expect(third.status).toBe('completed');
    expect(chunkText(tenant)).toContain('NEWPRICE79');
    expect(chunkText(tenant)).toContain('TAILFACT');
    expect(chunkText(tenant)).not.toContain('OLDPRICE59');
  });

  it('new page sliced by text budget indexes its head and heals on the next scan', async () => {
    counter += 1;
    const user = userRepo.create({ email: `ops0453-${counter}@test.com`, password: 'password123', name: 'Owner' });
    const tenant = tenantRepo.create({ name: `Ops0453 ${counter}`, ownerId: user.id }).id;

    const site = new Map<string, string>([
      ['https://new0453.test/', htmlPage('Home', FILLER, ['/vest'])],
      ['https://new0453.test/vest', htmlPage('Vest', `Cooling vest HEADPRICE49. ${FILLER} TAILFACT thirty day returns window.`)],
    ]);
    const first = await waitForScan(
      makeScanner(site, { maxTotalTextChars: 900 }).startScan(tenant, 'https://new0453.test/', { maxDepth: 2, pageLimit: 10 }).id,
    );
    expect(first.status).toBe('completed');
    expect(first.lastError).toContain('text budget');
    expect(chunkText(tenant)).toContain('HEADPRICE49');

    const second = await waitForScan(makeScanner(site).startScan(tenant, 'https://new0453.test/', { maxDepth: 2, pageLimit: 10 }).id);
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('HEADPRICE49');
    expect(chunkText(tenant)).toContain('TAILFACT');
  });
});
