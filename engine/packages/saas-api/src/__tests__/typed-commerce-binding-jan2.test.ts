/**
 * Commerce binding class (2027-01-02, Group B): live-shaped
 * catalogue with duplicate/stale/garble records beside clean
 * ones. Basket mat misbind, buy-vest missing order link and
 * buy-bandana double-count must be impossible in the typed
 * path — ambiguous bare head nouns clarify, stale duplicates
 * quarantine, quantity 1 never doubles, cards match the priced
 * items and dedupe. Fixture records only, paisa 0.
 */
import { describe, expect, it } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import {
  buildCandidateSupply, executePlan, regroupTypedRows,
  renderExecution, validateTypedPlan,
  type ProductRecord, type TypedRecord, type TypedRecordRow,
} from '@conversation-engine/saas-core';
import { buildDeterministicTypedPlan } from '../services/typed-shadow';

const TENANT = 'fixture-commerce-binding';
const NOW = '2027-01-02T00:00:00.000Z';
const OLD = '2026-12-20T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });

function base(id: string, title: string, observedAt = NOW) {
  return {
    id, tenantId: TENANT, title,
    sourceUrl: `https://fixture.example/products/${id}`,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}

function product(
  id: string, title: string, productId: string,
  options: ProductRecord['options'],
  extra: Partial<ProductRecord> = {},
): ProductRecord {
  return {
    ...base(id, title), kind: 'product', productId, options,
    compareAtCents: null, availability: 'in-stock',
    imageUrl: null, buyUrl: null, description: null, ...extra,
  };
}

const opt = (
  optionId: string, form: ProductRecord['options'][number]['form'],
  units: number, priceCents: number, variant: string | null = null,
): ProductRecord['options'][number] => ({
  optionId, form, units, variant, priceCents, currency: 'AUD',
  compareAtCents: null, availability: 'in-stock',
});

// Duplicate listed FIRST and without a buy link: candidate order
// must never decide the title/link the visitor sees.
const vestDuplicateNoLink = product(
  'rec-vest-sale', 'Sale Dog Cooling Vest', 'dog cooling vest',
  [opt('vest-sale-single', 'single', 1, 5995)],
  {
    observedAt: OLD,
    sourceUrl: 'https://fixture.example/collections/sale',
  },
);
const vest = product(
  'rec-vest', 'Dog Cooling Vest', 'dog cooling vest',
  [opt('vest-single', 'single', 1, 5995), opt('vest-pack2', 'pack2', 2, 9995)],
  {
    buyUrl: 'https://fixture.example/products/dog-cooling-vest',
    sourceUrl: 'https://fixture.example/products/dog-cooling-vest',
    imageUrl: 'https://fixture.example/vest.jpg',
  },
);
const coolingMat = product(
  'rec-mat-xl', 'XL Pet Cooling Mat', 'xl pet cooling mat',
  [opt('mat-xl', 'single', 1, 6495, 'XL')],
  {
    buyUrl: 'https://fixture.example/products/pet-cooling-mat',
    sourceUrl: 'https://fixture.example/products/pet-cooling-mat',
    imageUrl: 'https://fixture.example/mat.jpg',
  },
);
// Same product page, size word dropped, older observation.
const coolingMatDuplicate = product(
  'rec-mat', 'Pet Cooling Mat', 'pet cooling mat',
  [opt('mat-single', 'single', 1, 6495)],
  {
    observedAt: OLD,
    buyUrl: 'https://fixture.example/products/pet-cooling-mat',
    sourceUrl: 'https://fixture.example/products/pet-cooling-mat',
  },
);
const litterMat = product(
  'rec-litter-mat', 'Cat Litter Mat', 'cat litter mat',
  [opt('litter-single', 'single', 1, 3495)],
  { buyUrl: 'https://fixture.example/products/cat-litter-mat' },
);
// "mat" is a modifier here, never the head noun: a bare "mat"
// ask must never bind the feeder (legacy A$249.85 shape).
const puzzleFeeder = product(
  'rec-feeder', 'Snuffle Mat Puzzle Feeder', 'snuffle mat puzzle feeder',
  [opt('feeder-single', 'single', 1, 7495)],
  { buyUrl: 'https://fixture.example/products/snuffle-mat-puzzle-feeder' },
);
const bandana = product(
  'rec-bandana', 'Cooling Bandana 2-Pack', 'cooling bandana',
  [opt('bandana-pack2', 'pack2', 2, 2495)],
  {
    buyUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
    sourceUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
    imageUrl: 'https://fixture.example/bandana.jpg',
  },
);
// Stale sale-garble duplicate of the same product page at the
// old price (live AEDT card shape), still status active.
const bandanaStaleGarble = product(
  'rec-bandana-aedt',
  'Cooling Bandana 2-Pack Christmas Sale ends AEDT',
  'cooling bandana christmas sale ends aedt',
  [opt('bandana-aedt-pack2', 'pack2', 2, 3995)],
  {
    observedAt: OLD,
    buyUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
    sourceUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
  },
);

const records: TypedRecord[] = [
  vestDuplicateNoLink, vest, coolingMatDuplicate, coolingMat,
  litterMat, puzzleFeeder, bandanaStaleGarble, bandana,
];

function runTyped(message: string, input: TypedRecord[] = records) {
  const supply = buildCandidateSupply({
    tenantId: TENANT, records: input, capability: petStore, now: NOW,
  });
  const supplied = input.filter((r) => supply.candidateIds.includes(r.id));
  const plan = buildDeterministicTypedPlan({ message, records: supplied });
  const validation = validateTypedPlan(plan, {
    message, candidates: supply.candidates, capability: petStore,
  });
  if (validation.status === 'invalid') {
    throw new Error(`plan invalid: ${validation.errors.join(',')}`);
  }
  const execution = executePlan(validation.plan, input, {
    tenantId: TENANT, now: NOW,
    capabilities: { productQuote: true, planPricing: true, policy: true },
  });
  const reply = renderExecution(execution, {
    language: validation.plan.language,
  });
  return { plan: validation.plan, execution, reply };
}

describe('commerce binding: basket', () => {
  it('named cooling vest + cooling mat = A$229.85, cards are the priced items', () => {
    const { reply, execution } = runTyped(
      '2 cooling vest aur 2 cooling mat ka total kitna hoga?');
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).not.toContain('A$249.85');
    expect(reply.text).not.toContain('Puzzle Feeder');
    expect(reply.text).not.toContain('Litter');
    // No handoff tail for intent words (total/kitna/hoga).
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(execution.basket).toMatchObject({
      kind: 'basket-total', totalCents: 22985,
    });
    const cardTitles = reply.cards.map((c) => c.title);
    expect(cardTitles).toHaveLength(2);
    expect(new Set(cardTitles).size).toBe(2);
    expect(cardTitles.join(' ')).toMatch(/Vest/);
    expect(cardTitles.join(' ')).toMatch(/Cooling Mat/);
  });

  it('bare "2 vest and 2 mat total?" clarifies the mat, never binds feeder/litter silently', () => {
    const { reply } = runTyped('2 vest and 2 mat total?');
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).not.toContain('A$249.85');
    expect(reply.text).not.toContain('A$249.80');
    expect(reply.text).not.toContain('Puzzle Feeder');
    // Either the correct total or an explicit which-mat clarify
    // naming the real candidates — never a silent nearest bind.
    const clarified = reply.segments.some(
      (s) => s.kind === 'clarify-ambiguous');
    expect(clarified).toBe(true);
    expect(reply.text).toMatch(/Cooling Mat/);
    expect(reply.text).toMatch(/Litter Mat/);
    expect(reply.text).not.toContain('Basket total');
    // Cards only for priced items: no litter/feeder/duplicate card.
    const cardTitles = reply.cards.map((c) => c.title);
    expect(new Set(cardTitles).size).toBe(cardTitles.length);
    expect(cardTitles.join(' ')).not.toMatch(/Litter|Feeder/);
  });
});

