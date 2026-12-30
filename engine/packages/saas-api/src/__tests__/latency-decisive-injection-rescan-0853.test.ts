import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// lat0853 (2026-12-29): getRelevantKnowledge's decisive-fact
// injection rescanned the whole loaded corpus on every question.
// (1) The corpus string (up to 400 base + 400 relevance-merged
// chunks joined, ~0.5MB) was built unconditionally, before checking
// whether the question was even a sale-date or quantity ask — the
// only two branches that read it. Every plain question paid the
// join + allocation. (2) On a quantity ask ("how much for 3 vests",
// the core sales question) compactTypedRecordBlocks re-split and
// re-regexed every chunk's content, and the pack-chunk filter
// re-lowercased each gated chunk's full content once per query
// term — all pure functions of chunk content that never mutates
// on a TenantChunk (only embedding is attached later), over chunk
// objects already cached and reused across questions. Compact
// blocks + lowercase content now memoise per chunk object in a
// WeakMap (entries die with the chunk, a rescanned corpus builds
// fresh objects, object keying can never cross tenants), the
// corpus string is built only for sale/quantity asks, and the
// ranked-text lowercase is hoisted out of the per-block loop.
// Outputs must stay bit-identical: goldens below were captured on
// base ff7628bb (plain, sale-date, quantity with pack injection).
//
// Rescans are counted by spying on the exact operations the old
// code repeated: Array.join over the chunk array (corpus build),
// String.split('\n') over chunk-sized receivers (compact-block
// derivation), String.toLowerCase over chunk-sized receivers
// (per-term lowercase copies).

const TENANT = 'tenant-lat0853';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};
let db: any;
let provider: DbKnowledgeBaseProvider;

interface RescanCounts { corpusJoins: number; chunkSplits: number; chunkLowers: number }

async function counted<T>(fn: () => Promise<T>): Promise<{ result: T; counts: RescanCounts }> {
  const counts: RescanCounts = { corpusJoins: 0, chunkSplits: 0, chunkLowers: 0 };
  const origJoin = Array.prototype.join;
  const origSplit = String.prototype.split;
  const origLower = String.prototype.toLowerCase;
  Array.prototype.join = function (this: unknown[], sep?: string) {
    if (this.length >= 50 && sep === '\n') counts.corpusJoins++;
    return origJoin.call(this, sep);
  } as typeof Array.prototype.join;
  String.prototype.split = function (this: string, ...args: any[]) {
    if (this.length >= 200 && args[0] === '\n') counts.chunkSplits++;
    return (origSplit as any).apply(this, args);
  } as typeof String.prototype.split;
  String.prototype.toLowerCase = function (this: string) {
    if (this.length >= 200) counts.chunkLowers++;
    return origLower.call(this);
  };
  try {
    const result = await fn();
    return { result, counts };
  } finally {
    Array.prototype.join = origJoin;
    String.prototype.split = origSplit;
    String.prototype.toLowerCase = origLower;
  }
}

beforeAll(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-0853', 'owner0853@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-0853', 'Store', 'lat0853-store', '2026-01-01', '2026-01-01')`,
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
    content: `Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. ${pad.repeat(2)}`,
    title: 'Christmas Sale',
    sourceUrl: 'https://shop.example/sale',
  });

  await persistCrawledPages({ db, tenantId: TENANT, crawledBy: 'test', pages });
  const repoStub = { findByTenant: () => [] } as any;
  // Sync path (no asyncDb), same wiring as lat0753.
  provider = new DbKnowledgeBaseProvider(repoStub, db, undefined, db, null);
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  db?.close();
});

describe('lat0853 decisive-injection corpus rescans', () => {
  it('plain question: golden text, no corpus string built', async () => {
    // Warm the chunk cache first so the measured call is the
    // steady-state per-question path.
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

  it('quantity question: golden text, repeat pays no chunk rescans', async () => {
    const first = await provider.getRelevantKnowledge('how much for 3 zebra vests', TENANT);
    expect(first).toBe(GOLDEN_QTY);
    const { result, counts } = await counted(
      () => provider.getRelevantKnowledge('how much for 3 zebra vests', TENANT),
    );
    expect(result).toBe(GOLDEN_QTY);
    // Corpus split for pack lines is the one remaining whole-corpus
    // pass; compact-block splits and per-term lowercase copies of
    // chunk content must be memoised away on the repeat.
    expect(counts.chunkSplits).toBeLessThanOrEqual(2);
    expect(counts.chunkLowers).toBeLessThanOrEqual(2);
  });
});

const GOLDEN_PLAIN = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.";
const GOLDEN_SALE = "[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.\n\n[Widget56 2-Pack] Product: Widget56 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler56.";
const GOLDEN_QTY = "[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Single | Price: A$59.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. The zebra cooling vest keeps dogs cool.\n\n[Christmas Sale] Our Christmas sale ends 31 December at midnight, and the zebra cooling vest offer runs until then. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons.\n\n[Widget59 2-Pack] Product: Widget59 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler59.\n\n[Widget58 2-Pack] Product: Widget58 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler58.\n\n[Widget57 2-Pack] Product: Widget57 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler57.\n\n[Widget56 2-Pack] Product: Widget56 2-Pack\nPrice: A$49.95\nDurable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Durable everyday carry for walks, travel, training and play in all seasons. Batch marker filler56.";
