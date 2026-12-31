import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  buildMultiItemTotalReply, extractProductCards, verticalDetailCompletion,
} from '../advanced-sales';

/**
 * Brain0753 (07:53 PKT 2026-12-31 live probe):
 * 1. WAG multi-buy "mujhe 1 cooling vest aur 1 cat window
 *    hammock khareedna hai, total aur khareedne ka link do"
 *    -> bound the vest to the 2-pack A$99.95 (single A$59.95
 *    listed), total A$169.90, no buy link. Root cause: the
 *    vertical-detail completer's sentence-item binder had no
 *    form awareness — a pack-form sentence item
 *    ("Edit 2-pack value Dog Cooling Vest A$99.95") bound as
 *    the quantity-1 unit and replaced the typed basket's
 *    correct total+links; the basket also reported the
 *    "khareedne ka link do" ask tail as an unlisted item.
 * 2. ELEC "laptop aur keyboard dono lene hain, dono ki alag
 *    price aur total batao" -> keyboard US$119.99 but the
 *    missing item rendered as the function word "alag";
 *    laptop never named. Root cause: the facet tail segment
 *    ("dono ki alag price") became a basket item, and the
 *    laptop segment (modifier-only neighbour Laptop Stand)
 *    was classified listed-but-unpriced and then dropped
 *    behind the unlisted facet segment.
 * Class fixes, generic every tenant: quantity/form-aware
 * pack binding in every basket composer (qty 1 binds the
 * single, never the pack; qty>=2 pack families stay with
 * the typed cheapest-combo builder), buy baskets carry the
 * listed links or the honest no-link half, facet/ask
 * grammar never becomes an item, and a modifier-only plain
 * neighbour is honest-unlisted, never listed-but-unpriced.
 */

// Pack-form sentence first, as live: the completer's item
// scan meets the 2-pack before the single.
const WAG = [
  '[Edit 2-pack value Dog Cooling Vest] Edit 2-pack value Dog Cooling Vest A$99.95 — two vests, better value.',
  '[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Vest] Dog Cooling Vest A$59.95 for one vest.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Cat Window Hammock price] Cat Window Hammock A$69.95.',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

// Retrieved subset: vest single record crowded out, only the
// pack-form record ranks; the product record (with the
// single variant) ranks for the rescue query.
const WAG_SUBSET = [
  '[Edit 2-pack value Dog Cooling Vest] Product: Edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia.',
].join('\n\n');
const VEST_RECORD =
  '[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest';

// Genuine pack-only product: no single listed anywhere.
const PACK_ONLY = [
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nURL: https://example.com/products/bandana',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://example.com/products/mat',
].join('\n\n');

// Buy basket with no listed urls anywhere.
const NO_LINKS = [
  '[Trail Widget] Product: Trail Widget\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00\nVariant: 2-Pack | Price: USD 18.00',
  '[Trail Gadget] Product: Trail Gadget\nPrice: USD 5.00\nVariant: Default | Price: USD 5.00',
].join('\n\n');

const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Black | Price: USD 89.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nVariant: Default | Price: USD 49.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 79.99\nVariant: Default | Price: USD 79.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99\nVariant: 3-Pack | Price: USD 29.99',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order.',
].join('\n\n');

const WAG_PROFILE: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const ELEC_PROFILE: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };

function ask(message: string, kb: string, profile: any, subset = false) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (q: string) =>
      subset && /\bpack\b/i.test(q) ? `${VEST_RECORD}\n\n${kb}` : kb,
    getBusinessKnowledge: () => (subset ? '' : kb),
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

