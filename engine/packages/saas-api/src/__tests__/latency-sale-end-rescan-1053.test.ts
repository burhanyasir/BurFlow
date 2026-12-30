import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// lat1053 (2026-12-29): the sale-date decisive injection was the
// last branch still rescanning the whole loaded corpus per
// question — the residual lat0953 named ("the corpus string now
// builds only for sale-date asks, the one branch that still reads
// it"). Every "when does the sale end / discount kab khatam" ask
// (1) joined up to 800 chunks into a ~0.5MB corpus string, (2) ran
// the sale-end regex over that whole string, and (3) re-probed the
// whole string for a Nov/Dec end whenever an early-year (Jan/Feb)
// end appeared. The match pattern cannot cross a newline
// ([^.!?\n] on both sides), so per-chunk matches in chunk order
// are exactly the corpus matches; matches and the Nov/Dec verdict
// are pure functions of chunk content, which never mutates on a
// TenantChunk, over chunk objects already cached/reused across
// questions — so they memoise per chunk object in the existing
// lat0853 WeakMap (entries die with the chunk, a rescanned corpus
// builds fresh objects, object keying can never cross tenants).
// Output bit-identical: goldens captured on base ae671920 (sale
// ask with stale 22 Dec + extended 31 Dec + 5 Jan year-wrap ends,
// plain, quantity).
//
// Rescans counted by spying on the repeated operations: Array.join
// over the chunk array (corpus build) and RegExp exec/test over
// corpus-sized receivers (sale-end scan + Nov/Dec probe).

const TENANT = 'tenant-lat1053';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};
let db: any;
let provider: DbKnowledgeBaseProvider;

interface RescanCounts { corpusJoins: number; bigRegex: number }

async function counted<T>(fn: () => Promise<T>): Promise<{ result: T; counts: RescanCounts }> {
  const counts: RescanCounts = { corpusJoins: 0, bigRegex: 0 };
  const origJoin = Array.prototype.join;
  const origExec = RegExp.prototype.exec;
  const origTest = RegExp.prototype.test;
  Array.prototype.join = function (this: unknown[], sep?: string) {
    if (this.length >= 50 && sep === '\n') counts.corpusJoins++;
    return origJoin.call(this, sep);
  } as typeof Array.prototype.join;
  RegExp.prototype.exec = function (this: RegExp, str: string) {
    if (typeof str === 'string' && str.length >= 5000) counts.bigRegex++;
    return origExec.call(this, str);
  };
  RegExp.prototype.test = function (this: RegExp, str: string) {
    if (typeof str === 'string' && str.length >= 5000) counts.bigRegex++;
    return origTest.call(this, str);
  };
  try {
    const result = await fn();
    return { result, counts };
  } finally {
    Array.prototype.join = origJoin;
    RegExp.prototype.exec = origExec;
    RegExp.prototype.test = origTest;
  }
}

beforeAll(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-1053', 'owner1053@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-1053', 'Store', 'lat1053-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);

  const pad = 'Durable everyday carry for walks, travel, training and play in all seasons. ';
  const pages: Array<{ content: string; title: string; sourceUrl: string }> = [];
  for (let i = 0; i < 60; i++) {
    pages.push({
      content: `Product: Widget${i} 2-Pack\nPrice: A$49.95\n${pad.repeat(3)}Batch marker filler${i}.`,
      title: `Widget${i} 2-Pack`,
      sourceUrl: `https://shop.example/widget-${i}`,
    });
  }
  pages.push({
    content: `Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\n${pad.repeat(2)}The zebra cooling vest keeps dogs cool.`,
    title: 'Zebra Cooling Vest',
    sourceUrl: 'https://shop.example/zebra',
  });
  pages.push({
    content: `Our Christmas sale ends 22 December at midnight for all shoppers. ${pad.repeat(2)}`,
    title: 'Old Sale Notice',
    sourceUrl: 'https://shop.example/old-sale',
  });
  pages.push({
    content: `Extended festive sale ends 31 December at midnight for all shoppers. ${pad.repeat(2)}`,
    title: 'Extended Sale Notice',
    sourceUrl: 'https://shop.example/extended-sale',
  });
  pages.push({
    content: `New year clearance sale ends 5 January at midnight for all shoppers. ${pad.repeat(2)}`,
    title: 'New Year Notice',
    sourceUrl: 'https://shop.example/new-year',
  });

  await persistCrawledPages({ db, tenantId: TENANT, crawledBy: 'test', pages });
  const repoStub = { findByTenant: () => [] } as any;
  // Sync path (no asyncDb), same wiring as lat0953.
  provider = new DbKnowledgeBaseProvider(repoStub, db, undefined, db, null);
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  db?.close();
});

describe('lat1053 sale-date corpus rescans', () => {
  it('sale-date question: golden text, repeat builds no corpus and scans nothing big', async () => {
    const first = await provider.getRelevantKnowledge('zebra vest discount kab khatam hogi', TENANT);
    expect(first).toBe(GOLDEN_SALE);
    // Decisive injection really fired: the 5 Jan end (year-wrap
    // +10000 over the Nov/Dec ends) is prepended, not in ranked text.
    expect(first.startsWith('Sale policy: New year clearance sale ends 5 January')).toBe(true);
    const { result, counts } = await counted(
      () => provider.getRelevantKnowledge('zebra vest discount kab khatam hogi', TENANT),
    );
    expect(result).toBe(GOLDEN_SALE);
    expect(counts.corpusJoins).toBe(0);
    expect(counts.bigRegex).toBe(0);
  });

  it('plain question: golden text, no corpus string built', async () => {
    const { result, counts } = await counted(
      () => provider.getRelevantKnowledge('zebra cooling vest care', TENANT),
    );
    expect(result).toBe(GOLDEN_PLAIN);
    expect(counts.corpusJoins).toBe(0);
  });

  it('quantity question: golden text unchanged', async () => {
    const text = await provider.getRelevantKnowledge('how much for 3 zebra vests', TENANT);
    expect(text).toBe(GOLDEN_QTY);
  });
});

const GOLDEN_SALE = "Sale policy: New year clearance sale ends 5 January at midnight for all shoppers.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.\n\n[Widget56 2-Pack] Product: Widget56 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler56.\n\n[Widget55 2-Pack] Product: Widget55 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler55.";
const GOLDEN_PLAIN = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.";
const GOLDEN_QTY = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.\n\n[Widget56 2-Pack] Product: Widget56 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler56.\n\n[Widget55 2-Pack] Product: Widget55 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler55.";
