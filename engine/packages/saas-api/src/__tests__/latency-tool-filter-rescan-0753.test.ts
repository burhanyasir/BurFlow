import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// lat0753 (2026-12-29): getRelevantKnowledge re-ran isToolPageChunk
// over the WHOLE loaded corpus on every visitor question — up to
// 400 base + 400 relevance-merged chunks, each call allocating a
// `${title} ${sourceUrl}` label and running up to four regexes, the
// last scanning the chunk's full content. But the verdict is a pure
// function of (title, sourceUrl, content), none of which ever mutate
// on a TenantChunk (only embedding is attached later), and the chunk
// objects themselves are already cached and reused across questions
// (chunkCache / relevantChunkCache). So every repeat question — and
// the 400-chunk base corpus inside every distinct question — paid a
// full regex rescan for verdicts already computed. Memoise the
// verdict per chunk object in a WeakMap (entries die with the chunk,
// a rescanned corpus builds fresh objects and fresh verdicts, and a
// verdict can never cross tenants because it keys on the object).
// Outputs must stay bit-identical: golden retrieval text below was
// captured on base c402f267, including tool-chunk exclusion on a
// plain question and tool-chunk inclusion when the visitor actually
// asks about the tool.

const toolCounter = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@conversation-engine/conversation-orchestrator', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    isToolPageChunk: (label: string, content: string) => {
      toolCounter.calls++;
      return actual.isToolPageChunk(label, content);
    },
  };
});

const TENANT = 'tenant-lat0753';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};
let db: any;
let provider: DbKnowledgeBaseProvider;

beforeAll(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-0753', 'owner0753@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-0753', 'Store', 'lat0753-store', '2026-01-01', '2026-01-01')`,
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
  pages.push({
    content: 'Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.',
    title: 'Zebra Cooling Vest',
    sourceUrl: 'https://shop.example/zebra',
  });
  // Free-tool page indexed beside the real catalogue: excluded from
  // plain questions, answerable when the visitor asks about the tool.
  pages.push({
    content: 'FAQ Generator: paste your product page and the generator combines '
      + 'your details into questions automatically. Cooling vest questions included.',
    title: 'FAQ Generator | Shop',
    sourceUrl: 'https://shop.example/tools/faq-generator',
  });

  await persistCrawledPages({ db, tenantId: TENANT, crawledBy: 'test', pages });
  const repoStub = { findByTenant: () => [] } as any;
  // Sync path (no asyncDb), same wiring as lat0653.
  provider = new DbKnowledgeBaseProvider(repoStub, db, undefined, db, null);
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  db?.close();
});

describe('lat0753 tool-page verdict memoised per chunk object', () => {
  it('plain question: golden text, tool chunk excluded', async () => {
    toolCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toBe(GOLDEN_PLAIN);
    expect(text).not.toContain('FAQ Generator');
    // Cold memo: verdicts computed once for the loaded corpus.
    expect(toolCounter.calls).toBeGreaterThan(0);
  });

  it('repeat question: identical text, zero tool-filter rescans', async () => {
    toolCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toBe(GOLDEN_PLAIN);
    expect(toolCounter.calls).toBe(0);
  });

  it('distinct question on async path: base corpus verdicts reused', async () => {
    // Prod wiring: async pool present, corpus below the 400 cap, so
    // loadRelevantChunksAsync returns the cached base chunk objects
    // themselves for every question. On base, each distinct question
    // still rescanned all 62 chunks' tool verdicts.
    const asyncDb = {
      dialect: 'sqlite',
      query: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).all(...(params as any[])),
      get: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...(params as any[])),
      run: async () => ({ changes: 0 }),
      exec: async () => undefined,
      withTransaction: async (fn: any) => fn(asyncDb),
      close: async () => undefined,
    } as any;
    const asyncProvider = new DbKnowledgeBaseProvider(
      { findByTenant: () => [] } as any, db, undefined, db, asyncDb,
    );
    toolCounter.calls = 0;
    const first = await asyncProvider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(first).toBe(GOLDEN_ASYNC_PLAIN);
    expect(toolCounter.calls).toBeGreaterThan(0);

    toolCounter.calls = 0;
    const text = await asyncProvider.getRelevantKnowledge('zebra cooling vest', TENANT);
    expect(text).toBe(GOLDEN_DISTINCT);
    expect(text).not.toContain('FAQ Generator');
    expect(toolCounter.calls).toBe(0);
  });

  it('tool question: tool chunk answerable, filter skipped as before', async () => {
    toolCounter.calls = 0;
    const text = await provider.getRelevantKnowledge('faq generator cooling vest', TENANT);
    expect(text).toBe(GOLDEN_TOOL);
    expect(text).toContain('FAQ Generator');
    expect(toolCounter.calls).toBe(0);
  });
});

const GOLDEN_PLAIN = "[Zebra Cooling Vest] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 0] Cooling vest care guide 0: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler0 for dogs in summer.\n\n[Care Guide 1] Cooling vest care guide 1: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler1 for dogs in summer.\n\n[Care Guide 2] Cooling vest care guide 2: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler2 for dogs in summer.\n\n[Care Guide 3] Cooling vest care guide 3: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler3 for dogs in summer.\n\n[Care Guide 4] Cooling vest care guide 4: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler4 for dogs in summer.";
const GOLDEN_DISTINCT = "[Zebra Cooling Vest] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 9] Cooling vest care guide 9: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler9 for dogs in summer.\n\n[Care Guide 8] Cooling vest care guide 8: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler8 for dogs in summer.\n\n[Care Guide 7] Cooling vest care guide 7: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler7 for dogs in summer.\n\n[Care Guide 6] Cooling vest care guide 6: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler6 for dogs in summer.\n\n[Care Guide 5] Cooling vest care guide 5: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler5 for dogs in summer.";
const GOLDEN_ASYNC_PLAIN = "[Zebra Cooling Vest] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 9] Cooling vest care guide 9: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler9 for dogs in summer.\n\n[Care Guide 8] Cooling vest care guide 8: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler8 for dogs in summer.\n\n[Care Guide 7] Cooling vest care guide 7: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler7 for dogs in summer.\n\n[Care Guide 6] Cooling vest care guide 6: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler6 for dogs in summer.\n\n[Care Guide 5] Cooling vest care guide 5: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler5 for dogs in summer.";
const GOLDEN_TOOL = "[FAQ Generator | Shop] FAQ Generator: paste your product page and the generator combines your details into questions automatically. Cooling vest questions included.\n\n[Zebra Cooling Vest] Product: Zebra Cooling Vest\nPrice: A$59.95\nThe zebra cooling vest keeps dogs cool.\n\n[Care Guide 0] Cooling vest care guide 0: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler0 for dogs in summer.\n\n[Care Guide 1] Cooling vest care guide 1: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler1 for dogs in summer.\n\n[Care Guide 2] Cooling vest care guide 2: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler2 for dogs in summer.\n\n[Care Guide 3] Cooling vest care guide 3: rinse the cooling vest, dry it flat, store away from heat. Topic marker filler3 for dogs in summer.";
