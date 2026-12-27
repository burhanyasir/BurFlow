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

// Hunt 12:53 2026-12-25: per-tenant KB storage bound across rescans.
// persistPageStates appends a full-content scanned_pages row per
// added/updated page per scan and nothing ever prunes superseded or
// deleted rows, so a daily-scheduled tenant stores up to
// MAX_TOTAL_TEXT_CHARS (16M chars) of dead page copies per scan,
// forever. Baseline diff only needs the latest row's hash/status;
// status polling is metadata-only. Superseded/deleted content must
// be dropped, latest content + hash + chunks must survive.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let tenantCounter = 0;

function createTenant(): string {
  tenantCounter += 1;
  const user = new UserRepository(db).create({
    email: `sb-${tenantCounter}@test.com`, password: 'password123', name: 'SB Owner',
  });
  return new TenantRepository(db).create({ name: `SB Tenant ${tenantCounter}`, ownerId: user.id }).id;
}

function storedContentChars(tenantId: string): number {
  const row = db.prepare(
    'SELECT COALESCE(SUM(LENGTH(content)), 0) AS n FROM scanned_pages WHERE tenant_id = ?',
  ).get(tenantId) as any;
  return row.n as number;
}

function makeScanner(site: Map<string, string>) {
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const body = site.get(url);
    if (body === undefined) {
      return { ok: false, status: 404, headers: new Headers(), text: async () => '' } as any;
    }
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': url.includes('sitemap') ? 'application/xml' : 'text/html' }),
      text: async () => body,
    } as any;
  }) as any;
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl, allowPrivateHosts: true, dnsLookupImpl: fastDns } as any,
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

const page = (title: string, body: string, links: string[] = []) =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${
    links.map((l) => `<a href="${l}">link</a>`).join('')}</body></html>`;

beforeEach(() => {
  db = createDatabase(':memory:');
  scanRepo = new WebsiteScanRepository(db);
  pageRepo = new ScannedPageRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);
});

describe('scanner scanned_pages storage bound (hunt 1253)', () => {
  it('repeated changed rescans keep only the latest page content', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>();
    const scanner = makeScanner(site);
    const body = (v: number) => `Version ${v} ` + 'quality products honest pricing fast delivery '.repeat(1000);
    for (let v = 1; v <= 5; v++) {
      site.set('https://acme.test/', page('Acme', body(v)));
      const done = await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
      expect(done.status).toBe('completed');
    }
    const latestChars = body(5).length + 200; // title/h1/link slack
    expect(storedContentChars(tenant)).toBeLessThan(latestChars);
    const latest = pageRepo.listLatestByTenant(tenant);
    expect(latest).toHaveLength(1);
    expect(latest[0].content).toContain('Version 5');
    expect(latest[0].contentHash).toBeTruthy();
  });

  it('deleted page content is dropped, not retained forever', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>([
      ['https://acme.test/', page('Acme', 'home page body text here', ['/gone'])],
      ['https://acme.test/gone', page('Gone', 'secret old offer '.repeat(500))],
    ]);
    const scanner = makeScanner(site);
    await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(storedContentChars(tenant)).toBeGreaterThan(5000);

    site.set('https://acme.test/', page('Acme', 'home page body text here'));
    site.delete('https://acme.test/gone');
    const done = await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(done.pagesDeleted).toBe(1);
    const gone = pageRepo.listLatestByTenant(tenant).find((p) => p.url.endsWith('/gone'))!;
    expect(gone.status).toBe('deleted');
    expect(gone.content).toBeUndefined();
    expect(storedContentChars(tenant)).toBeLessThan(1000);
  });

  it('unchanged rescan still detects unchanged and chunks survive pruning', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>([
      ['https://acme.test/', page('Acme', 'stable catalogue text '.repeat(200))],
    ]);
    const scanner = makeScanner(site);
    await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
    const chunksBefore = chunkRepo.countByTenant(tenant);
    expect(chunksBefore).toBeGreaterThan(0);
    const done = await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(done.pagesUnchanged).toBe(1);
    expect(chunkRepo.countByTenant(tenant)).toBe(chunksBefore);
    expect(pageRepo.listLatestByTenant(tenant)[0].content).toContain('stable catalogue');
  });

  it('stored title is capped (hostile multi-KB <title>)', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>([
      ['https://acme.test/', page('T'.repeat(5000), 'normal body text for the page')],
    ]);
    const scanner = makeScanner(site);
    await waitForScan(scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1 }).id);
    const latest = pageRepo.listLatestByTenant(tenant)[0];
    expect((latest.title || '').length).toBeLessThanOrEqual(1000);
  });

  it('pruning one tenant never touches another tenant with the same URL', async () => {
    const a = createTenant();
    const b = createTenant();
    const site = new Map<string, string>([
      ['https://acme.test/', page('Acme', 'shared url body '.repeat(300))],
    ]);
    const scanner = makeScanner(site);
    await waitForScan(scanner.startScan(a, 'https://acme.test/', { maxDepth: 1 }).id);
    await waitForScan(scanner.startScan(b, 'https://acme.test/', { maxDepth: 1 }).id);
    site.set('https://acme.test/', page('Acme', 'changed body '.repeat(300)));
    await waitForScan(scanner.startScan(a, 'https://acme.test/', { maxDepth: 1 }).id);
    expect(pageRepo.listLatestByTenant(b)[0].content).toContain('shared url body');
    expect(storedContentChars(b)).toBeGreaterThan(3000);
  });

  it('listLatestByTenant returns one row per URL even on created_at ties', () => {
    const tenant = createTenant();
    const scan = scanRepo.create({
      tenantId: tenant, rootUrl: 'https://acme.test/', crawlMode: 'discover',
      schedule: 'manual', maxDepth: 1, pageLimit: 50,
    });
    const first = pageRepo.create({
      scanId: scan.id, tenantId: tenant, url: 'https://acme.test/',
      title: 'Old', content: 'old content', contentHash: 'h1', status: 'added',
    });
    const second = pageRepo.create({
      scanId: scan.id, tenantId: tenant, url: 'https://acme.test/',
      title: 'New', content: 'new content', contentHash: 'h2', status: 'updated',
    });
    // create() keeps created_at strictly monotonic per tenant+URL,
    // so rapid rescans never tie and the newest row is latest.
    expect(Date.parse(second.createdAt)).toBeGreaterThan(Date.parse(first.createdAt));
    let latest = pageRepo.listLatestByTenant(tenant);
    expect(latest).toHaveLength(1);
    expect(latest[0].id).toBe(second.id);
    // Legacy rows already tied on created_at still yield exactly one.
    db.prepare('UPDATE scanned_pages SET created_at = ? WHERE tenant_id = ?')
      .run(first.createdAt, tenant);
    latest = pageRepo.listLatestByTenant(tenant);
    expect(latest).toHaveLength(1);
  });
});
