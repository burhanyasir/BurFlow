import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// lat0653 (2026-12-29): mergeRelevantChunks deduped the relevance
// prefilter hits + newest corpus by SHA-256-hashing EVERY chunk's full
// content (up to 400 relevant + 400 base chunks, ~1200 chars each) on
// every distinct question — a crypto hash object + hex digest per chunk
// just to build a Set key, on the chat hot path. The content string
// itself is the exact dedupe key (first occurrence wins, same as the
// digest; strictly more exact than a digest). Outputs must stay
// bit-identical: golden retrieval text below was captured on base
// 40530bbc, including duplicate-content first-wins, sale injection and
// quantity/pack injection.

const hashCounter = vi.hoisted(() => ({ calls: 0 }));
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    default: actual,
    createHash: (...args: any[]) => {
      hashCounter.calls++;
      return actual.createHash(...args);
    },
  };
});

const TENANT = 'tenant-lat0653';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};
let db: any;
let provider: DbKnowledgeBaseProvider;

const DUP_CONTENT =
  'Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.';

beforeAll(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-0653', 'owner0653@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-0653', 'Store', 'lat0653-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);

  const pages: Array<{ content: string; title: string; sourceUrl: string }> = [];
  for (let i = 0; i < 60; i++) {
    pages.push({
      content: `Cooling vest care guide ${i}: rinse the cooling vest, dry it flat, `
        + `store away from heat. Topic marker filler${i} for dogs in summer.`,
      title: `Care Guide ${i}`,
      sourceUrl: `https://shop.example/care-${i}`,
    });
  }
  // Same content under two titles/URLs: dedupe keeps the first merged
  // occurrence only — golden pins which title survives.
  pages.push({ content: DUP_CONTENT, title: 'First Zebra Title', sourceUrl: 'https://shop.example/zebra-a' });
  pages.push({ content: DUP_CONTENT, title: 'Second Zebra Title', sourceUrl: 'https://shop.example/zebra-b' });
  pages.push({
    content: 'Sale policy: Christmas Sale ends 31 December 2026. '
      + 'Free shipping Australia-wide on every order during the sale.',
    title: 'Sale Policy',
    sourceUrl: 'https://shop.example/sale',
  });
  pages.push({
    content: 'Product: Cooling Vest 2-Pack\nPrice: A$99.95\n'
      + 'Variant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.',
    title: 'Cooling Vest 2-Pack',
    sourceUrl: 'https://shop.example/vest-2pack',
  });

  await persistCrawledPages({ db, tenantId: TENANT, crawledBy: 'test', pages });
  const repoStub = { findByTenant: () => [] } as any;
  // Sync path (no asyncDb): relevance prefilter + merge run per
  // distinct question, exactly the hot path under test.
  provider = new DbKnowledgeBaseProvider(repoStub, db, undefined, db, null);
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  db?.close();
});

describe('lat0653 relevant-merge dedupe without per-chunk SHA-256', () => {
  it('plain question: golden text, zero createHash calls', async () => {
    hashCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toBe(GOLDEN_PLAIN);
    expect(hashCounter.calls).toBe(0);
  });

  it('duplicate content: golden first-wins title, zero createHash calls', async () => {
    hashCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('zebra cooling vest', TENANT);
    expect(text).toBe(GOLDEN_DUP);
    expect(hashCounter.calls).toBe(0);
  });

  it('sale question: golden injection, zero createHash calls', async () => {
    hashCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('when does the sale end', TENANT);
    expect(text).toBe(GOLDEN_SALE);
    expect(hashCounter.calls).toBe(0);
  });

  it('quantity question: golden pack injection, zero createHash calls', async () => {
    hashCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('how much for 2 cooling vests total', TENANT);
    expect(text).toBe(GOLDEN_QTY);
    expect(hashCounter.calls).toBe(0);
  });
});

const GOLDEN_PLAIN = "[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.\n\n[First Zebra Title] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 0] Cooling vest care guide 0: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler0 for dogs in summer.\n\n[Care Guide 1] Cooling vest care guide 1: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler1 for dogs in summer.\n\n[Care Guide 2] Cooling vest care guide 2: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler2 for dogs in summer.\n\n[Care Guide 3] Cooling vest care guide 3: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler3 for dogs in summer.";
const GOLDEN_DUP = "[First Zebra Title] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.\n\n[Care Guide 0] Cooling vest care guide 0: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler0 for dogs in summer.\n\n[Care Guide 1] Cooling vest care guide 1: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler1 for dogs in summer.\n\n[Care Guide 2] Cooling vest care guide 2: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler2 for dogs in summer.\n\n[Care Guide 3] Cooling vest care guide 3: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler3 for dogs in summer.";
const GOLDEN_SALE = "[Sale Policy] Sale policy: Christmas Sale ends 31 December 2026. Free shipping Australia-wide on every order during the sale.\n\n[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.\n\n[Second Zebra Title] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.";
const GOLDEN_QTY = "[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.\n\n[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: 2-pack | Price: A$99.95\nTwo cooling vests in one pack.\n\n[First Zebra Title] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 0] Cooling vest care guide 0: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler0 for dogs in summer.\n\n[Care Guide 1] Cooling vest care guide 1: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler1 for dogs in summer.\n\n[Care Guide 2] Cooling vest care guide 2: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler2 for dogs in summer.\n\n[Care Guide 3] Cooling vest care guide 3: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler3 for dogs in summer.";
