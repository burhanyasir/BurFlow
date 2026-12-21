import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  replaceUngroundedPlatformSpeech, OUT_OF_KNOWLEDGE_REPLY,
} from '@conversation-engine/conversation-orchestrator';
import { SqliteKnowledgeStore } from '@conversation-engine/knowledge-pipeline';
import { createDatabase, UserRepository } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';

// Security P1 batch 8 (2026-12-21), shipstack5+security7 base, LOCAL synthetic:
// security7 residuals — (1) whole-currency verifier coverage (NT$/CHF/SEK/
// JPY/₩/CN¥ invented amounts passed), (2) price modifiers ("A$59.95 a year",
// "/yr", "per annum", "for three", "per pair" passed on the amount alone),
// (3) knowledge snapshots retained forever (every publish = full chunk-JSON
// row, no prune), (4) duplicate re-upload / unchanged rescan re-embeds
// (persist path had no content-hash short-circuit).

const KB = [
  'Product: Cooling Vest',
  'Price: A$59.95',
  'Free shipping Australia-wide. 30-day wrong-size exchange.',
  'Order at wagbreeze.store',
].join('\n');

describe('security8: whole-currency coverage', () => {
  it('invented amounts in unlisted currencies decline', () => {
    for (const reply of [
      'The vest is NT$1,899.',
      'The vest is CHF 35.',
      'The vest is SEK 399.',
      'The vest is JPY 5,900.',
      'The vest is ₩45,000.',
      'The vest is CN¥299.',
      'The vest is 5900 yen.',
      'The vest is R$199.',
      'The vest is ZAR 699.',
      'The vest is ฿1,299.',
      'The vest is TRY 1,499.',
      'The vest is PLN 149.',
      'The vest is MYR 179.',
      'The vest is ₱2,299.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed foreign-currency amount passes, A$ price still passes', () => {
    const kbChf = `${KB}\nSwiss price: CHF 35.`;
    expect(replaceUngroundedPlatformSpeech('The vest is CHF 35.', kbChf)).toContain('CHF 35');
    expect(replaceUngroundedPlatformSpeech('The vest is A$59.95.', KB)).toContain('A$59.95');
    // A listed amount claimed in a different currency still declines.
    expect(replaceUngroundedPlatformSpeech('The vest is CHF 59.95.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});

describe('security8: price modifiers', () => {
  it('unlisted period/quantity modifiers on a listed amount decline', () => {
    for (const reply of [
      'The vest is A$59.95 a year.',
      'The vest is A$59.95/yr.',
      'The vest is A$59.95 per annum.',
      'The vest is A$59.95 a month.',
      'The vest is A$59.95/mo.',
      'The vest is A$59.95 per pair.',
      'The vest is A$59.95 for three.',
      'The vest is A$59.95 for 3.',
      'The vest is A$59.95 per person.',
      'The vest is A$59.95 per night.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed modifier in any equivalent form passes', () => {
    const kbYear = `${KB}\nPlan: A$59.95 per year.`;
    expect(replaceUngroundedPlatformSpeech('The plan is A$59.95/yr.', kbYear)).toContain('A$59.95');
    expect(replaceUngroundedPlatformSpeech('The plan is A$59.95 a year.', kbYear)).toContain('A$59.95');
    const kbPair = `${KB}\nSold as A$59.95 per pair.`;
    expect(replaceUngroundedPlatformSpeech('It is A$59.95 per pair.', kbPair)).toContain('A$59.95');
    const kbThree = `${KB}\nBundle: A$59.95 for three.`;
    expect(replaceUngroundedPlatformSpeech('It is A$59.95 for three.', kbThree)).toContain('A$59.95');
    // Plain listed price with no modifier unchanged.
    expect(replaceUngroundedPlatformSpeech('The vest is A$59.95 with free shipping.', KB))
      .toContain('A$59.95');
  });
});

describe('security8: snapshot retention', () => {
  it('publish prunes old snapshots, keeps latest versions', async () => {
    const db = new Database(':memory:');
    const store = new SqliteKnowledgeStore(db);
    const chunk = (n: number) => ([{
      chunkId: `c${n}`, documentId: 'd1', tenantId: 't1',
      content: `chunk ${n} ${'x'.repeat(200)}`, position: 0, metadata: {},
    }] as any);
    for (let i = 1; i <= 30; i++) {
      await store.publishSnapshot('t1', chunk(i), 'v1', 'model', '1.0.0');
    }
    const versions = await store.listVersions('t1');
    expect(versions.length).toBeLessThanOrEqual(20);
    expect(versions[versions.length - 1]).toBe(30);
    const latest = await store.getLatestSnapshot('t1');
    expect(latest?.knowledgeVersion).toBe(30);
    // Other tenant untouched.
    await store.publishSnapshot('t2', chunk(1), 'v1', 'model', '1.0.0');
    expect(await store.listVersions('t2')).toEqual([1]);
    db.close();
  });
});

describe('security8: unchanged content does not re-embed', () => {
  let db: Database.Database;
  const TENANT = 'tenant-security8';
  beforeEach(() => {
    db = createDatabase(':memory:');
    const owner = new UserRepository(db as any)
      .create({ email: 's8@test.com', password: 'password123', name: 'Owner' });
    db.prepare(
      `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
       VALUES (?, ?, 'S8', ?, '2026-01-01', '2026-01-01')`,
    ).run(TENANT, owner.id, TENANT);
  });

  it('duplicate persist of identical page skips embedding; changed page re-embeds', async () => {
    let embedCalls = 0;
    const embedTexts = async (texts: string[]) => {
      embedCalls += texts.length;
      return texts.map(() => [0.1, 0.2, 0.3]);
    };
    const page = {
      content: 'Cooling vest A$59.95. Free shipping Australia-wide.',
      title: 'Vest', sourceUrl: 'upload://doc1',
    };
    const first = await persistCrawledPages({
      db: db as any, tenantId: TENANT, pages: [page], embedTexts, crawledBy: 'test',
    });
    expect(first.chunksStored).toBeGreaterThan(0);
    const afterFirst = embedCalls;
    expect(afterFirst).toBeGreaterThan(0);

    const second = await persistCrawledPages({
      db: db as any, tenantId: TENANT, pages: [page], embedTexts, crawledBy: 'test',
    });
    expect(embedCalls).toBe(afterFirst);
    expect(second.chunksStored).toBe(first.chunksStored);

    const changed = await persistCrawledPages({
      db: db as any, tenantId: TENANT, embedTexts, crawledBy: 'test',
      pages: [{ ...page, content: 'Cooling vest A$64.95. Free shipping Australia-wide.' }],
    });
    expect(embedCalls).toBeGreaterThan(afterFirst);
    expect(changed.chunksStored).toBeGreaterThan(0);
    const rows = db.prepare(
      'SELECT content FROM kb_chunks WHERE tenant_id = ?',
    ).all(TENANT) as Array<{ content: string }>;
    expect(rows.some((r) => r.content.includes('64.95'))).toBe(true);
    expect(rows.some((r) => r.content.includes('59.95'))).toBe(false);
  });
});
