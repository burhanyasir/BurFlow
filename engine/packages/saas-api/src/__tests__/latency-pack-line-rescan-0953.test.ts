import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// lat0953 (2026-12-29): the quantity-ask decisive injection still
// rescanned the whole loaded corpus on every "how much for 3 X"
// question — the residual lat0853 named ("corpus split for pack
// lines is the one remaining whole-corpus pass"). Per quantity ask
// it (1) joined up to 800 chunks into a ~0.5MB corpus string solely
// so pack lines could be split back out of it, (2) split that
// string into every line of every chunk and regex-tested each line
// for a priced pack form, (3) ran two full-content regexes over
// every chunk for the pack-chunk gate, and (4) re-split/re-lowered
// every compact block's head. All four are pure functions of chunk
// content, which never mutates on a TenantChunk (only embedding is
// attached later), over chunk objects already cached/reused across
// questions — so they memoise per chunk object in the existing
// lat0853 WeakMap (entries die with the chunk, a rescanned corpus
// builds fresh objects, object keying can never cross tenants).
// The corpus string is now built only for sale-date asks, the one
// branch that still reads it. Pack lines keep corpus order (chunk
// order, then line order — identical to splitting the joined
// corpus) and the same first-4 cut. Outputs bit-identical: goldens
// captured on base 216a82e0 (plain / sale-date / quantity with pack
// block + pack chunk + pack line injection).
//
// Rescans counted by spying on the repeated operations: Array.join
// over the chunk array (corpus build) and String.split('\n') over
// corpus/chunk-sized receivers (pack-line derivation).

const TENANT = 'tenant-lat0953';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};
let db: any;
let provider: DbKnowledgeBaseProvider;

interface RescanCounts { corpusJoins: number; bigSplits: number }

async function counted<T>(fn: () => Promise<T>): Promise<{ result: T; counts: RescanCounts }> {
  const counts: RescanCounts = { corpusJoins: 0, bigSplits: 0 };
  const origJoin = Array.prototype.join;
  const origSplit = String.prototype.split;
  Array.prototype.join = function (this: unknown[], sep?: string) {
    if (this.length >= 50 && sep === '\n') counts.corpusJoins++;
    return origJoin.call(this, sep);
  } as typeof Array.prototype.join;
  String.prototype.split = function (this: string, ...args: any[]) {
    if (this.length >= 200 && args[0] === '\n') counts.bigSplits++;
    return (origSplit as any).apply(this, args);
  } as typeof String.prototype.split;
  try {
    const result = await fn();
    return { result, counts };
  } finally {
    Array.prototype.join = origJoin;
    String.prototype.split = origSplit;
  }
}

beforeAll(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-0953', 'owner0953@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-0953', 'Store', 'lat0953-store', '2026-01-01', '2026-01-01')`,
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
    content: `Zebra 2-pack bundle 99.95 covers two dogs on summer walks. ${pad.repeat(2)}`,
    title: 'Bundle Deal',
    sourceUrl: 'https://shop.example/bundle',
  });
  pages.push({
    content: `Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. ${pad.repeat(2)}`,
    title: 'Christmas Sale',
    sourceUrl: 'https://shop.example/sale',
  });

  await persistCrawledPages({ db, tenantId: TENANT, crawledBy: 'test', pages });
  const repoStub = { findByTenant: () => [] } as any;
  // Sync path (no asyncDb), same wiring as lat0853.
  provider = new DbKnowledgeBaseProvider(repoStub, db, undefined, db, null);
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  db?.close();
});

describe('lat0953 quantity-ask pack-line corpus rescans', () => {
  it('plain question: golden text, no corpus string built', async () => {
    await provider.getRelevantKnowledge('zebra cooling vest care', TENANT);
    const { result, counts } = await counted(
      () => provider.getRelevantKnowledge('zebra cooling vest care', TENANT),
    );
    expect(result).toBe(GOLDEN_PLAIN);
    expect(counts.corpusJoins).toBe(0);
  });

  it('sale-date question: golden text with sale policy', async () => {
    const text = await provider.getRelevantKnowledge('when does the sale end', TENANT);
    expect(text).toBe(GOLDEN_SALE);
    expect(text).toContain('31 December');
  });

  it('quantity question: golden text, repeat builds no corpus and splits nothing big', async () => {
    const first = await provider.getRelevantKnowledge('how much for 3 zebra vests', TENANT);
    expect(first).toBe(GOLDEN_QTY);
    // Pack-line injection really fired (bundle line carries the
    // priced pack form on one line, no typed record head).
    expect(first).toContain('Zebra 2-pack bundle 99.95');
    const { result, counts } = await counted(
      () => provider.getRelevantKnowledge('how much for 3 zebra vests', TENANT),
    );
    expect(result).toBe(GOLDEN_QTY);
    expect(counts.corpusJoins).toBe(0);
    expect(counts.bigSplits).toBe(0);
  });
});

const GOLDEN_PLAIN = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Bundle Deal] Zebra 2-pack bundle 99.95 covers two dogs on summer walks. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.";
const GOLDEN_SALE = "[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.\n\n[Widget56 2-Pack] Product: Widget56 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler56.";
const GOLDEN_QTY = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\nZebra 2-pack bundle 99.95 covers two dogs on summer walks. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Bundle Deal] Zebra 2-pack bundle 99.95 covers two dogs on summer walks. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.";
