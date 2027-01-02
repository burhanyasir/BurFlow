/**
 * Golden-gate slice D root fixes (2027-01-02): negation,
 * superlative category binding, shadow classifier.
 * Gate evidence: golden-gate-2027-01-02.md — typed quoted the
 * negated vest (EN+RU), "cheapest phone" handed off (phone =
 * contact policy word), "cheapest smartphone" picked a USB-C
 * cable and the classifier called both-wrong a match, and
 * price/buy diffs were always unclassified. Fixtures only,
 * paisa 0, checkout untouched.
 */
import { describe, expect, it } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import {
  buildCandidateSupply, executePlan, renderExecution,
  validateTypedPlan,
  type ProductRecord, type TypedRecord,
} from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan, runTypedShadowTurn,
} from '../services/typed-shadow';

const TENANT = 'fixture-gate-d';
const NOW = '2027-01-02T00:00:00.000Z';
const petCap = capabilityConfigForVertical('pet', { sizingListed: true });
const shopCap = capabilityConfigForVertical('ecommerce');

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title,
    sourceUrl: `https://fixture.example/products/${id}`,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}

function product(
  id: string, title: string, cents: number, currency = 'AUD',
  extraOptions: ProductRecord['options'] = [],
): ProductRecord {
  return {
    ...base(id, title), kind: 'product',
    productId: title.toLowerCase(),
    options: [{
      optionId: `${id}-single`, form: 'single', units: 1,
      variant: null, priceCents: cents, currency,
      compareAtCents: null, availability: 'in-stock',
    }, ...extraOptions],
    compareAtCents: null, availability: 'in-stock',
    imageUrl: null,
    buyUrl: `https://fixture.example/products/${id}`,
    description: null,
  };
}

const vest = product('vest', 'Dog Cooling Vest', 5995, 'AUD', [{
  optionId: 'vest-pack2', form: 'pack2', units: 2, variant: null,
  priceCents: 9995, currency: 'AUD', compareAtCents: null,
  availability: 'in-stock',
}]);
const coolingMat = product('cooling-mat', 'XL Pet Cooling Mat', 6495);
const litterMat = product('litter-mat', 'Cat Litter Mat', 3495);
const bandana = product('bandana', 'Cooling Bandana', 2495);
const petRecords: TypedRecord[] = [vest, coolingMat, litterMat, bandana];

// Electronics: cheapest accessory beside real category records.
const pixelPhone = product('pixel-phone', 'Pixel Phone', 49900, 'USD');
const galaxySmartphone = product(
  'galaxy-smartphone', 'Galaxy Smartphone', 69900, 'USD');
const cable = product('usb-cable', 'USB-C Fast Charge Cable', 1900, 'USD');
const phoneCase = product('phone-case', 'Leather Phone Case', 2900, 'USD');
const laptop = product('laptop-pro', 'Aero Laptop', 99900, 'USD');
// Audio accessories cheaper than every phone: "headphone" ends
// in "phone" but is not a phone (jan2 golden-eval root cause —
// cheapest phone picked Aurora Wireless Headphones US$129).
const headphones = product(
  'headphones', 'Aurora Wireless Headphones', 12900, 'USD');
const earphones = product('earphones', 'Pulse Earphones', 4900, 'USD');
const laptopBag = product('laptop-bag', 'Canvas Laptop Bag', 4900, 'USD');
const electronics: TypedRecord[] = [
  cable, phoneCase, laptopBag, pixelPhone, galaxySmartphone, laptop,
  headphones, earphones,
];
// No phone-category record at all: accessory must never win.
const accessoriesOnly: TypedRecord[] = [
  cable, phoneCase, laptopBag, headphones, earphones,
];

const osloSofa = product('oslo-sofa', 'Oslo 2-Seater Sofa', 89900, 'USD');
const velvetSofa = product('velvet-sofa', 'Velvet Sofa', 129900, 'USD');
const lamp = product('lamp', 'Table Lamp', 7900, 'USD');
const sofaCover = product('sofa-cover', 'Linen Sofa Cover', 3900, 'USD');
const furniture: TypedRecord[] = [lamp, sofaCover, velvetSofa, osloSofa];

function runTyped(
  message: string, records: TypedRecord[],
  capability = petCap,
) {
  const supply = buildCandidateSupply({
    tenantId: TENANT, records, capability, now: NOW,
  });
  const supplied = records.filter((r) => supply.candidateIds.includes(r.id));
  const plan = buildDeterministicTypedPlan({ message, records: supplied });
  const validation = validateTypedPlan(plan, {
    message, candidates: supply.candidates, capability,
  });
  if (validation.status === 'invalid') {
    throw new Error(`plan invalid: ${validation.errors.join(',')}`);
  }
  const execution = executePlan(validation.plan, records, {
    tenantId: TENANT, now: NOW,
    capabilities: { productQuote: true, planPricing: true, policy: true },
  });
  const reply = renderExecution(execution, {
    language: validation.plan.language,
  });
  return { plan: validation.plan, execution, reply };
}

