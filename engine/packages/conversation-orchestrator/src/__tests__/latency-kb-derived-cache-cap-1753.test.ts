import { describe, expect, it } from 'vitest';
import {
  kbBlocks,
  kbBlocksHeaded,
  kbBlocksHeadedProduct,
  kbBlocksTight,
  kbCleanedSentences,
  kbCompletionSentences,
  kbCompoundUnits,
  kbConditionalUnits,
  kbEverydayLines,
  kbHeadedTitles,
  kbLines,
  kbLinesCrLf,
  kbLinesExact,
  kbLowerCase,
  kbSentences,
  kbSentencesCrLf,
  kbSentencesLines,
  kbSentencesLinesNoQ,
  kbSentencesNoQ,
  kbUnitsBullet,
  kbUnitsSemi,
} from '../advanced-sales';

/**
 * Lat1753: kbDerivedCache cap vs variant growth. The bounded LRU
 * was sized when ~20 variants/corpus existed (cap 80 = "several
 * tenant corpora resident"); the memo now has 34 variant families
 * (32 static + feature-evidenced:<vertical> +
 * offering-lines:<vertical>), so cap 80 holds under 3 corpora.
 * With homepage + WagBreeze + 6 demo tenants interleaving turns on
 * one process, each tenant's derived structures (sentence/line/
 * block splits, lowercase, priced items...) are evicted by the
 * next tenants and rebuilt with full ~46k corpus rescans every
 * turn — the exact repeated-scan cost the memo exists to remove.
 * Cap must hold ~10 corpora of variants while staying bounded
 * (exact-content hit, copy-on-return: no cross-tenant bleed).
 */
const VARIANTS: Array<(kb: string) => unknown> = [
  kbSentences,
  kbSentencesNoQ,
  kbLowerCase,
  kbHeadedTitles,
  kbCleanedSentences,
  kbCompletionSentences,
  kbEverydayLines,
  kbLines,
  kbLinesExact,
  kbLinesCrLf,
  kbBlocks,
  kbBlocksTight,
  kbBlocksHeaded,
  kbBlocksHeadedProduct,
  kbUnitsBullet,
  kbUnitsSemi,
  kbSentencesCrLf,
  kbCompoundUnits,
  kbConditionalUnits,
  kbSentencesLines,
  kbSentencesLinesNoQ,
];

function corpus(tag: string): string {
  const filler =
    `\n[Guide ${tag}] Keeping ${tag} customers comfortable means shade, fresh water, rest breaks and watching for signs of overheating on warm days.`;
  return (
    `[${tag} Cooling Vest] Product: ${tag} Cooling Vest\n`
    + 'Price: AUD 59.95. Shipping is free within Australia. '
    + 'Wrong-size exchange within 30 days of delivery.'
    + filler.repeat(320) // ~46k corpus
  );
}

function warmAll(kb: string): unknown[] {
  return VARIANTS.map((fn) => fn(kb));
}

function countLargeSplits<T>(fn: () => T): { result: T; splits: number } {
  const orig = String.prototype.split;
  let splits = 0;
  String.prototype.split = function (
    this: string,
    ...args: Parameters<typeof orig>
  ) {
    if (this.length > 10_000) splits += 1;
    return orig.apply(this, args as never);
  } as typeof orig;
  try {
    return { result: fn(), splits };
  } finally {
    String.prototype.split = orig;
  }
}

describe('lat1753 kbDerivedCache cap under interleaved tenants', () => {
  it('eight interleaved corpora stay resident (no rebuild rescans)', () => {
    const corpora = Array.from({ length: 8 }, (_, i) => corpus(`Tenant${i}`));
    expect(corpora[0].length).toBeGreaterThan(40_000);
    const first = warmAll(corpora[0]);
    // Interleave the other seven tenants' turns (each warms its
    // own variant set), then tenant 0's next turn must hit.
    for (let i = 1; i < corpora.length; i++) warmAll(corpora[i]);
    const { result, splits } = countLargeSplits(() => warmAll(corpora[0]));
    expect(splits).toBe(0);
    expect(result).toEqual(first);
  });

  it('no cross-tenant bleed and copy-on-return still hold', () => {
    const a = corpus('Alpha1753');
    const b = corpus('Beta1753');
    const aSentences = kbSentences(a);
    const bSentences = kbSentences(b);
    expect(aSentences.join('\n')).toContain('Alpha1753');
    expect(aSentences.join('\n')).not.toContain('Beta1753');
    expect(bSentences.join('\n')).toContain('Beta1753');
    expect(bSentences.join('\n')).not.toContain('Alpha1753');
    // Mutating a returned array must not poison the cached entry.
    aSentences.push('POISON1753');
    expect(kbSentences(a)).not.toContain('POISON1753');
    expect(kbLowerCase(a)).toContain('alpha1753');
    expect(kbLowerCase(a)).not.toContain('beta1753');
  });

  it('small KBs still build directly and identically', () => {
    const small = 'Product: Solo Vest\nPrice: AUD 59.95. Shipping is free.';
    expect(kbSentences(small)).toEqual(kbSentences(small));
    expect(kbSentences(small).join(' ')).toContain('Solo Vest');
  });
});
