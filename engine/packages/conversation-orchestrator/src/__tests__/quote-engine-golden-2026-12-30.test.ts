import { describe, it, expect } from 'vitest';
import {
  composeQuantityTurn,
  bindMoneyClaims,
  moneyClaimsIn,
  shadowCompareQuantityTurn,
  type CatalogueRow,
} from '../quote-engine';
import { parseRequestedQuantity } from '../advanced-sales';

// Phase 2 golden set (2026-12-30, permanent-hal report).
// Fixture rule: catalogue rows + a RANKED SUBSET shape only.
// Passing a full KB is banned here — that is exactly how local
// tests passed while live (ranked top-6 + budgeted dump) failed
// in a new shape every ship. The quote path must need nothing
// but rows; the subset below deliberately lacks the pack line,
// mirroring the live 2026-12-30 card pool.

const vestRows: CatalogueRow[] = [
  {
    productId: 'cooling-vest', tenantId: 'tenant-a', title: 'Dog Cooling Vest',
    form: 'single', size: 1, priceCents: 5995, currency: 'A$', status: 'active',
  },
  {
    productId: 'cooling-vest', tenantId: 'tenant-a', title: 'Dog Cooling Vest',
    form: 'pack', size: 2, priceCents: 9995, currency: 'A$', status: 'active',
  },
];

// What live retrieval actually handed the old path on 2026-12-30:
// ranked subset, pack form absent. Kept in the fixture to prove
// the catalogue outcome does not depend on it.
const rankedSubsetShape = {
  rankedKnowledgeChunks: [
    'Product: Shop the Cooling Vest | Price: AUD 59.95',
    'Product: Dog Cooling Vest — Wet Wring & Wear | Price: AUD 59.95',
    'Product: Sale Dog Cooling Vest | Price: AUD 84.95',
  ],
  cardTitles: ['Shop the Cooling Vest', 'Dog Cooling Vest — Wet Wring & Wear', 'Sale Dog Cooling Vest'],
};

const base = { rows: vestRows, productId: 'cooling-vest', productTitle: 'Dog Cooling Vest' };