describe('commerce binding: buy intent', () => {
  it('buy-vest renders the exact product price and direct order link', () => {
    const { reply } = runTyped('I want to buy the cooling vest');
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$59.95');
    expect(reply.text).toContain(
      'https://fixture.example/products/dog-cooling-vest');
    expect(reply.text.toLowerCase()).not.toContain('no direct order link');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(reply.cards).toHaveLength(1);
    expect(reply.cards[0].buyUrl)
      .toBe('https://fixture.example/products/dog-cooling-vest');
    expect(reply.ctas.map((c) => c.url)).toContain(
      'https://fixture.example/products/dog-cooling-vest');
  });

  it('buy-bandana single buy never doubles and stale AEDT duplicate is quarantined', () => {
    const { reply } = runTyped(
      'Cooling bandana khareedna hai, order kaise karoon?');
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$24.95');
    expect(reply.text).not.toContain('A$49.90');
    expect(reply.text).not.toContain('A$39.95');
    expect(reply.text).not.toContain('AEDT');
    expect(reply.text).toContain(
      'https://fixture.example/products/cooling-bandana-2-pack');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(reply.cards).toHaveLength(1);
    expect(reply.cards[0].title).toBe('Cooling Bandana 2-Pack');
  });

  it('explicit quantity 1 of a pack-only product quotes one pack, surplus named', () => {
    const { reply, execution } = runTyped('buy 1 cooling bandana');
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$24.95');
    expect(reply.text).not.toContain('A$49.90');
    const quote = execution.results.find((r) => r.kind === 'quote');
    expect(quote).toMatchObject({
      totalCents: 2495, requestedQuantity: 1, unitsDelivered: 2,
    });
  });
});

describe('commerce binding: stale rows quarantine at regroup', () => {
  it('stale option rows never enter regrouped options; buy link from live row', () => {
    const row = (
      partial: Partial<TypedRecordRow>,
    ): TypedRecordRow => ({
      id: 'row-x', tenantId: TENANT, kind: 'product',
      identityId: 'cooling bandana', title: 'Cooling Bandana 2-Pack',
      form: 'pack2', variant: null, priceCents: 2495, currency: 'AUD',
      compareAtCents: null,
      sourceUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
      sourceHash: 'h', sourceKind: 'shopify-feed', observedAt: NOW,
      validUntil: null, confidence: 0.95, ownerApproved: false,
      status: 'active', payload: null, ...partial,
    });
    const regrouped = regroupTypedRows([
      row({
        id: 'row-stale', priceCents: 3995, status: 'stale',
        observedAt: OLD,
        title: 'Cooling Bandana 2-Pack Christmas Sale ends AEDT',
        payload: { buyUrl: 'https://fixture.example/stale-link' },
      }),
      row({
        id: 'row-live',
        payload: {
          buyUrl: 'https://fixture.example/products/cooling-bandana-2-pack',
          imageUrl: 'https://fixture.example/bandana.jpg',
        },
      }),
      // Exact duplicate live row from a second source page.
      row({ id: 'row-live-dupe', sourceUrl: 'https://fixture.example/collections/cooling' }),
    ]);
    expect(regrouped).toHaveLength(1);
    const record = regrouped[0] as ProductRecord;
    expect(record.status).toBe('active');
    expect(record.options).toHaveLength(1);
    expect(record.options[0].priceCents).toBe(2495);
    expect(record.buyUrl)
      .toBe('https://fixture.example/products/cooling-bandana-2-pack');
    expect(record.title).toBe('Cooling Bandana 2-Pack');
  });
});