describe('gate D: negation (EN + Roman Urdu)', () => {
  it('RU: negated vest excluded, cooling mat priced (exact gate shape)', () => {
    const { reply, plan } = runTyped(
      'Mujhe vest nahi chahiye, cooling mat ka price batao', petRecords);
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$64.95');
    expect(reply.text).toMatch(/Cooling Mat/);
    expect(reply.text).not.toContain('A$59.95');
    expect(reply.text).not.toContain('A$99.95');
    expect(reply.text).not.toContain('A$34.95');
    expect(reply.text).not.toMatch(/Litter/);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(plan.subrequests.some((s) => s.negated)).toBe(true);
    expect(reply.cards.map((c) => c.title).join(' '))
      .not.toMatch(/Vest|Litter/);
  });

  it('EN: "I don\'t want the vest" excluded, cooling mat priced', () => {
    const { reply } = runTyped(
      "I don't want the vest, what is the cooling mat price?", petRecords);
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$64.95');
    expect(reply.text).not.toContain('A$59.95');
    expect(reply.text).not.toContain('A$34.95');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('negated-only RU ask never quotes the negated item', () => {
    const { reply } = runTyped('Vest nahi chahiye', petRecords);
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).not.toContain('A$59.95');
    expect(reply.text).not.toContain('fixture.example/products/vest');
    expect(reply.cards).toHaveLength(0);
    expect(reply.segments.some(
      (s) => s.kind === 'clarify-ambiguous')).toBe(true);
  });

  it('negated-only EN ask never quotes the negated item', () => {
    const { reply } = runTyped("I don't want the cooling vest", petRecords);
    expect(reply.text).not.toContain('A$59.95');
    expect(reply.cards).toHaveLength(0);
  });

  it('neighbours: "no vest, only the bandana price" / "not the mat, the vest"', () => {
    const a = runTyped('No vest please, only the bandana price', petRecords);
    expect(a.reply.text).toContain('A$24.95');
    expect(a.reply.text).not.toContain('A$59.95');
    const b = runTyped('Not the cooling mat, what is the vest price?', petRecords);
    expect(b.reply.text).toContain('A$59.95');
    expect(b.reply.text).not.toContain('A$64.95');
  });

  it('asked-first then negated: vest quoted, mat not', () => {
    const { reply } = runTyped(
      'Vest ka price batao, cooling mat nahi chahiye', petRecords);
    expect(reply.text).toContain('A$59.95');
    expect(reply.text).not.toContain('A$64.95');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('positive neighbours still bind: "mat chahiye", "vest hai ya nahi?"', () => {
    const a = runTyped('Cooling mat chahiye, price batao', petRecords);
    expect(a.reply.text).toContain('A$64.95');
    const b = runTyped('Vest hai ya nahi?', petRecords);
    expect(b.reply.text).toContain('A$59.95');
  });

  it('basket with a negated line totals only the asked lines', () => {
    const { reply, execution } = runTyped(
      '2 cooling vest aur 2 cooling mat ka total kitna hoga, '
      + 'bandana nahi chahiye', petRecords);
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).not.toContain('A$24.95');
    expect(execution.basket).toMatchObject({
      kind: 'basket-total', totalCents: 22985,
    });
  });
});

describe('gate D: superlative category binding', () => {
  it('cheapest phone ranks phones only, never cable/case/headphones', () => {
    const { reply } = runTyped('cheapest phone?', electronics, shopCap);
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('Pixel Phone');
    expect(reply.text).toContain('US$499');
    expect(reply.text).not.toMatch(/Cable|Case|Headphones|Earphones/);
    expect(reply.text).not.toContain('US$129');
    expect(reply.text).not.toContain('US$19');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('cheapest smartphone binds the phone category, not the cable', () => {
    const { reply } = runTyped('cheapest smartphone?', electronics, shopCap);
    expect(reply.text).toContain('Pixel Phone');
    expect(reply.text).not.toMatch(/Cable/);
    expect(reply.text).not.toContain('US$19');
  });

  it('cheapest laptop never picks cable or laptop bag', () => {
    const { reply } = runTyped('cheapest laptop?', electronics, shopCap);
    expect(reply.text).toContain('Aero Laptop');
    expect(reply.text).toContain('US$999');
    expect(reply.text).not.toMatch(/Cable|Bag/);
  });

  it('cheapest sofa stays pass (lamp and sofa cover never win)', () => {
    const { reply } = runTyped('cheapest sofa?', furniture, shopCap);
    expect(reply.text).toContain('Oslo 2-Seater Sofa');
    expect(reply.text).toContain('US$899');
    expect(reply.text).not.toMatch(/Lamp|Cover/);
  });

  it('no category record: honest handoff/not-listed, never accessory', () => {
    const { reply, execution } = runTyped(
      'cheapest phone?', accessoriesOnly, shopCap);
    expect(reply.text).not.toMatch(/Cable|Case|Headphones|Earphones/);
    expect(reply.text).not.toContain('US$19');
    expect(reply.text).not.toContain('US$129');
    expect(execution.results.some((r) => r.kind === 'listing')).toBe(false);
    expect(reply.segments.some(
      (s) => s.kind === 'handoff-team' || s.kind === 'not-listed'))
      .toBe(true);
  });

  it('phone as product noun with price/buy context is commerce, not contact', () => {
    const a = runTyped('Pixel phone price?', electronics, shopCap);
    expect(a.reply.text).toContain('US$499');
    const b = runTyped('I want to buy a phone', electronics, shopCap);
    // Ambiguous phone records clarify or price — never a contact
    // policy answer and never the case/cable.
    expect(b.reply.text).not.toMatch(/Cable|Case/);
    expect(b.execution.results.some((r) => r.kind === 'policy')).toBe(false);
  });

  it('category modifier narrows: cheapest cooling product = bandana', () => {
    const { reply } = runTyped(
      'sab se sasta cooling product konsa hai?', petRecords);
    expect(reply.text).toContain('Cooling Bandana');
    expect(reply.text).toContain('A$24.95');
  });
});

describe('gate D: shadow classifier', () => {
  const shadow = (
    message: string, legacyAnswer: string,
    records: TypedRecord[], capability = petCap,
  ) => runTypedShadowTurn({
    message, legacyAnswer, tenantId: TENANT, capability,
    records, mode: 'shadow', now: NOW,
  });

  it('buy-vest price diff classifies legacy-wrong, not unclassified', async () => {
    const r = await shadow(
      'I want to buy the cooling vest',
      'The Dog Cooling Vest is A$79.95, order now.', petRecords);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('buy-vest identical amounts + same product = match', async () => {
    const r = await shadow(
      'I want to buy the cooling vest',
      'The Dog Cooling Vest is A$59.95 (2-pack A$99.95). '
      + 'Order: https://fixture.example/products/vest', petRecords);
    expect(r.classification).toBe('match');
  });

  it('same amount, different product in legacy is never match', async () => {
    const r = await shadow(
      'I want to buy the cooling vest',
      'The Cat Litter Mat is A$59.95, order now.', petRecords);
    expect(r.classification).not.toBe('match');
    expect(r.classification).toBe('legacy-wrong');
  });

  it('cheapest smartphone: legacy cable answer = legacy-wrong, not match', async () => {
    const r = await shadow(
      'cheapest smartphone?',
      'Our cheapest is the USB-C Fast Charge Cable at US$19.',
      electronics, shopCap);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('cheapest phone: legacy cable beside typed phone = legacy-wrong', async () => {
    const r = await shadow(
      'cheapest phone?',
      'Cheapest is the USB-C Fast Charge Cable, US$19.',
      electronics, shopCap);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('bandana price diff classifies instead of unclassified', async () => {
    const r = await shadow(
      'Cooling bandana ka price batao',
      'Cooling Bandana is A$39.95.', petRecords);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('both-wrong: typed winner outside category + legacy same = both-wrong, never match', async () => {
    // Injected planner binds only the cable (the old planner bug
    // shape): classifier must not call identical wrong a match.
    const message = 'cheapest smartphone?';
    const r = await runTypedShadowTurn({
      message,
      legacyAnswer: 'Our cheapest is the USB-C Fast Charge Cable at US$19.',
      tenantId: TENANT, capability: shopCap, records: electronics,
      mode: 'shadow', now: NOW,
      planner: () => ({
        version: 1, language: 'en',
        subrequests: [{
          id: 's1',
          span: { start: 0, end: message.length, text: message },
          intent: 'compare', candidateIds: [cable.id],
          quantity: null, variant: null, policyTopic: null,
          bookingKind: null, negated: false,
          selection: 'cheapest', confidence: 0.8,
        }],
        unresolvedSpans: [],
      }),
    });
    expect(r.classification).toBe('both-wrong');
  });

  it('negation shape: legacy quoting negated vest = legacy-wrong', async () => {
    const r = await shadow(
      'Mujhe vest nahi chahiye, cooling mat ka price batao',
      'Dog Cooling Vest A$59.95 and Cat Litter Mat A$34.95.',
      petRecords);
    expect(r.classification).toBe('legacy-wrong');
  });
});