describe('quote-engine golden totals (catalogue rows only)', () => {
  it('fixture carries no full KB — rows + ranked subset shape only', () => {
    expect(Object.keys(rankedSubsetShape)).toEqual(['rankedKnowledgeChunks', 'cardTitles']);
    expect(rankedSubsetShape.rankedKnowledgeChunks.join(' ')).not.toMatch(/2-Pack/);
  });

  it('3 vest = A$159.90 (2-pack + single), equation + total slot present', () => {
    const qty = parseRequestedQuantity('3 vest ka total kitna hoga?');
    expect(qty).toBe(3);
    const out = composeQuantityTurn({ ...base, qty: qty!, language: 'roman-urdu' });
    expect(out.kind).toBe('quote');
    if (out.kind !== 'quote') return;
    expect(out.quote.totalCents).toBe(15990);
    expect(out.totalSlot).toBe('A$159.90');
    expect(out.answer).toContain('A$159.90');
    expect(out.answer).toContain('1 × 2-pack A$99.95 + 1 × single A$59.95 = A$159.90');
  });

  it('2 vest = A$99.95 (pack, never 2 × single, never per-unit 49.98)', () => {
    const out = composeQuantityTurn({ ...base, qty: 2 });
    expect(out.kind).toBe('quote');
    if (out.kind !== 'quote') return;
    expect(out.quote.totalCents).toBe(9995);
    expect(out.answer).not.toContain('49.98');
    expect(out.answer).not.toContain('119.90');
  });

  it('pack + single planned qty 3 = A$159.90', () => {
    // "2 vest pack aur 1 single" parses scalar 2 in the legacy
    // parser (known grammar class); the plan layer supplies the
    // basket qty 3 and the contract quotes it exactly.
    const out = composeQuantityTurn({ ...base, qty: 3 });
    expect(out.kind).toBe('quote');
    if (out.kind !== 'quote') return;
    expect(out.quote.totalCents).toBe(15990);
    expect(out.quote.parts.map((p) => [p.row.size, p.count])).toEqual([[2, 1], [1, 1]]);
  });

  it('teen vest = A$159.90 via legacy quantity parse', () => {
    const qty = parseRequestedQuantity('teen vest ka total kitna hoga?');
    expect(qty).toBe(3);
    const out = composeQuantityTurn({ ...base, qty: qty!, language: 'roman-urdu' });
    expect(out.kind).toBe('quote');
    if (out.kind === 'quote') expect(out.quote.totalCents).toBe(15990);
  });

  it('4 vest = A$199.90 (two 2-packs)', () => {
    const out = composeQuantityTurn({ ...base, qty: 4 });
    expect(out.kind).toBe('quote');
    if (out.kind !== 'quote') return;
    expect(out.quote.totalCents).toBe(19990);
    expect(out.answer).toContain('2 × 2-pack A$99.95 = A$199.90');
  });

  it('duplicate conflict (Sale 84.95 beside single 59.95) clarifies, no money quoted', () => {
    const rows: CatalogueRow[] = [...vestRows, {
      productId: 'cooling-vest', tenantId: 'tenant-a', title: 'Sale Dog Cooling Vest',
      form: 'single', size: 1, priceCents: 8495, currency: 'A$', status: 'active',
    }];
    const out = composeQuantityTurn({ ...base, rows, qty: 3 });
    expect(out.kind).toBe('clarify');
    if (out.kind !== 'clarify') return;
    expect(out.reason).toBe('conflict');
    expect(moneyClaimsIn(out.answer)).toEqual([]);
  });

  it('row marked conflict also clarifies instead of quoting around it', () => {
    const rows = vestRows.map((r) => r.size === 2 ? { ...r, status: 'conflict' as const } : r);
    const out = composeQuantityTurn({ ...base, rows, qty: 2 });
    expect(out.kind).toBe('clarify');
  });

  it('pack missing (pack-only rows, qty 3) hands off, invents no single', () => {
    const rows = vestRows.filter((r) => r.size === 2);
    const out = composeQuantityTurn({ ...base, rows, qty: 3 });
    expect(out.kind).toBe('handoff');
    if (out.kind !== 'handoff') return;
    expect(out.reason).toBe('no-exact-combination');
    expect(moneyClaimsIn(out.answer)).toEqual([]);
  });

  it('no catalogue rows hands off with zero money numbers', () => {
    const out = composeQuantityTurn({ ...base, rows: [], qty: 3 });
    expect(out.kind).toBe('handoff');
    expect(moneyClaimsIn(out.answer)).toEqual([]);
  });

  it('ambiguous product (rows span two products, no plan) clarifies', () => {
    const rows: CatalogueRow[] = [...vestRows, {
      productId: 'cooling-mat', title: 'Cooling Mat', form: 'single',
      size: 1, priceCents: 3995, currency: 'A$', status: 'active',
    }];
    const out = composeQuantityTurn({ rows, qty: 2 });
    expect(out.kind).toBe('clarify');
    if (out.kind === 'clarify') expect(out.reason).toBe('ambiguous-product');
  });

  it('single price is never the answer to a qty>=2 ask; invented numbers = 0', () => {
    for (const qty of [2, 3, 4, 5]) {
      const out = composeQuantityTurn({ ...base, qty });
      expect(out.kind).toBe('quote');
      if (out.kind !== 'quote') continue;
      // Answer carries the total, and every money claim binds.
      expect(out.answer).toContain(out.totalSlot);
      expect(out.quote.totalCents).not.toBe(5995);
      const bound = bindMoneyClaims(out.answer, { rows: vestRows, quote: out.quote });
      expect(bound.action).toBe('pass');
      expect(bound.unbound).toEqual([]);
    }
  });
});

