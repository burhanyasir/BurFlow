import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import { WebsiteScannerService } from '../services/website-scanner';
import { assertPublicUrl, resolvePublicUrl, SsrfBlockedError } from '../services/ssrf-guard';

// Ops hunt 0953: visibility for a wedged scan landed 0832, but the
// awaits OUTSIDE the crawl deadline were still unbounded, so a wedge
// held the sequential due-scan tick (and the per-tenant lock / global
// slot) until restart:
//  - DNS resolution in resolvePublicUrl: fetchHtmlDetailed arms its
//    hop timer only AFTER assertPublicUrl, and fetchPublicUrl checks
//    the abort signal only after resolving — a hung resolver wedges
//    the scan past every deadline.
//  - Embedding batches in syncKnowledgeBase: up to 8000 chunks / 64 =
//    125 sequential batches, each provider call bounded at 30s, with
//    NO total budget and NO cancel check between batches — a dead
//    provider (or a cancelled scan) keeps embedding for ~1h, blocking
//    the owner's replacement scan behind the tenant lock.
//  - Brand extraction: best-effort catch, but a hung LLM call is not
//    an exception — it wedges completion forever.
//  - Cancel during sync/brand was overwritten by markCompleted
//    (success path never re-checked), resurrecting a cancelled scan
//    as completed + rescheduled.
// Fix bounds each await without touching the crawl deadline or lease:
// DNS fails closed, embed tail degrades to keyword-only with a
// warning (chunks still written), brand is skipped, cancel wins.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let tenantCounter = 0;

function createTenant(): string {
  tenantCounter += 1;
  const user = userRepo.create({ email: `ops0953-${tenantCounter}@test.com`, password: 'password123', name: 'Ops Owner' });
  return tenantRepo.create({ name: `Ops Tenant ${tenantCounter}`, ownerId: user.id }).id;
}

const LONG = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);
const never = () => new Promise<never>(() => { /* wedged */ });

/** Fail fast (not hang) on the unfixed base. */
async function settlesWithin<T>(p: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms)),
  ]);
}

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

function makeScanner(options: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) {
  const site = new Map<string, string>([
    ['https://shop.test/', `<html><head><title>Shop</title></head><body><h1>Shop</h1><p>${LONG}</p></body></html>`],
  ]);
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo, ...deps } as any,
    { fetchImpl: fetchFromSite(site), allowPrivateHosts: true, dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }], ...options } as any,
  );
}

