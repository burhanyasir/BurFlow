import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import {
  WebsiteScannerService, extractLinks, CrawlQueue,
  MAX_LINKS_PER_PAGE, MAX_CHUNKS_PER_PAGE,
} from '../services/website-scanner';
import { WebsiteScan } from '../types';

// Regression tests for scanner hunt 2026-12-20: P1-1 (failed rescan
// retry loop), P1-2 (unbounded links/queue + quadratic sort),
// P1-3 (no total scan budget / concurrency), P2-2 (child sitemap
// cross-origin fetch), P2-5 (status payload content).

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let tenantCounter = 0;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;

function createTenant(): string {
  tenantCounter += 1;
  const user = userRepo.create({ email: `p1-${tenantCounter}@test.com`, password: 'password123', name: 'P1 Owner' });
  return tenantRepo.create({ name: `P1 Tenant ${tenantCounter}`, ownerId: user.id }).id;
}

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}
const LONG = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);

function fetchFromSite(site: Map<string, string>, opts: { delayMs?: number; fetched?: string[] } = {}): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    opts.fetched?.push(url);
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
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

function makeScanner(fetchImpl: typeof fetch, options: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) {
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo, ...deps } as any,
    // Fast injected resolver (ops 0953): the default did a REAL DNS
    // lookup for *.test hosts on every fetch, eating the 120ms scan
    // deadline in the truncation test — the recurring flake.
    { fetchImpl, allowPrivateHosts: true, dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }], ...options } as any,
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

describe('P1-1 failed scheduled rescan backoff', () => {
  it('markFailed advances next_scan_at by backoff for daily/weekly and clears manual', () => {
    const tenant = createTenant();
    const past = new Date(Date.now() - 60_000).toISOString();
    const daily = scanRepo.create({ tenantId: tenant, rootUrl: 'https://a.test/', crawlMode: 'discover', schedule: 'daily', nextScanAt: past });
    const weekly = scanRepo.create({ tenantId: tenant, rootUrl: 'https://b.test/', crawlMode: 'discover', schedule: 'weekly', nextScanAt: past });
    const manual = scanRepo.create({ tenantId: tenant, rootUrl: 'https://c.test/', crawlMode: 'discover', schedule: 'manual', nextScanAt: past });
    const before = Date.now();
    scanRepo.markFailed(daily.id, 'down');
    scanRepo.markFailed(weekly.id, 'down');
    scanRepo.markFailed(manual.id, 'down');
    const dailyNext = new Date(scanRepo.findById(daily.id)!.nextScanAt!).getTime();
    const weeklyNext = new Date(scanRepo.findById(weekly.id)!.nextScanAt!).getTime();
    expect(dailyNext).toBeGreaterThan(before + 5 * 60 * 60 * 1000);
    expect(dailyNext).toBeLessThan(before + 7 * 60 * 60 * 1000);
    expect(weeklyNext).toBeGreaterThan(before + 23 * 60 * 60 * 1000);
    expect(scanRepo.findById(manual.id)!.nextScanAt).toBeUndefined();
    // None of them is due on the next 60s tick.
    expect(scanRepo.listDueScans(new Date().toISOString())).toEqual([]);
  });

  it('listDueScans is capped and oldest-first', () => {
    const tenant = createTenant();
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const due = new Date(Date.now() - (30 - i) * 60_000).toISOString();
      ids.push(scanRepo.create({
        tenantId: tenant, rootUrl: `https://s${i}.test/`, crawlMode: 'discover',
        schedule: 'daily', nextScanAt: due,
      }).id);
    }
    const due = scanRepo.listDueScans(new Date().toISOString());
    expect(due.length).toBe(20);
    expect(due.map((d) => d.id)).toEqual(ids.slice(0, 20));
    expect(scanRepo.listDueScans(new Date().toISOString(), 5).length).toBe(5);
  });

  it('a failing due scan is not re-crawled on the next tick', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const scanner = makeScanner(fetchFromSite(new Map(), { fetched })); // everything 404s
    const scan = scanRepo.create({
      tenantId: tenant, rootUrl: 'https://down.test/', crawlMode: 'discover',
      schedule: 'daily', nextScanAt: new Date(Date.now() - 1000).toISOString(),
    });
    const first = await scanner.processDueScans();
    expect(first).toHaveLength(1);
    expect(first[0].status).toBe('failed');
    const fetchedAfterFirst = fetched.length;
    expect(fetchedAfterFirst).toBeGreaterThan(0);
    const second = await scanner.processDueScans();
    expect(second).toEqual([]);
    expect(fetched.length).toBe(fetchedAfterFirst);
    expect(scanRepo.findById(scan.id)!.nextScanAt).toBeTruthy();
  });
});

