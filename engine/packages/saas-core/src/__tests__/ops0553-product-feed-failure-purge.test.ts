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

// Ops hunt 0553: a transient /products.json failure (500/timeout) or a
// feed truncated at 100 records was invisible to the deleted-page
// sweep. Product records missing from that scan diffed 'deleted',
// failures/truncated stayed 0/false, and the sweep purged their
// chunks (exact prices/variants) even though the products still
// exist. A feed that cannot be read proves nothing about deletion —
// like a failed page fetch, it must block the sweep and warn, while
// a genuine 404 (feed removed) still sweeps.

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

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

type Feed = { status: number; body: string } | null;

function makeScanner(origin: string, feed: Feed) {
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    if (url.includes('/products.json')) {
      if (!feed) return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
      return {
        ok: feed.status < 400, status: feed.status,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => feed.body,
      } as any;
    }
    const path = new URL(url).pathname;
    if (path === '/' || INFO.includes(path)) {
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => htmlPage(path === '/' ? 'Home' : path.slice(1), FILLER, path === '/' ? INFO : []),
      } as any;
    }
    return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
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

function feedBody(products: Array<{ title: string; handle: string; price: string }>): string {
  return JSON.stringify({
    products: products.map((p) => ({
      title: p.title, handle: p.handle,
      variants: [{ title: 'Default Title', price: p.price, available: true }],
    })),
  });
}

function newTenant(): string {
  counter += 1;
  const user = userRepo.create({ email: `ops0553-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops0553 ${counter}`, ownerId: user.id }).id;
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

describe('ops0553 product-feed failure must not purge product knowledge', () => {
  it('feed 500 on rescan keeps previous product chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://feed0553.test';
    const feed = {
      status: 200,
      body: feedBody([
        { title: 'Cooling Vest FEEDFACT', handle: 'cooling-vest', price: '59.95' },
        { title: 'Hammock', handle: 'hammock', price: '79.95' },
        { title: 'Fountain', handle: 'fountain', price: '94.95' },
      ]),
    };
    const first = await waitForScan(makeScanner(origin, feed).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id);
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('FEEDFACT');

    const second = await waitForScan(
      makeScanner(origin, { status: 500, body: 'upstream error' })
        .startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id,
    );
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('FEEDFACT');
    expect(second.lastError).toContain('Product feed');
    expect(second.pagesDeleted ?? 0).toBe(0);
  });

  it('product pushed past the 100-record feed cap keeps its chunks', async () => {
    const tenant = newTenant();
    const origin = 'https://cap0553.test';
    const mk = (i: number) => ({ title: `Item ${i}${i === 0 ? ' CAPFACT' : ''}`, handle: `item-${i}`, price: '10.00' });
    const first100 = Array.from({ length: 100 }, (_, i) => mk(i));
    const first = await waitForScan(
      makeScanner(origin, { status: 200, body: feedBody(first100) })
        .startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id,
    );
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('CAPFACT');

    // Feed order shifts (new arrival first, item-0 last): item-0 is record 101
    // and truncated away, but it still exists in the feed.
    const reordered = [{ title: 'New Arrival', handle: 'new-arrival', price: '20.00' }, ...first100.slice(1), first100[0]];
    const second = await waitForScan(
      makeScanner(origin, { status: 200, body: feedBody(reordered) })
        .startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id,
    );
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('CAPFACT');
    expect(second.lastError).toContain('Product feed truncated');
  });

  it('feed genuinely gone (404) still sweeps product records', async () => {
    const tenant = newTenant();
    const origin = 'https://gone0553.test';
    const feed = {
      status: 200,
      body: feedBody([{ title: 'Cooling Vest GONEFACT', handle: 'cooling-vest', price: '59.95' }]),
    };
    const first = await waitForScan(makeScanner(origin, feed).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id);
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('GONEFACT');

    const second = await waitForScan(makeScanner(origin, null).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id);
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).not.toContain('GONEFACT');
  });
});
