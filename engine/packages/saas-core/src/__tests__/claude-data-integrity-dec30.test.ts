import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import { UserRepository, TenantRepository, WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository, KbDocumentRepository, KbChunkRepository } from '../db/repositories';
import { WebsiteScannerService, cleanHtml } from '../services/website-scanner';
import {
  parseSaleRecords, saleStatusAt, formatSalePolicyRecord,
  parseProductPriceRecords, dedupeProductPriceRecords, detectPriceConflicts,
  evaluateShrinkGuard, verifyRescanToken, lastSyncedAt,
} from '../services/kb-data-integrity';

describe('17 structured sale fields + active check at answer time', () => {
  it('parses starts/ends/timezone into structured instants', () => {
    const [rec] = parseSaleRecords(
      'Christmas Sale starts 20 Dec 2026 and sale ends 31 Dec 2026 11:59pm AEDT',
      { referenceDate: new Date('2026-12-29T00:00:00Z') },
    );
    expect(rec.timezone).toBe('AEDT');
    expect(rec.endsAt).toBe('2026-12-31T12:59:00.000Z'); // 23:59+11
    expect(rec.startsAt).toBe('2026-12-19T13:00:00.000Z'); // 20 Dec 00:00+11
    expect(saleStatusAt(rec, new Date('2026-12-29T00:00:00Z'))).toBe('active');
    expect(saleStatusAt(rec, new Date('2027-01-02T00:00:00Z'))).toBe('ended');
    expect(saleStatusAt(rec, new Date('2026-12-01T00:00:00Z'))).toBe('upcoming');
  });
  it('yearless end just passed reads ended, not next year', () => {
    const [rec] = parseSaleRecords('Sale policy: Christmas Sale ends 31 Dec 11:59pm AEDT',
      { referenceDate: new Date('2027-01-03T00:00:00Z') });
    expect(saleStatusAt(rec, new Date('2027-01-03T00:00:00Z'))).toBe('ended');
  });
  it('cleanHtml emits structured sale lines beside the sentence', () => {
    const out = cleanHtml('<html><body><div>Christmas Sale ends 31 Dec 2026 11:59pm AEDT</div><p>Vest A$59.95</p></body></html>');
    expect(out).toMatch(/Sale policy: Christmas Sale ends 31 Dec 2026/);
    expect(out).toMatch(/Sale ends at: 2026-12-31T23:59:00\+11:00/);
    expect(out).toMatch(/Sale timezone: AEDT/);
  });
  it('formatSalePolicyRecord keeps human sentence + fields', () => {
    const out = formatSalePolicyRecord('Christmas Sale ends 31 Dec 2026 11:59pm AEDT',
      new Date('2026-12-29T00:00:00Z'));
    expect(out).toMatch(/^Sale policy: Christmas Sale ends 31 Dec 2026 11:59pm AEDT\./m);
    expect(out).toMatch(/Sale ends at:/);
  });
});

describe('18/16 price conflict + one-row dedupe (fountain shape)', () => {
  const shopify = parseProductPriceRecords(
    'Product: Cat Water Fountain\nURL: https://store.test/products/fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
    'shopify');
  const whop = parseProductPriceRecords(
    'Product: Cat Water Fountain\nURL: https://whop.com/x/fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
    'whop');
  it('parses labelled records with source', () => {
    expect(shopify).toHaveLength(1);
    expect(shopify[0]).toMatchObject({ price: 79.95, currency: 'AUD', source: 'shopify', pack: 'single' });
    expect(whop[0].price).toBe(94.95);
  });
  it('conflict is surfaced to owner, no price silently chosen', () => {
    const conflicts = detectPriceConflicts([...shopify, ...whop]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].prices.map((p) => p.price).sort()).toEqual([79.95, 94.95]);
    const rows = dedupeProductPriceRecords([...shopify, ...whop]);
    expect(rows).toHaveLength(1); // one row per tenant+product+pack+currency
    expect(rows[0].conflict).toBe(true);
    expect(rows[0].price).toBeNull(); // unsettled until owner decides
  });
  it('agreeing duplicates collapse to one priced row; packs stay separate', () => {
    const vest = parseProductPriceRecords(
      'Product: Cooling Vest\nPrice: AUD 59.95\nVariant: Single | Price: AUD 59.95\nVariant: 2-Pack | Price: AUD 99.95', 'shopify');
    const vest2 = parseProductPriceRecords(
      'Product: Cooling Vest\nPrice: AUD 59.95\nVariant: Single | Price: AUD 59.95\nVariant: 2-Pack | Price: AUD 99.95', 'whop');
    const rows = dedupeProductPriceRecords([...vest, ...vest2]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.conflict && r.price !== null)).toBe(true);
    expect(rows.map((r) => r.pack).sort()).toEqual(['2-pack', 'single']);
  });
});