describe('brain0753 multi-buy quantity-aware pack binding', () => {
  it('exact live shape: qty 1 vest binds single, correct total + links, no facet item', async () => {
    const out = await ask(
      'mujhe 1 cooling vest aur 1 cat window hammock khareedna hai, total aur khareedne ka link do',
      WAG, WAG_PROFILE);
    expect(out.responseText).toContain('A$129.90');
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).not.toContain('169.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
    expect(out.responseText).not.toMatch(/khareedne link|listed nahi hai/);
  });

  it('EN variant: buy one vest and one hammock, total and link', async () => {
    const out = await ask(
      'I want to buy 1 cooling vest and 1 cat window hammock, give me the total and the order link',
      WAG, WAG_PROFILE);
    expect(out.responseText).toContain('A$129.90');
    expect(out.responseText).not.toContain('169.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });

  it('qty 2 vest + hammock still prices the listed 2-pack cheapest', async () => {
    const out = await ask(
      'mujhe 2 cooling vest aur 1 cat window hammock khareedna hai, total aur khareedne ka link do',
      WAG, WAG_PROFILE);
    expect(out.responseText).toContain('A$169.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });

  it('single record outside retrieved subset: rescue binds the single, not the pack', async () => {
    const out = await ask(
      'mujhe 1 cooling vest aur 1 cat window hammock khareedna hai, total aur khareedne ka link do',
      WAG_SUBSET, WAG_PROFILE, true);
    expect(out.responseText).toContain('A$129.90');
    expect(out.responseText).not.toContain('169.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });

  it('genuine pack-only product qty 1: labelled pack total + single-not-listed note', async () => {
    const out = await ask(
      'mujhe 1 cooling bandana aur 1 cooling mat khareedna hai, total batao',
      PACK_ONLY, WAG_PROFILE);
    expect(out.responseText).toContain('A$89.90');
    expect(out.responseText).toMatch(/2-Pack/);
    expect(out.responseText).toMatch(/single listed nahi|single is not listed/i);
  });

  it('buy basket with no listed url: correct total + honest no-link', async () => {
    const out = await ask(
      'I want to buy 1 trail widget and 1 trail gadget, total and order link please',
      NO_LINKS, { companyName: 'Trail Store', businessType: 'retail', industry: 'E-commerce' });
    expect(out.responseText).toContain('$15.00');
    expect(out.responseText).not.toMatch(/https?:\/\//);
    expect(out.responseText).toMatch(/no order link is listed|link yahan listed nahi/i);
  });

  it('completer direct: pack-first KB, canned answer -> single total + links, never 2-pack', () => {
    const completion = verticalDetailCompletion(
      'mujhe 1 cooling vest aur 1 cat window hammock khareedna hai, total aur khareedne ka link do',
      WAG, 'roman-urdu',
      'Ye tafseel mere paas yahan listed nahi hai.');
    const text = completion?.replace || '';
    expect(text).toContain('129.90');
    expect(text).not.toContain('169.90');
    expect(text).not.toMatch(/2-pack value/i);
    expect(text).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });

  it('completer direct: stated total+link basket is never replaced', () => {
    const completion = verticalDetailCompletion(
      'mujhe 1 cooling vest aur 1 cat window hammock khareedna hai, total aur khareedne ka link do',
      WAG, 'roman-urdu',
      'Total A$129.90 hoga. Order yahan se kar sakte hain: https://wagbreeze.store/products/dog-cooling-vest');
    expect(completion?.replace || '').not.toContain('169.90');
  });

  it('completer direct: qty>=2 pack family prices the pack, never singles (brain0953)', () => {
    // Brain0953 supersedes the 0753 null: returning null let
    // the canned-quote branch dump the bundle description
    // instead of a total when the typed builder had not
    // answered. The completer now composes the cheapest
    // pack combination itself; a stated typed total is
    // still never replaced (guard above).
    const completion = verticalDetailCompletion(
      '2 cooling vest aur 1 cat window hammock ka total hoga?',
      WAG, 'roman-urdu',
      'Ye tafseel mere paas yahan listed nahi hai.');
    expect(completion?.replace).toContain('169.90');
    expect(completion?.replace).not.toContain('189.85');
  });
});

describe('brain0753 compound facet naming (alag is grammar, not a product)', () => {
  it('exact live shape: keyboard price + laptop honest unlisted, never "alag"', async () => {
    const out = await ask(
      'laptop aur keyboard dono lene hain, dono ki alag price aur total batao',
      ELEC, ELEC_PROFILE);
    expect(out.responseText).toContain('US$119.99');
    expect(out.responseText).toMatch(/laptop[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/\balag\b[^.]*listed nahi/i);
    expect(out.responseText).not.toContain('39.99');
  });

  it('variant word order: keyboard aur laptop, alag alag price + total', async () => {
    const out = await ask(
      'keyboard aur laptop dono ki alag alag price batao, total bhi',
      ELEC, ELEC_PROFILE);
    expect(out.responseText).toContain('US$119.99');
    expect(out.responseText).toMatch(/laptop[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/\balag\b[^.]*listed nahi/i);
  });

  it('EN variant: separate prices and total, laptop honest', async () => {
    const out = await ask(
      'I want a laptop and a keyboard, tell me the separate price of each and the total',
      ELEC, ELEC_PROFILE);
    expect(out.responseText).toContain('US$119.99');
    expect(out.responseText).toMatch(/laptop[^.]*not listed/i);
    expect(out.responseText).not.toMatch(/separate[^.]*not listed/i);
  });

  it('both listed: stand aur keyboard alag price + total 159.98', async () => {
    const out = await ask(
      'stand aur keyboard dono lene hain, dono ki alag price aur total batao',
      ELEC, ELEC_PROFILE);
    expect(out.responseText).toContain('US$159.98');
    expect(out.responseText).toContain('US$39.99');
    expect(out.responseText).toContain('US$119.99');
  });

  it('unlisted + listed-but-unpriced beside one bound item: both named', () => {
    const reply = buildMultiItemTotalReply(
      'mouse aur speaker aur keyboard dono ka total batao',
      extractProductCards(ELEC, 96), 'roman-urdu', ELEC);
    expect(reply).toContain('US$119.99');
    expect(reply).toMatch(/mouse[^.]*listed nahi/i);
    expect(reply).toMatch(/speaker/i);
  });
});
