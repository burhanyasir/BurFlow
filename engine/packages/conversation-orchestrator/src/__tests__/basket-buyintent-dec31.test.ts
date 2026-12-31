import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { classifyRoute } from '../llm-first';

/**
 * Mixed basket cheapest combo + multi-item buy intent
 * (2026-12-31 live, WAG tenant: vest single A$59.95, 2-pack
 * A$99.95, Cat Window Hammock A$44.95):
 *  1. "2 vest aur 1 hammock ka total kitna hoga?" totalled
 *     A$164.85 (2 singles + hammock) beside the listed 2-pack
 *     — cheapest is A$144.90. Root cause: the basket builder
 *     ignored requirePack, so a qty>=2 segment priced singles
 *     from a retrieved subset missing the pack record and
 *     returned a non-null total that closed the pack-rescue
 *     retrieval gate (3-vest rescued because the one-product
 *     path nulls under requirePack).
 *  2. "Mujhe 2 vest aur 1 hammock khareedna hai, order kaise
 *     karun?" declined with no total/link — the basket gate
 *     only admitted total/price wording, never buy intent.
 * Generic class: any tenant with pack variants prices the
 * cheapest listed combination per basket line, and a
 * multi-item buy ask returns that total plus listed links.
 */

const WAG = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

// Retrieved subset missing the pack variant record; the pack
// record ranks only for a pack-targeted query, dump cold.
const WAG_SUBSET = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');
const VEST_PACK_RECORD =
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest';

const RESTAURANT = [
  '[Margherita Pizza] Product: Margherita Pizza\nPrice: EUR 12.50',
  '[Pepperoni Pizza] Product: Pepperoni Pizza\nPrice: EUR 14.50',
  '[Tiramisu] Product: Tiramisu\nPrice: EUR 6.50',
].join('\n\n');

// Pack listed but pricier than singles: cheapest stays singles.
const PRICIER_PACK = [
  '[Trail Widget] Product: Trail Widget\nPrice: USD 10.00 - USD 25.00\nVariant: Single | Price: USD 10.00\nVariant: 2-Pack | Price: USD 25.00\nURL: https://example.com/products/trail-widget',
  '[Trail Gadget] Product: Trail Gadget\nPrice: USD 5.00\nVariant: Default | Price: USD 5.00\nURL: https://example.com/products/trail-gadget',
].join('\n\n');

function ask(
  dump: string,
  message: string,
  profile: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' },
  subset = false,
) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (q: string) =>
      subset && /\bpack\b/i.test(q) ? `${VEST_PACK_RECORD}\n\n${dump}` : dump,
    getBusinessKnowledge: () => (subset ? '' : dump),
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('mixed basket cheapest combo + multi-item buy intent (dec31)', () => {
  it('mixed basket with pack: cheapest combo, not singles', async () => {
    const out = await ask(WAG, '2 vest aur 1 hammock ka total kitna hoga?');
    expect(out.responseText).toContain('A$144.90');
    expect(out.responseText).not.toContain('164.85');
  });

  it('mixed basket, pack record outside retrieved subset: rescue prices the pack', async () => {
    const out = await ask(WAG_SUBSET, '2 vest aur 1 hammock ka total kitna hoga?', undefined, true);
    expect(out.responseText).toContain('A$144.90');
    expect(out.responseText).not.toContain('164.85');
  });

  it('multi-item buy intent RU: cheapest total + listed order links', async () => {
    const out = await ask(WAG, 'Mujhe 2 vest aur 1 hammock khareedna hai, order kaise karun?');
    expect(out.responseText).toContain('A$144.90');
    expect(out.responseText).not.toContain('164.85');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
    expect(out.responseText).not.toMatch(/listed nahi hai/);
  });

  it('multi-item buy intent EN: cheapest total + listed order links', async () => {
    const out = await ask(WAG, 'I want to buy 2 vests and 1 cat window hammock, how do I order?');
    expect(out.responseText).toContain('A$144.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });

  it('multi-item buy intent, pack outside subset: rescued total + links', async () => {
    const out = await ask(
      WAG_SUBSET,
      'Mujhe 2 vest aur 1 hammock khareedna hai, order kaise karun?',
      undefined,
      true,
    );
    expect(out.responseText).toContain('A$144.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });

  it('3-vest and 4-vest cheapest combos unchanged', async () => {
    const three = await ask(WAG, '3 vest ka total kitna hoga?');
    expect(three.responseText).toContain('A$159.90');
    const four = await ask(WAG, '4 vest ka total kitna hoga?');
    expect(four.responseText).toContain('A$199.90');
  });

  it('single buy vest link unchanged', async () => {
    const out = await ask(WAG, 'Mujhe vest khareedna hai, order kaise karun?');
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });

  it('non-pack tenant basket unchanged, no invented link', async () => {
    const profile = { companyName: 'Osteria', businessType: 'restaurant', industry: 'Restaurant' };
    const out = await ask(RESTAURANT, '2 margherita pizza aur 1 tiramisu ka total kitna hoga?', profile);
    expect(out.responseText).toContain('€31.50');
    const buy = await ask(
      RESTAURANT,
      'I want to buy 2 margherita pizzas and 1 tiramisu, how do I order?',
      profile,
    );
    expect(buy.responseText).toContain('€31.50');
    expect(buy.responseText).not.toMatch(/https?:\/\//);
  });

  it('ambiguous bare head keeps both totals and asks which', async () => {
    const profile = { companyName: 'Osteria', businessType: 'restaurant', industry: 'Restaurant' };
    const out = await ask(RESTAURANT, '2 pizza aur 1 tiramisu ka total kitna hoga?', profile);
    // Margherita basket 2x12.50+6.50=31.50, Pepperoni 2x14.50+6.50=35.50
    expect(out.responseText).toContain('€31.50');
    expect(out.responseText).toContain('€35.50');
    expect(out.responseText).toMatch(/konsa|which/i);
  });

  it('pack pricier than singles: cheapest stays singles', async () => {
    const profile = { companyName: 'Trail Store', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(PRICIER_PACK, '2 widget aur 1 gadget ka total kitna hoga?', profile);
    expect(out.responseText).toContain('$25.00');
    expect(out.responseText).not.toContain('$30.00');
  });

  it('multi-item buy routes exact, never LLM freehand', () => {
    expect(classifyRoute('Mujhe 2 vest aur 1 hammock khareedna hai, order kaise karun?').route)
      .toBe('exact');
    expect(classifyRoute('I want to buy 2 vests and 1 hammock, how do I order?').route)
      .toBe('exact');
  });
});
