import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import { WebsiteScannerService, extractLinks } from '../services/website-scanner';
import { WebsiteScan } from '../types';

// Ops hunt 1453: link extraction ignored <base href>, the residual
// named in hunt-1353-ops. Browsers resolve every relative URL on a
// page against the first <base href>, so a page served at /guides
// with <base href="/help/"> linking "shipping" points a visitor at
// /help/shipping. The scanner resolved it against /guides instead,
// queued /shipping (404, proven gone), and on rescan the still-live,
// still-linked /help/shipping was absent, diffed 'deleted' and swept
// with no warning (silent-absence class ops0853-1353, new mechanism:
// document base URL). The <base> href itself was also queued as if
// it were a link. A foreign/downgrade base must never pull relative
// links off the scanned site: it is ignored, links resolve against
// the page as before.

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

// 'direct': home links /help/shipping directly. /help/ itself 404s
//   (virtual section dir, no index) so the queued-as-link base href
//   cannot accidentally rescue the child on the unfixed code.
// 'base': home links /guides; that page carries <base href="/help/">
//   and links "shipping" relatively (== /help/shipping in a browser).
type Mode = 'direct' | 'base';

function htmlPage(title: string, body: string, links: string[] = [], head = ''): string {
  const anchors = links.map((l) => `<a href="${l}">link</a>`).join('');
  return `<html><head><title>${title}</title>${head}</head><body><h1>${title}</h1><p>${body}</p>${anchors}</body></html>`;
}

function makeScanner(mode: Mode) {
  const resp = (status: number, body: string, type = 'text/html') => ({
    ok: status < 400, status,
    headers: new Headers({ 'content-type': type }),
    text: async () => body,
  } as any);
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    fetched.push(url);
    const path = new URL(url).pathname;
    if (path === '/products.json') return resp(404, '');
    if (path.endsWith('sitemap.xml')) return resp(404, '');
    if (path === '/') {
      const section = mode === 'direct' ? '/help/shipping' : '/guides';
      return resp(200, htmlPage('Home', FILLER, [...INFO, section]));
    }
    if (path === '/guides') {
      return resp(200, htmlPage('Guides', FILLER, ['shipping'], '<base href="/help/">'));
    }
    if (path === '/help/shipping') {
      return resp(200, htmlPage('Shipping', `${FILLER} BASEFACT delivery takes three business days.`));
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
  const user = userRepo.create({ email: `ops1453-${counter}@test.com`, password: 'password123', name: 'Owner' });
  return tenantRepo.create({ name: `Ops1453 ${counter}`, ownerId: user.id }).id;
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

describe('ops1453 <base href> document base URL', () => {
  it('site switching to a <base href> section page does not purge the relatively-linked child', async () => {
    const tenant = newTenant();
    const apex = 'https://base1453.test';
    const first = await scan(tenant, apex, 'direct');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('BASEFACT');

    const second = await scan(tenant, apex, 'base');
    expect(second.status).toBe('completed');
    expect(chunkText(tenant)).toContain('BASEFACT');
  });

  it('first scan via <base href> fetches the browser-resolved child, never the page-relative one', async () => {
    const tenant = newTenant();
    const first = await scan(tenant, 'https://basefirst1453.test', 'base');
    expect(first.status).toBe('completed');
    expect(chunkText(tenant)).toContain('BASEFACT');
    expect(fetched.some((u) => new URL(u).pathname === '/help/shipping')).toBe(true);
    expect(fetched.some((u) => new URL(u).pathname === '/shipping')).toBe(false);
  });

  it('extractLinks resolves against the first same-site base and does not queue the base itself', () => {
    const html = '<html><head><base href="/help/"><base href="/other/"></head>'
      + '<body><a href="shipping">s</a><a href="/about">a</a></body></html>';
    expect(extractLinks(html, 'https://unit1453.test/guides')).toEqual([
      'https://unit1453.test/help/shipping',
      'https://unit1453.test/about',
    ]);
  });

  it('foreign or downgrade base is ignored, never pulls links off-site (guard)', () => {
    const foreign = '<base href="https://other1453.test/help/"><a href="shipping">s</a>';
    expect(extractLinks(foreign, 'https://unit1453.test/guides')).toEqual([
      'https://unit1453.test/shipping',
    ]);
    const downgrade = '<base href="http://unit1453.test/help/"><a href="shipping">s</a>';
    expect(extractLinks(downgrade, 'https://unit1453.test/guides')).toEqual([
      'https://unit1453.test/shipping',
    ]);
  });

  it('www/apex base is same-site; malformed base falls back to the page (guard)', () => {
    const www = '<base href="https://www.unit1453.test/help/"><a href="shipping">s</a>';
    expect(extractLinks(www, 'https://unit1453.test/guides')).toEqual([
      'https://www.unit1453.test/help/shipping',
    ]);
    const bad = '<base href="http://[::1"><a href="shipping">s</a>';
    expect(extractLinks(bad, 'https://unit1453.test/guides')).toEqual([
      'https://unit1453.test/shipping',
    ]);
  });
});
