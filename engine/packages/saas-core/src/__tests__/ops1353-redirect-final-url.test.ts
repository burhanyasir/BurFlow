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

// Ops hunt 1353: a redirected page was stored under the requested
// (alias) URL and its relative links were resolved against that
// alias, not the final URL the content actually came from. A
// section move (/guides 301 -> /help/) whose landing page links
// relatively ("shipping") therefore queued /shipping (404, proven
// gone) instead of /help/shipping: on a rescan the previously
// crawled /help/shipping was absent, diffed 'deleted' and swept
// with no warning, even though it is still live and still linked
// (silent-absence class ops0853-1253, new mechanism: redirect
// identity). The same alias identity also stored one page twice
// when both the alias and the final URL were linked.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let counter = 0;
let fetched: string[] = [];

const FILLER = 'We sell quality products with honest pricing and fast delivery for every customer. '.repeat(4);
const INFO = ['/about', '/faq', '/shipping-info', '/returns', '/contact', '/sizing'];

// 'direct': home links /help/ directly (baseline scan).
// 'redirect': home links /guides, which 301s to /help/; the landing
//   page links "shipping" relatively (== /help/shipping).
// 'root-redirect': / 301s to /en/, which links "about" relatively.
// 'foreign-redirect': /guides 301s to a foreign host (guard).
type Mode = 'direct' | 'redirect' | 'root-redirect' | 'foreign-redirect';

function htmlPage(title: string, body: string, links: string[] = []): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function makeScanner(mode: Mode) {
  const resp = (status: number, body: string, type = 'text/html', location?: string) => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type, ...(location ? { location } : {}) }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    fetched.push(url);
    const path = new URL(url).pathname;
    if (path === '/products.json') return resp(404, '');
    if (path.endsWith('sitemap.xml')) return resp(404, '');
    if (path === '/') {
      if (mode === 'root-redirect') return resp(301, '', 'text/html', '/en/');
      const section = mode === 'direct' ? '/help/' : '/guides';
      return resp(200, htmlPage('Home', FILLER, [...INFO, section]));
    }
    if (path === '/guides') {
      if (mode === 'foreign-redirect') return resp(301, '', 'text/html', 'https://other1353.test/help/');
      return resp(301, '', 'text/html', '/help/');
    }
    if (path === '/help/') return resp(200, htmlPage('Help', FILLER, ['shipping']));
    if (path === '/help/shipping') {
      return resp(200, htmlPage('Shipping', `${FILLER} REDIRFACT delivery takes three business days.`));
    }
    if (path === '/en/') return resp(200, htmlPage('Home EN', FILLER, ['about', ...INFO]));
    if (path === '/en/about') {
      return resp(200, htmlPage('About EN', `${FILLER} ROOTFACT family owned since twenty ten.`));
    }
    if (INFO.includes(path)) return resp(200, htmlPage(path.slice(1), FILLER));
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
  const user = userRepo.create({ email: `ops1353-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1353 ${counter}`, ownerId: user.id }).id;
}

async function scan(tenant: string, apex: string, mode: Mode): Promise<WebsiteScan> {
  return waitForScan(makeScanner(mode).startScan(tenant, `${apex}/`, { maxDepth: 3, pageLimit: 50 }).id);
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
  fetched = [];
});

describe('ops1353 redirected pages keep their final URL identity', () => {
  it('section move behind a redirect does not purge the relatively-linked child', async () => {
    const tenant = newTenant();
    const apex = 'https://move1353.test';
    const first = await scan(tenant, apex, 'direct');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('REDIRFACT');

    const second = await scan(tenant, apex, 'redirect');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('REDIRFACT');
  });

  it('first scan via a redirect stores the final URL and resolves relative links against it', async () => {
    const tenant = newTenant();
    const apex = 'https://alias1353.test';
    const first = await scan(tenant, apex, 'redirect');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('REDIRFACT');
    expect(fetched.some((u) => new URL(u).pathname === '/help/shipping')).toBe(true);
    expect(fetched.some((u) => new URL(u).pathname === '/shipping')).toBe(false);
    const urls = pageRepo.listLatestByTenant(tenant)
      .filter((p) => p.status !== 'deleted').map((p) => p.url);
    expect(urls).toContain(`${apex}/help/`);
    expect(urls).not.toContain(`${apex}/guides`);
  });

  it('root redirect to a locale path resolves relative links against the locale path', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://locale1353.test', 'root-redirect');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('ROOTFACT');
  });

  it('foreign-host redirect target is still never fetched or ingested', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://guard1353.test', 'foreign-redirect');
    expect(first.status).toBe('completed');
    expect(fetched.some((u) => u.includes('other1353.test'))).toBe(false);
    expect(chunkText(tenant)).not.toContain('REDIRFACT');
  });
});