/** Pages yielding >64 chunks (multiple embed batches). */
function manyChunkPages() {
  const text = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor. '.repeat(4000);
  const pages = [{ url: 'https://huge.test/a', title: 'A', text, depth: 1 }];
  const status = new Map<string, 'added'>([[pages[0].url, 'added']]);
  return { pages, status: status as any };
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

describe('ops 0953 DNS resolution bound', () => {
  it('hung resolver fails closed instead of wedging the scan', async () => {
    const started = Date.now();
    await expect(settlesWithin(assertPublicUrl('https://slow-dns.test/', {
      lookupImpl: never as any, dnsTimeoutMs: 50,
    } as any))).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('slow-but-within-budget public resolution still passes', async () => {
    const lookupImpl = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return [{ address: '93.184.216.34', family: 4 }];
    };
    const url = await settlesWithin(assertPublicUrl('https://example.com/page', {
      lookupImpl, dnsTimeoutMs: 2000,
    } as any));
    expect(url.hostname).toBe('example.com');
  });

  it('private answer arriving after the budget is never used (fail closed, not fail open)', async () => {
    const lookupImpl = async () => {
      await new Promise((r) => setTimeout(r, 200));
      return [{ address: '93.184.216.34', family: 4 }];
    };
    await expect(settlesWithin(assertPublicUrl('https://late.test/', {
      lookupImpl, dnsTimeoutMs: 50,
    } as any))).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('allowPrivateHosts dev path also bounds the lookup (falls back, no wedge)', async () => {
    const resolved = await settlesWithin(resolvePublicUrl('https://dev.test/', {
      allowPrivateHosts: true, lookupImpl: never as any, dnsTimeoutMs: 50,
    } as any));
    expect(resolved.addresses).toEqual([]);
  });
});

describe('ops 0953 hung DNS inside a crawl', () => {
  it('scan settles at its deadline instead of wedging on the resolver', async () => {
    const tenant = createTenant();
    const scanner = makeScanner({
      scanDeadlineMs: 200, timeoutMs: 5000, dnsLookupImpl: never,
    });
    const started = Date.now();
    const scan = scanner.startScan(tenant, 'https://shop.test/', { maxDepth: 1, pageLimit: 5 });
    const done = await settlesWithin(scanner.runScan(scan.id), 4000);
    expect(Date.now() - started).toBeLessThan(3000);
    // No page could be validated/fetched, so an honest failure —
    // the point is it settles and frees the tick/lock/slot.
    expect(done.status).toBe('failed');
  });
});

describe('ops 0953 embedding budget + cancellation', () => {
  it('one hung embed batch cannot wedge sync: chunks written keyword-only with warning', async () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://huge.test/', crawlMode: 'discover', schedule: 'manual' });
    const scanner = makeScanner({ embedBudgetMs: 60 }, { embedTexts: never });
    const { pages, status } = manyChunkPages();
    const result = await settlesWithin(scanner.syncKnowledgeBase(scan, pages, status));
    expect(result.chunksWritten).toBeGreaterThan(64);
    expect(chunkRepo.countByTenant(tenant)).toBe(result.chunksWritten);
    expect(result.warning).toContain('Embedding');
  });

  it('total embed budget stops later batches; every chunk still indexed', async () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://huge.test/', crawlMode: 'discover', schedule: 'manual' });
    let batches = 0;
    const scanner = makeScanner({ embedBudgetMs: 70 }, {
      embedTexts: async (texts: string[]) => {
        batches += 1;
        await new Promise((r) => setTimeout(r, 40));
        return texts.map(() => [0.1, 0.2]);
      },
    });
    const { pages, status } = manyChunkPages();
    const result = await settlesWithin(scanner.syncKnowledgeBase(scan, pages, status));
    expect(result.chunksWritten).toBeGreaterThan(128);
    expect(chunkRepo.countByTenant(tenant)).toBe(result.chunksWritten);
    // Budget 70ms / 40ms per batch: at most 2 batches may start.
    expect(batches).toBeLessThanOrEqual(2);
    expect(result.warning).toContain('Embedding');
  });

  it('cancel between batches stops embedding immediately', async () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://huge.test/', crawlMode: 'discover', schedule: 'manual' });
    scanRepo.markRunning(scan.id);
    let batches = 0;
    const scanner = makeScanner({}, {
      embedTexts: async (texts: string[]) => {
        batches += 1;
        scanRepo.cancelRunning(tenant);
        return texts.map(() => [0.1, 0.2]);
      },
    });
    const { pages, status } = manyChunkPages();
    const result = await settlesWithin(scanner.syncKnowledgeBase(scan, pages, status));
    expect(batches).toBe(1);
    expect(result.chunksWritten).toBeGreaterThan(64);
  });

  it('legit fast embedding embeds every batch with no warning', async () => {
    const tenant = createTenant();
    const scan = scanRepo.create({ tenantId: tenant, rootUrl: 'https://huge.test/', crawlMode: 'discover', schedule: 'manual' });
    let embedded = 0;
    const scanner = makeScanner({}, {
      embedTexts: async (texts: string[]) => {
        embedded += texts.length;
        return texts.map(() => [0.1, 0.2]);
      },
    });
    const { pages, status } = manyChunkPages();
    const result = await settlesWithin(scanner.syncKnowledgeBase(scan, pages, status));
    expect(embedded).toBe(result.chunksWritten);
    expect(result.warning).toBeUndefined();
    const row = (db as any).prepare(
      'SELECT COUNT(*) AS c FROM kb_chunks WHERE tenant_id = ? AND embedding IS NOT NULL',
    ).get(tenant);
    expect(row.c).toBe(result.chunksWritten);
  });
});

describe('ops 0953 brand bound + cancel wins over completion', () => {
  it('hung brand extraction is skipped, scan still completes', async () => {
    const tenant = createTenant();
    const scanner = makeScanner({ brandTimeoutMs: 60 }, {
      brandExtractor: { extract: never },
    });
    const scan = scanner.startScan(tenant, 'https://shop.test/', { maxDepth: 1, pageLimit: 5 });
    const done = await settlesWithin(scanner.runScan(scan.id));
    expect(done.status).toBe('completed');
    expect(done.pagesScanned).toBeGreaterThan(0);
  });

  it('cancel during embedding is not overwritten as completed/rescheduled', async () => {
    const tenant = createTenant();
    let scanner: WebsiteScannerService;
    scanner = makeScanner({}, {
      embedTexts: async (texts: string[]) => {
        scanRepo.cancelRunning(tenant);
        return texts.map(() => [0.1, 0.2]);
      },
    });
    const scan = scanner.startScan(tenant, 'https://shop.test/', { maxDepth: 1, pageLimit: 5, schedule: 'daily' });
    const done = await settlesWithin(scanner.runScan(scan.id));
    expect(done.status).toBe('cancelled');
    expect(scanRepo.findById(scan.id)!.status).toBe('cancelled');
  });
});
