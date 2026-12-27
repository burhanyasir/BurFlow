import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import {
  WebsiteScannerService, mergeDuplicatePages,
} from '../services/website-scanner';

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let tenantId: string;
let site: Map<string, { html: string; status?: number }>;

function fetchMockImpl(): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const entry = site.get(url);
    if (!entry) {
      return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
    }
    const status = entry.status || 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => entry.html,
    } as any;
  }) as any;
}

function makeScanner(): WebsiteScannerService {
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo },
    { fetchImpl: fetchMockImpl(), allowPrivateHosts: true, dnsLookupImpl: fastDns },
  );
}

async function waitForScan(id: string) {
  for (let i = 0; i < 300; i++) {
    const scan = scanRepo.findById(id)!;
    if (scan.status === 'completed' || scan.status === 'failed') return scan;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('scan timed out');
}

const page = (title: string, body: string, links = '') =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${links}</body></html>`;

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  scanRepo = new WebsiteScanRepository(db);
  pageRepo = new ScannedPageRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);
  const user = userRepo.create({ email: 'batch4@test.com', password: 'password123', name: 'Owner' });
  tenantId = tenantRepo.create({ name: 'Batch4', ownerId: user.id }).id;
  site = new Map([
    ['https://acme.test/', { html: page('Home', 'Welcome to Acme', '<a href="/about">About</a><a href="/pricing">Pricing</a><a href="/contact">Contact</a>') }],
    ['https://acme.test/about', { html: page('About', 'About Acme team') }],
    ['https://acme.test/pricing', { html: page('Pricing', 'Pricing plans here') }],
    ['https://acme.test/contact', { html: page('Contact', 'Contact Acme') }],
  ]);
});

afterEach(() => { try { db.close(); } catch { /* closed */ } });

describe('batch4 scanner', () => {
  it('mergeDuplicatePages combines page + product record for one URL', () => {
    const merged = mergeDuplicatePages([
      { url: 'https://acme.test/products/vest', title: 'Vest', text: 'Page text', depth: 1 },
      { url: 'https://acme.test/products/vest', title: 'Vest', text: 'Product: Vest\nPrice: 59.95', depth: 1 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toContain('Page text');
    expect(merged[0].text).toContain('Price: 59.95');
  });

  it('discovered counts encountered URLs, scanned counts pages read', async () => {
    const done = await waitForScan(makeScanner().startScan(tenantId, 'https://acme.test/', { maxDepth: 1, pageLimit: 2 }).id);
    expect(done.status).toBe('completed');
    expect(done.pagesScanned).toBe(2);
    expect(done.pagesDiscovered).toBeGreaterThan(2);
  });

  it('a blocked page (403) blocks the stale sweep; a 404 proves deletion', async () => {
    const scanner = makeScanner();
    await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    // Contact now blocks the crawler: absence proves nothing.
    site.set('https://acme.test/contact', { html: 'blocked', status: 403 });
    const blocked = await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(blocked.pagesDeleted).toBe(0);
    expect(docRepo.findBySourceUrl(tenantId, 'https://acme.test/contact')?.status).not.toBe('deleted');
    // Contact is really gone (404): sweep proceeds, chunk count cleared.
    site.delete('https://acme.test/contact');
    const gone = await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(gone.pagesDeleted).toBe(1);
    const doc = docRepo.findBySourceUrl(tenantId, 'https://acme.test/contact')!;
    expect(doc.status).toBe('deleted');
    expect(doc.chunkCount).toBe(0);
  });

  it('unchanged rescan keeps KB completed with its document count', async () => {
    const scanner = makeScanner();
    await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    const second = await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(second.pagesUnchanged).toBe(4);
    const kb = kbRepo.listByTenant(tenantId)[0];
    expect(kb.status).toBe('completed');
    expect(kb.documentCount).toBe(4);
  });

  it('scanning a second site does not delete the first site baseline', async () => {
    const scanner = makeScanner();
    await waitForScan(scanner.startScan(tenantId, 'https://acme.test/', { maxDepth: 1 }).id);
    site.set('https://other.test/', { html: page('Other', 'Other site home', '<a href="/info">Info</a>') });
    site.set('https://other.test/info', { html: page('Info', 'Other info') });
    const done = await waitForScan(scanner.startScan(tenantId, 'https://other.test/', { maxDepth: 1 }).id);
    expect(done.pagesDeleted).toBe(0);
    expect(docRepo.findBySourceUrl(tenantId, 'https://acme.test/about')?.status).not.toBe('deleted');
  });
});