describe('20 shrink guard + 19 token/last-synced helpers', () => {
  it('blocks >50% record shrink, allows small/legit changes', () => {
    expect(evaluateShrinkGuard({ previous: 20, current: 3, kind: 'pages' }).blocked).toBe(true);
    expect(evaluateShrinkGuard({ previous: 20, current: 15, kind: 'pages' }).blocked).toBe(false);
    expect(evaluateShrinkGuard({ previous: 3, current: 1, kind: 'pages' }).blocked).toBe(false);
    expect(evaluateShrinkGuard({ previous: 8, current: 3, kind: 'products' }).blocked).toBe(true);
  });
  it('token verify is exact and disabled when unset/short', () => {
    expect(verifyRescanToken('abc', undefined)).toBe(false);
    expect(verifyRescanToken('short', 'short')).toBe(false);
    expect(verifyRescanToken('a'.repeat(32), 'a'.repeat(32))).toBe(true);
    expect(verifyRescanToken('b'.repeat(32), 'a'.repeat(32))).toBe(false);
  });
  it('lastSyncedAt is latest completed scan only', () => {
    expect(lastSyncedAt([
      { status: 'completed', completedAt: '2026-12-20T00:00:00Z' },
      { status: 'failed', completedAt: '2026-12-29T00:00:00Z' },
      { status: 'completed', completedAt: '2026-12-28T00:00:00Z' },
    ] as any)).toBe('2026-12-28T00:00:00Z');
    expect(lastSyncedAt([] as any)).toBeNull();
  });
});

describe('17/20 scanner wiring: shortened/removed sale purge + shrink keep-old', () => {
  let db: Database.Database; let tenantId: string;
  let site: Map<string, string>; let scanner: WebsiteScannerService; let scanRepo: WebsiteScanRepository;
  const fetchImpl = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    const html = site.get(url);
    return { ok: !!html, status: html ? 200 : 404, headers: new Headers({ 'content-type': 'text/html' }), text: async () => html || '' } as any;
  }) as any;
  async function wait(id: string) {
    for (let i = 0; i < 300; i++) {
      const s = scanRepo.findById(id)!;
      if (s.status === 'completed' || s.status === 'failed') return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timeout');
  }
  const chunks = () => (db as any).prepare('SELECT content FROM kb_chunks WHERE tenant_id=?')
    .all(tenantId).map((r: any) => r.content).join('\n');
  beforeEach(() => {
    db = createDatabase(':memory:');
    const u = new UserRepository(db).create({ email: 'd@test.com', password: 'password123', name: 'O' });
    tenantId = new TenantRepository(db).create({ name: 'S', ownerId: u.id }).id;
    scanRepo = new WebsiteScanRepository(db);
    scanner = new WebsiteScannerService({
      scanRepo, pageRepo: new ScannedPageRepository(db), kbRepo: new KnowledgeBaseRepository(db),
      docRepo: new KbDocumentRepository(db), chunkRepo: new KbChunkRepository(db),
    }, { fetchImpl, allowPrivateHosts: true });
    site = new Map();
  });
  afterEach(() => db.close());

  it('rescan with SHORTENED sale (31->28 Dec) purges superseded 31 Dec', async () => {
    site.set('https://shop.test/', '<html><head><title>Home</title></head><body><p>Christmas Sale ends 31 December 2026. Vest A$59.95.</p></body></html>');
    await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 1 }).id);
    site.set('https://shop.test/', '<html><head><title>Home</title></head><body><div>Christmas Sale ends 28 Dec 2026 11:59pm AEDT</div><p>Pet essentials. Vest A$59.95.</p></body></html>');
    await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 1 }).id);
    expect(chunks()).toMatch(/28 Dec/);
    expect(chunks()).not.toMatch(/31 Dec/);
  });

  it('complete rescan with sale REMOVED purges the old sale record', async () => {
    site.set('https://shop.test/', '<html><head><title>Home</title></head><body><p>Christmas Sale ends 31 December 2026. Vest A$59.95.</p></body></html>');
    await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 1 }).id);
    site.set('https://shop.test/', '<html><head><title>Home</title></head><body><p>Pet essentials all year. Vest A$59.95, hammock A$89.95.</p></body></html>');
    const done = await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 1 }).id);
    expect(done.status).toBe('completed');
    expect(chunks()).not.toMatch(/sale ends/i);
  });

  it('record-count shrink keeps old KB and alerts instead of wiping', async () => {
    const links = Array.from({ length: 10 }, (_, i) => `<a href="/p${i}">P${i}</a>`).join('');
    site.set('https://shop.test/', `<html><head><title>Home</title></head><body>${links}<p>Home vest A$59.95</p></body></html>`);
    for (let i = 0; i < 10; i++) {
      site.set(`https://shop.test/p${i}`, `<html><head><title>P${i}</title></head><body><p>Product page ${i} with detailed pet care information and price A$${50 + i}.95 for shoppers.</p></body></html>`);
    }
    const first = await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 2, pageLimit: 50 }).id);
    expect(first.status).toBe('completed');
    const before = chunks();
    expect(before).toMatch(/Product page 9/);
    // Bot-wall / broken deploy: only a thin homepage answers now.
    site = new Map([['https://shop.test/', '<html><head><title>Home</title></head><body><p>Welcome</p></body></html>']]);
    const second = await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 2, pageLimit: 50 }).id);
    expect(second.status).toBe('failed');
    expect(second.lastError || '').toMatch(/shrink|kept|review/i);
    expect(chunks()).toMatch(/Product page 9/); // old knowledge kept
    // Owner override allows the legit shrink.
    const third = await wait(scanner.startScan(tenantId, 'https://shop.test/', { maxDepth: 2, pageLimit: 50, allowShrink: true } as any).id);
    expect(third.status).toBe('completed');
  });
});
