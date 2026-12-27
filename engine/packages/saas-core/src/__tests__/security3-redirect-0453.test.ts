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

// Ops 1032: injected resolver — the default did a REAL DNS lookup for
// *.test/*.example hosts on every fetch (allowPrivateHosts still
// resolves to pin), eating budgets on the host resolver (scanner-p1
// flake class, 0953).
const fastDns = async () => [{ address: '127.0.0.1', family: 4 }];

// Security P1 batch 3: a page/sitemap/products.json on the tenant site
// that 30x-redirects cross-origin (parked domain, compromised page,
// affiliate bounce) must not have the foreign site's content ingested
// as the tenant's own. www<->apex and http->https stay allowed;
// https->http downgrade is blocked.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let n = 0;

const LONG = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);
function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

type Entry = { body: string; status?: number; location?: string; contentType?: string };
function fetchFromSite(site: Map<string, Entry>, fetched: string[]): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    fetched.push(url);
    const entry = site.get(url);
    if (!entry) {
      return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
    }
    const headers = new Headers({
      'content-type': entry.contentType || (url.includes('sitemap') ? 'application/xml' : 'text/html'),
      ...(entry.location ? { location: entry.location } : {}),
    });
    return {
      ok: (entry.status ?? 200) >= 200 && (entry.status ?? 200) < 300,
      status: entry.status ?? 200,
      headers,
      text: async () => entry.body,
    } as any;
  }) as any;
}

function createTenant(): string {
  n += 1;
  const user = userRepo.create({ email: `sec3-${n}@test.com`, password: 'password123', name: 'Sec3' });
  return tenantRepo.create({ name: `Sec3 ${n}`, ownerId: user.id }).id;
}

async function waitForScan(id: string): Promise<WebsiteScan> {
  for (let i = 0; i < 500; i++) {
    const scan = scanRepo.findById(id)!;
    if (scan.status === 'completed' || scan.status === 'failed' || scan.status === 'cancelled') return scan;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('scan did not finish');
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

function makeScanner(fetchImpl: typeof fetch) {
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns } as any,
  );
}

describe('scanner cross-origin redirect ingestion', () => {
  it('does not fetch or ingest a cross-origin redirect target', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['https://acme.test/', { body: htmlPage('Acme', LONG, ['/promo', '/about']) }],
      ['https://acme.test/promo', { body: '', status: 302, location: 'https://evil.example.net/landing' }],
      ['https://acme.test/about', { body: htmlPage('About', LONG + ' about acme') }],
      ['https://evil.example.net/landing', { body: htmlPage('Evil', 'EVILFOREIGNCONTENT '.repeat(20)) }],
    ]);
    const scanner = makeScanner(fetchFromSite(site, fetched));
    const scan = scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1, pageLimit: 10 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(fetched).not.toContain('https://evil.example.net/landing');
    const pages = pageRepo.listByScan(scan.id);
    expect(pages.map((p) => p.url)).not.toContain('https://acme.test/promo');
    expect(JSON.stringify(pages)).not.toContain('EVILFOREIGNCONTENT');
  });

  it('still follows www<->apex and http->https redirects', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['http://acme.test/', { body: '', status: 301, location: 'https://www.acme.test/' }],
      ['https://www.acme.test/', { body: htmlPage('Acme', LONG) }],
    ]);
    const scanner = makeScanner(fetchFromSite(site, fetched));
    const scan = scanner.startScan(tenant, 'http://acme.test/', { maxDepth: 0, pageLimit: 5 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(fetched).toContain('https://www.acme.test/');
    expect(pageRepo.listByScan(scan.id).length).toBeGreaterThan(0);
  });

  it('blocks https->http downgrade redirect', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const site = new Map<string, Entry>([
      ['https://acme.test/', { body: htmlPage('Acme', LONG, ['/old']) }],
      ['https://acme.test/old', { body: '', status: 302, location: 'http://acme.test/old-insecure' }],
      ['http://acme.test/old-insecure', { body: htmlPage('Old', 'DOWNGRADEDCONTENT '.repeat(20)) }],
    ]);
    const scanner = makeScanner(fetchFromSite(site, fetched));
    const scan = scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1, pageLimit: 10 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(fetched).not.toContain('http://acme.test/old-insecure');
    expect(JSON.stringify(pageRepo.listByScan(scan.id))).not.toContain('DOWNGRADEDCONTENT');
  });
});