describe('P1-2 link/queue caps and heap', () => {
  it('extractLinks caps, dedupes and decodes &amp;', () => {
    const links = Array.from({ length: 5000 }, (_, i) => `/p${i}`).join(' ');
    const html = links.split(' ').map((l) => `<a href="${l}">x</a>`).join('')
      + '<a href="/p0">dup</a><a href="/search?a=1&amp;b=2">q</a>';
    const out = extractLinks(html, 'https://acme.test/');
    expect(out.length).toBe(MAX_LINKS_PER_PAGE);
    expect(new Set(out).size).toBe(out.length);
    const small = extractLinks('<a href="/search?a=1&amp;b=2">q</a>', 'https://acme.test/');
    expect(small).toEqual(['https://acme.test/search?a=1&b=2']);
  });

  it('CrawlQueue pops by priority, then depth, then insertion order', () => {
    const q = new CrawlQueue();
    q.push('low', 1, 10);
    q.push('high-deep', 3, 80);
    q.push('high-shallow', 1, 80);
    q.push('mid', 1, 40);
    q.push('high-shallow-2', 1, 80);
    const order: string[] = [];
    let item;
    while ((item = q.pop())) order.push(item.url);
    expect(order).toEqual(['high-shallow', 'high-shallow-2', 'high-deep', 'mid', 'low']);
    // Large queue stays ordered (heap, not sort-per-batch).
    const big = new CrawlQueue();
    for (let i = 0; i < 10000; i++) big.push(`u${i}`, 1, (i * 7919) % 1000);
    let prev = Infinity;
    while ((item = big.pop())) {
      expect(item.priority).toBeLessThanOrEqual(prev);
      prev = item.priority;
    }
  });

  it('link-farm homepage cannot grow seen/queue past the cap', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const links = Array.from({ length: 5000 }, (_, i) => `/farm${i}`);
    const site = new Map<string, string>([
      ['https://farm.test/', htmlPage('Farm', LONG, links)],
    ]);
    for (let i = 0; i < 60; i++) site.set(`https://farm.test/farm${i}`, htmlPage(`F${i}`, LONG));
    const scanner = makeScanner(fetchFromSite(site, { fetched }));
    const scan = scanner.startScan(tenant, 'https://farm.test/', { maxDepth: 2, pageLimit: 10 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(done.pagesScanned).toBeLessThanOrEqual(10);
    // seen cap = 5 x pageLimit = 50 discovered max.
    expect(done.pagesDiscovered).toBeLessThanOrEqual(50);
    expect(fetched.filter((u) => /\/farm\d+$/.test(u)).length).toBeLessThanOrEqual(12);
  });
});

describe('P1-3 total scan budgets', () => {
  it('deadline truncates the crawl with an honest warning', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>();
    const links = Array.from({ length: 40 }, (_, i) => `/p${i}`);
    site.set('https://slow.test/', htmlPage('Slow', LONG, links));
    for (let i = 0; i < 40; i++) site.set(`https://slow.test/p${i}`, htmlPage(`P${i}`, LONG));
    // Ops 0953 flake root: 120ms budget = 3 sitemap probes (90ms) +
    // homepage (30ms) with ZERO margin — any scheduler/DB overhead
    // pushed the homepage past the deadline, 0 pages, honest
    // 'failed' instead of truncated 'completed'. 400ms keeps the
    // same assertion shape (40 pages x 30ms can never finish) with
    // headroom on both sides.
    const scanner = makeScanner(fetchFromSite(site, { delayMs: 30 }), {
      scanDeadlineMs: 400, concurrency: 1, timeoutMs: 5000,
    });
    const scan = scanner.startScan(tenant, 'https://slow.test/', { maxDepth: 2, pageLimit: 40 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(done.pagesScanned).toBeGreaterThan(0);
    expect(done.pagesScanned).toBeLessThan(40);
    expect(done.lastError).toContain('time budget');
  });

  it('total text cap truncates with a warning', async () => {
    const tenant = createTenant();
    const site = new Map<string, string>([
      ['https://big.test/', htmlPage('Big', 'word '.repeat(2000), ['/a', '/b'])],
      ['https://big.test/a', htmlPage('A', 'word '.repeat(2000))],
      ['https://big.test/b', htmlPage('B', 'word '.repeat(2000))],
    ]);
    const scanner = makeScanner(fetchFromSite(site), { maxTotalTextChars: 3000 });
    const scan = scanner.startScan(tenant, 'https://big.test/', { maxDepth: 2, pageLimit: 10 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(done.lastError).toContain('text budget');
  });

  it('chunk caps bound indexing and embedding batches', async () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://huge.test/', crawlMode: 'discover', schedule: 'manual' });
    const batchSizes: number[] = [];
    const scanner = makeScanner(fetchFromSite(new Map()), { maxTotalChunks: 300 }, {
      embedTexts: async (texts: string[]) => {
        batchSizes.push(texts.length);
        return texts.map(() => [0.1, 0.2]);
      },
    });
    const hugeText = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod. '.repeat(12000);
    const pages = [
      { url: 'https://huge.test/a', title: 'A', text: hugeText, depth: 1 },
      { url: 'https://huge.test/b', title: 'B', text: hugeText, depth: 1 },
    ];
    const status = new Map<string, 'added'>(pages.map((p) => [p.url, 'added']));
    const result = await scanner.syncKnowledgeBase(scan, pages, status as any);
    expect(result.chunksWritten).toBeLessThanOrEqual(300);
    expect(result.chunksWritten).toBeLessThanOrEqual(MAX_CHUNKS_PER_PAGE);
    expect(result.chunksTruncated).toBeGreaterThan(0);
    expect(result.warning).toContain('Indexing truncated');
    expect(batchSizes.length).toBeGreaterThan(1);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(64);
    expect(chunkRepo.countByTenant(tenant)).toBe(result.chunksWritten);
  });

  it('global semaphore caps concurrent scans; same tenant is single-flight', async () => {
    const site = new Map<string, string>([
      ['https://one.test/', htmlPage('One', LONG, ['/a'])],
      ['https://one.test/a', htmlPage('A', LONG)],
    ]);
    let inFlight = 0;
    let maxInFlight = 0;
    const base = fetchFromSite(site, { delayMs: 25 });
    const tracking = (async (input: any, init: any) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try { return await (base as any)(input, init); } finally { inFlight -= 1; }
    }) as any;
    const scanner = makeScanner(tracking, { maxConcurrentScans: 2, concurrency: 1 });

    // Four tenants at once: never more than 2 crawls fetching.
    const tenants = [createTenant(), createTenant(), createTenant(), createTenant()];
    const scans = tenants.map((t) => scanner.startScan(t, 'https://one.test/', { maxDepth: 1, pageLimit: 5 }));
    for (const s of scans) expect((await waitForScan(s.id)).status).toBe('completed');
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(maxInFlight).toBeGreaterThan(1);

    // Same tenant twice: serialized (max 1 fetch in flight).
    inFlight = 0; maxInFlight = 0;
    const tenant = createTenant();
    const first = scanner.startScan(tenant, 'https://one.test/', { maxDepth: 1, pageLimit: 5 });
    const second = scanner.startScan(tenant, 'https://one.test/', { maxDepth: 1, pageLimit: 5 });
    expect((await waitForScan(second.id)).status).toBe('completed');
    await waitForScan(first.id).catch(() => undefined);
    expect(maxInFlight).toBe(1);
  });
});

describe('P2-2 child sitemap origin check', () => {
  it('never fetches a cross-origin child sitemap; www child is allowed', async () => {
    const tenant = createTenant();
    const fetched: string[] = [];
    const site = new Map<string, string>([
      ['https://acme.test/', htmlPage('Acme', LONG)],
      ['https://acme.test/about', htmlPage('About', LONG)],
      ['https://acme.test/sitemap.xml',
        `<?xml version="1.0"?><sitemapindex>
           <sitemap><loc>https://evil.example.net/steal.xml</loc></sitemap>
           <sitemap><loc>https://www.acme.test/sitemap-pages.xml</loc></sitemap>
         </sitemapindex>`],
      ['https://www.acme.test/sitemap-pages.xml',
        `<?xml version="1.0"?><urlset><url><loc>https://acme.test/about</loc></url></urlset>`],
      ['https://evil.example.net/steal.xml',
        `<?xml version="1.0"?><urlset><url><loc>https://evil.example.net/x</loc></url></urlset>`],
    ]);
    const scanner = makeScanner(fetchFromSite(site, { fetched }));
    const scan = scanner.startScan(tenant, 'https://acme.test/', { maxDepth: 1, pageLimit: 10 });
    const done = await waitForScan(scan.id);
    expect(done.status).toBe('completed');
    expect(fetched).not.toContain('https://evil.example.net/steal.xml');
    expect(fetched).toContain('https://www.acme.test/sitemap-pages.xml');
  });
});

describe('P2-5 status metadata', () => {
  it('listMetadataByScan omits page content', () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://m.test/', crawlMode: 'discover', schedule: 'manual' });
    pageRepo.create({
      scanId: scan.id, tenantId: tenant, url: 'https://m.test/', title: 'M',
      content: 'x'.repeat(100000), contentHash: 'abc', status: 'added',
    });
    const pages = pageRepo.listMetadataByScan(scan.id);
    expect(pages).toHaveLength(1);
    expect(pages[0].url).toBe('https://m.test/');
    expect(pages[0].content).toBeUndefined();
  });
});
