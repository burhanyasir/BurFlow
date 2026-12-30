import { describe, expect, it } from 'vitest';
import { extractProductCards, hostBinding } from '../advanced-sales';

/**
 * Lat1453: the two dominant-value derivations over the tenant corpus
 * were the remaining unmemoised full-corpus rescans in the
 * card/citation path. boundSymbol re-ran its currency-count matchAll
 * over the whole ~46k corpus for EVERY bare-price card in a parse
 * (token-less "Price: 59.95" records), and hostBinding re-ran its
 * URL matchAll + a `new URL` per URL on every extractCitations call
 * (once per turn) and every product-card parse miss. Both results
 * are pure functions of the exact knowledge string, so they memoise
 * on exact content like the kbDerived/product-card caches: a hit
 * requires byte-identical knowledge, never cross-tenant.
 */
const filler =
  '\n[Info] Pet comfort guides about hydration shade rest and safe outdoor play for dogs and cats of every breed and age in hot summers.';
function corpus(tag: string, host: string, currencyLine: string): string {
  const products = Array.from({ length: 20 }, (_, i) =>
    `Product: ${tag} Item ${i}\nPrice: ${40 + i}.95\nURL: https://${host}/products/item-${i}`,
  ).join('\n');
  return products
    + `\n[Info] ${currencyLine}`
    + '\n[Info] Checkout mirror https://checkout.example/pay and https://checkout.example/pay again.'
    + '\n[Info] One stray link https://stray.example/only-once here.'
    + filler.repeat(330); // ~46k, live corpus size
}
const kbA = corpus('Alpha', 'store-a.example', 'All prices listed in AUD for Australian customers.');
const kbB = corpus('Beta', 'store-b.example', 'Alle Preise in EUR fuer Kunden in Europa. EUR EUR EUR.');

/** Count corpus-sized matchAll scans, split by the two regexes. */
function countCorpusScans<T>(fn: () => T): { result: T; currency: number; url: number } {
  const orig = String.prototype.matchAll;
  let currency = 0;
  let url = 0;
  String.prototype.matchAll = function (re: RegExp) {
    if (this.length > 10_000) {
      if (re.source.includes('AUD|USD|EUR')) currency += 1;
      else if (re.source.startsWith('https?')) url += 1;
    }
    return orig.call(this, re);
  } as typeof String.prototype.matchAll;
  try {
    return { result: fn(), currency, url };
  } finally {
    String.prototype.matchAll = orig;
  }
}

describe('lat1453 dominant currency/host corpus rescans', () => {
  it('hostBinding repeat calls do not rescan the corpus URLs', () => {
    expect(kbA.length).toBeGreaterThan(40_000);
    const { result, url } = countCorpusScans(() => {
      let binding = hostBinding(kbA);
      for (let i = 0; i < 4; i++) binding = hostBinding(kbA);
      return binding;
    });
    expect(url).toBeLessThanOrEqual(1);
    expect(result.dominant).toBe('store-a.example');
    expect(result.isBoundOut('https://stray.example/only-once')).toBe(true);
    expect(result.isBoundOut('https://checkout.example/pay')).toBe(false);
    expect(result.isBoundOut('https://store-a.example/products/item-1')).toBe(false);
  });

  it('bare-price parse counts corpus currency once, not per card', () => {
    const kb = corpus('Gamma', 'store-g.example', 'All prices listed in AUD for Australian customers.');
    const { result: cards, currency } = countCorpusScans(() => extractProductCards(kb, 96));
    expect(currency).toBeLessThanOrEqual(1);
    expect(cards).toHaveLength(20);
    expect(cards[0].price).toBe('A$40.95');
    expect(cards[19].price).toBe('A$59.95');
  });

  it('semantics unchanged: no cross-tenant bleed, small KB direct', () => {
    const b = hostBinding(kbB);
    expect(b.dominant).toBe('store-b.example');
    expect(b.isBoundOut('https://stray.example/only-once')).toBe(true);
    // Tenant A still resolves to its own host/currency afterwards.
    expect(hostBinding(kbA).dominant).toBe('store-a.example');
    const cardsB = extractProductCards(kbB, 96);
    expect(cardsB[0].price).toBe('€40.95');
    const cardsA = extractProductCards(kbA, 96);
    expect(cardsA[0].price).toBe('A$40.95');
    // Byte-identical but freshly built string: same answer.
    const kbACopy = [kbA.slice(0, 5000), kbA.slice(5000)].join('');
    expect(hostBinding(kbACopy).dominant).toBe('store-a.example');
    expect(extractProductCards(kbACopy, 96)).toEqual(cardsA);
    // Small KBs build direct, exactly as before.
    const small = hostBinding('see https://one.example/a');
    expect(small.dominant).toBeNull();
    expect(small.isBoundOut('https://two.example/b')).toBe(false);
  });
});
