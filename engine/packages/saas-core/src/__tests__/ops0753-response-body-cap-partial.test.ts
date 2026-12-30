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

// Ops hunt 0753: the per-response body cap (5MB page / 2MB sitemap)
// and a mid-body stream error both produced a silently sliced page.
// fetchHtmlDetailed returned the head with no truncation flag, so
// crawlDetailed left truncated=false, the page diffed 'updated', sync
// replaced its previous chunks with head-only chunks (tail facts and
// tail links purged), the sliced hash advanced the baseline so the
// loss never healed, and the scan completed with no warning — the
// fetch-layer twin of ops0453's text-budget slice. A partially read
// body proves nothing about the unread tail: keep previous chunks,
// do not advance the baseline, warn, and block the sweep.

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

type BigMode = 'small' | 'over-cap' | 'stream-error' | 'small-v2';

function makeScanner(big: BigMode) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const path = new URL(url).pathname;
    if (path === '/products.json' || path.includes('sitemap')) return resp(404, '');
    if (path === '/big') {
      if (big === 'small') return resp(200, htmlPage('Big', `${FILLER} TAILFACT0753 returns within 45 days.`));
      if (big === 'small-v2') return resp(200, htmlPage('Big', `${FILLER} NEWFACT0753 ships within 2 days.`));
      if (big === 'over-cap') {
        // >5MB of body before the tail fact: the cap slices it off.
        const huge = 'lorem ipsum dolor sit amet consectetur adipiscing elit '.repeat(110_000);
        return resp(200, htmlPage('Big', `NEWHEAD0753 ${huge} TAILFACT0753 returns within 45 days.`));
      }
      // stream-error: head arrives, then the connection dies mid-body.
      const head = new TextEncoder().encode(
        htmlPage('Big', `NEWHEAD0753 ${FILLER}`),
      );
      let reads = 0;
      return {
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => '',
        body: {
          getReader: () => ({
            read: async () => {
              reads += 1;
              if (reads === 1) return { done: false, value: head };
              throw new Error('connection reset mid-body');
            },
            cancel: async () => undefined,
          }),
        },
      } as any;
    }
    if (path === '/' || INFO.includes(path)) {
      return resp(200, htmlPage(path === '/' ? 'Home' : path.slice(1), FILLER,
        path === '/' ? ['/big', ...INFO] : []));
    }
    return resp(404, '');
  }) as any;
  return new WebsiteScannerService(
    { scanRepo, pageRepo, kbRepo, docRepo, chunkRepo } as any,
    { fetchImpl, allowPrivateHosts: true, concurrency: 1,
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
  const user = userRepo.create({ email: `ops0753-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops0753 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, origin: string, big: BigMode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(big).startScan(tenant, `${origin}/`, { maxDepth: 2, pageLimit: 20 }).id);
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

describe('ops0753 partially read response body must not purge tail knowledge', () => {
  it('page over the 5MB body cap keeps previous chunks, warns, then heals', async () => {
    const tenant = newTenant();
    const origin = 'https://bodycap0753.test';
    const first = await scan(tenant, origin, 'small');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT0753');

    const second = await scan(tenant, origin, 'over-cap');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT0753');
    expect(second.lastError || '').toMatch(/size limit|in part|partial/i);
    expect(second.pagesDeleted ?? 0).toBe(0);

    // Baseline never advanced past the sliced read: a later complete
    // read still diffs 'updated' and replaces the page wholesale.
    const third = await scan(tenant, origin, 'small-v2');
    expect(third.status).toBe('completed');
    expect(chunkText(tenant)).toContain('NEWFACT0753');
    expect(chunkText(tenant)).not.toContain('TAILFACT0753');
  }, 30_000);

  it('mid-body stream error keeps previous chunks and warns', async () => {
    const tenant = newTenant();
    const origin = 'https://streamerr0753.test';
    const first = await scan(tenant, origin, 'small');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT0753');

    const second = await scan(tenant, origin, 'stream-error');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT0753');
    expect(second.lastError || '').toMatch(/size limit|in part|partial/i);
  });

  it('guard: ordinary complete rescan stays silent', async () => {
    const tenant = newTenant();
    const origin = 'https://guard0753.test';
    const first = await scan(tenant, origin, 'small');
    expect(first.status).toBe('completed');

    const second = await scan(tenant, origin, 'small');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('TAILFACT0753');
    expect(second.lastError || '').not.toMatch(/size limit|in part|partial/i);
  });
});
