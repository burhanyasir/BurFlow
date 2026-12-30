import { describe, it, expect, vi, afterEach } from 'vitest';
import { rankChunks } from '../utils/knowledge-indexing';

// lat0453: rankChunks recomputed per-query constants for every chunk on
// the chat turn — the BM25 idf Math.log ran once per (chunk x matched
// query term) though idf depends only on (term, df, N), and the
// price-intent namedTerms filter (regex per term) ran inside the
// per-chunk map. Corpus is up to 400 chunks on the chat path and 1000
// on knowledge /search, so a price question paid hundreds of identical
// log/filter computations per turn on the shared event-loop thread.

afterEach(() => {
  vi.restoreAllMocks();
});

function corpus(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    content: `Product: cooling vest for dogs number ${i}. Price: A$59.95. Keeps dogs cool in summer heat.`,
    title: `Cooling Vest ${i}`,
    sourceUrl: `https://x.test/products/vest-${i}`,
  }));
}

describe('rankChunks per-query constants (lat0453)', () => {
  it('computes idf once per query term, not once per chunk x term', () => {
    const chunks = corpus(200);
    // Warm the token cache so only ranking math is measured.
    rankChunks('cooling vest price', chunks);
    const logSpy = vi.spyOn(Math, 'log');
    const ranked = rankChunks('cooling vest price', chunks);
    expect(ranked).toHaveLength(200);
    expect(ranked[0].keywordScore).toBeGreaterThan(0);
    // 3 query terms (cool, vest, price after stemming) => at most 3 idf
    // logs, however many chunks match. Base code: 200 x 3 = 600.
    expect(logSpy.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('price-intent ranking scores and order are unchanged', () => {
    const chunks = [
      { content: 'Product: Cooling Vest. Price: A$59.95', title: 'Cooling Vest', sourceUrl: 'https://x.test/products/vest' },
      { content: 'Our vest collection page mentions summer cooling for every dog', title: 'Collection', sourceUrl: 'https://x.test/collections' },
      { content: 'Water fountain for cats with quiet pump. Price: A$79.95', title: 'Fountain', sourceUrl: 'https://x.test/products/fountain' },
      { content: 'Shipping is free Australia wide on all orders', title: 'Shipping', sourceUrl: 'https://x.test/shipping' },
    ];
    const ranked = rankChunks('cooling vest price', chunks);
    expect(ranked.map((r) => r.chunk.title)).toEqual([
      'Cooling Vest', 'Fountain', 'Collection', 'Shipping',
    ]);
    // Exact golden scores captured on base 3fa5fde8 before the hoist.
    expect(ranked.map((r) => Number(r.keywordScore.toFixed(10)))).toEqual(GOLDEN_PRICE);
    expect(ranked.map((r) => r.score)).toEqual(ranked.map((r) => r.keywordScore));
  });

  it('non-price ranking and empty corpus are unchanged', () => {
    expect(rankChunks('anything', [])).toEqual([]);
    const chunks = [
      { content: 'zebra blanket zebra', title: 'Zebra' },
      { content: 'plain cotton towel', title: 'Towel' },
    ];
    const ranked = rankChunks('zebra blanket', chunks);
    expect(ranked[0].chunk.title).toBe('Zebra');
    expect(ranked.map((r) => Number(r.keywordScore.toFixed(10)))).toEqual(GOLDEN_PLAIN);
    const noMatch = rankChunks('unobtainium xyzzy', chunks);
    expect(noMatch.every((r) => r.keywordScore === 0)).toBe(true);
  });
});

const GOLDEN_PRICE: number[] = [10.0356669713, 2.1682932976, 1.4179342155, 0];
const GOLDEN_PLAIN: number[] = [3.9229244364, 0];