describe('verifier claim-binding', () => {
  const quoteOut = composeQuantityTurn({ ...base, qty: 3 });
  const quote = quoteOut.kind === 'quote' ? quoteOut.quote : null;

  it('equation answer passes: operands bind to rows, total to quote', () => {
    const res = bindMoneyClaims(quoteOut.answer, { rows: vestRows, quote });
    expect(res.action).toBe('pass');
    expect(res.claims.some((c) => c.boundTo === 'quote-total')).toBe(true);
    expect(res.claims.some((c) => c.boundTo === 'catalogue-row')).toBe(true);
  });

  it('invented A$44.95 sentence is stripped, bound sentence survives', () => {
    const res = bindMoneyClaims(
      `${quoteOut.answer} Special price sirf A$44.95 hai.`,
      { rows: vestRows, quote },
    );
    expect(res.action).toBe('strip');
    expect(res.unbound.map((c) => c.cents)).toEqual([4495]);
    expect(res.answer).toContain('A$159.90');
    expect(res.answer).not.toContain('44.95');
  });

  it('wrong total A$179.85 beside the quote blocks (total sentence unbound)', () => {
    const res = bindMoneyClaims(
      'The total for 3 × Dog Cooling Vest is A$179.85.',
      { rows: vestRows, quote },
    );
    expect(res.action).toBe('block');
    expect(res.answer).toBeNull();
  });

  it('single-price legacy answer binds to a row but is not a quote total', () => {
    const res = bindMoneyClaims(
      'Shop the Cooling Vest ki price A$59.95 hai.',
      { rows: vestRows, quote },
    );
    expect(res.action).toBe('pass'); // number is real; shape is the defect
    expect(res.claims[0].boundTo).toBe('catalogue-row');
  });
});

describe('shadow compare (legacy answer still sends)', () => {
  it('live 2026-12-30 shape: legacy single price vs catalogue 159.90', () => {
    const logs: Record<string, unknown>[] = [];
    const res = shadowCompareQuantityTurn({
      ...base, qty: 3, language: 'roman-urdu',
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'Shop the Cooling Vest ki price A$59.95 hai.',
      log: (r) => logs.push(r),
    });
    expect(res.diff).toBe('legacy-single-price');
    expect(res.catalogueTotalCents).toBe(15990);
    expect(res.answerToSend).toBe('Shop the Cooling Vest ki price A$59.95 hai.');
    expect(logs).toHaveLength(1);
    expect(logs[0].event).toBe('quote-engine-shadow');
  });

  it('matching legacy total diffs as match; wrong total as legacy-wrong-total', () => {
    const match = shadowCompareQuantityTurn({
      ...base, qty: 3, message: '3 vest total?',
      legacyAnswer: 'Total A$159.90 hoga: A$99.95 + A$59.95 = A$159.90.',
    });
    expect(match.diff).toBe('match');
    const wrong = shadowCompareQuantityTurn({
      ...base, qty: 3, message: '3 vest total?',
      legacyAnswer: 'The total is A$179.85.',
    });
    expect(wrong.diff).toBe('legacy-wrong-total');
    expect(wrong.legacyTotalCents).toBe(17985);
  });

  it('conflict rows shadow as catalogue-clarify, legacy untouched', () => {
    const rows: CatalogueRow[] = [...vestRows, {
      productId: 'cooling-vest', title: 'Sale Dog Cooling Vest', form: 'single',
      size: 1, priceCents: 8495, currency: 'A$', status: 'active',
    }];
    const res = shadowCompareQuantityTurn({
      ...base, rows, qty: 3, message: '3 vest total?',
      legacyAnswer: 'Shop the Cooling Vest ki price A$59.95 hai.',
    });
    expect(res.diff).toBe('catalogue-clarify');
    expect(res.answerToSend).toContain('A$59.95');
  });
});
