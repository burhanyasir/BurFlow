import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractProductCards, singleVariantPrice } from '../advanced-sales';

/**
 * Brain9 — live KB shape residuals (2026-12-20, after brain6/7/8
 * shipped). Brain6 fixtures were one tidy record per product; the
 * live tenant KB is ~200 chunks: PDP prose + JSON-LD + feed
 * records split across chunks (all Singles, then all 2-Packs),
 * heat guides, privacy/terms pages. Ranked top-6 and the dump
 * budget crowded the decisive lines out:
 *  1. typed "well, how much is the cooling vest?" -> A$99.95
 *     (2-pack) instead of A$59.95 single; chip/RU were correct.
 *  2. "garmi mein vest safe hai?" -> canned decline.
 *  3. "Karachi deliver karte ho?" -> no Australia-only decline,
 *     unqualified free-shipping line.
 * Fixtures below keep that shape. All fixes generic/KB-driven.
 */
const VEST_HEAD = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'URL: https://shop.example/products/dog-cooling-vest',
  'Description: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on. The 2-pack means one can be on your dog while the other is being re-wet or washed.',
].join('\n');
const VEST_VARIANTS = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
  'Variant: S / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
].join('\n');
const VEST_PACK_ONLY = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: S / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const HARNESS = [
  '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release',
  'Price: AUD 59.95',
  'Variant: Yellow | Price: AUD 59.95 | Availability: In stock',
  'Variant: Blue | Price: AUD 59.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const GUIDES = [
  '[Summer Heat Checklist — WagBreeze Australia] Summer heat checklist: shade, drinking water, rest breaks, never leave a dog in a hot car, walk in cooler parts of the day.',
  '[Dog heat safety in an Aussie summer — WagBreeze Australia] Heat safety: watch for heavy panting, drooling, restlessness. Move to shade, offer water, contact your vet if your dog seems unwell in the heat.',
  '[Frozen paw treats — WagBreeze Australia] Frozen treats are an easy summer enrichment idea for hot days.',
].join('\n\n');
const SHIPPING = '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided.';
const FREE_ONLY = '[FAQ — WagBreeze Australia] Shipping is free — there is no shipping charge at checkout.';
const PROFILE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(
  message: string,
  opts: { ranked?: string; dump?: string; retrieve?: (q: string) => string; profile?: any } = {},
) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (q: string) =>
      opts.retrieve ? opts.retrieve(q) : (opts.ranked ?? ''),
    getBusinessKnowledge: () => opts.dump ?? '',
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? PROFILE,
  } as any) as Promise<any>;
}

describe('brain9-1: single price binding, live chunk order', () => {
  it('variant chunk before head chunk still yields the single price', () => {
    const cards = extractProductCards(`${VEST_VARIANTS}\n\n${VEST_HEAD}\n\n${HARNESS}`, 96);
    const vest = cards.find((c) => c.title.includes('Cooling Vest —'))!;
    expect(singleVariantPrice(vest)).toBe('A$59.95');
  });

  it.each([
    'How much is the cooling vest?',
    'well, how much is the cooling vest?',
    'cooling vest kitne ki hai?',
  ])('chip/typed/RU parity: %s -> A$59.95, never pack', async (message) => {
    const kb = [BUNDLE, MAT, HARNESS, VEST_VARIANTS, VEST_HEAD, SHIPPING].join('\n\n');
    const out = await ask(message, { ranked: kb, dump: kb });
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });

  it('"well, how much is the cooling vest?" pack-only ranked+dump: targeted single retrieval wins', async () => {
    const out = await ask('well, how much is the cooling vest?', {
      dump: [BUNDLE, MAT, SHIPPING].join('\n\n'),
      retrieve: (q) => (/single/.test(q)
        ? [VEST_VARIANTS, VEST_HEAD].join('\n\n')
        : [VEST_PACK_ONLY, BUNDLE].join('\n\n')),
    });
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });

  it('pack price is never headlined as the product price when no single evidence exists', async () => {
    const out = await ask('well, how much is the cooling vest?', {
      dump: [BUNDLE, SHIPPING].join('\n\n'),
      retrieve: () => [VEST_PACK_ONLY, BUNDLE].join('\n\n'),
    });
    // Honest pack-labelled answer, not "The vest is A$99.95".
    expect(out.responseText).toMatch(/2-pack/i);
    expect(out.responseText).not.toMatch(/^The Dog Cooling Vest[^.]*is A\$99\.95\.$/);
    expect(out.responseText).not.toMatch(CANNED);
  });

  it('generic: other store, filler + pack-only ranked binds its single', async () => {
    const kurtaPack = '[Cotton Kurta] Product: Cotton Kurta\nVariant: M / 2-Pack | Price: USD 49.99 | Availability: In stock';
    const kurtaSingle = '[Cotton Kurta] Product: Cotton Kurta\nPrice: USD 29.99 - USD 49.99\nVariant: M / Single | Price: USD 29.99 | Availability: In stock\nVariant: M / 2-Pack | Price: USD 49.99 | Availability: In stock';
    const out = await ask('well, how much is the cotton kurta?', {
      profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' },
      dump: '[Shipping Policy] Shipping is free Pakistan-wide.',
      retrieve: (q) => (/single/.test(q) ? kurtaSingle : kurtaPack),
    });
    expect(out.responseText).toMatch(/29\.99/);
    expect(out.responseText).not.toMatch(/49\.99/);
  });
});

describe('brain9-2: Roman Urdu heat safety, guides-only ranked', () => {
  it('"garmi mein vest safe hai?" grounded vest single in RU, never canned', async () => {
    const out = await ask('garmi mein vest safe hai?', {
      dump: [MAT, BUNDLE, SHIPPING].join('\n\n'),
      retrieve: (q) => (/price/.test(q) && /cooling/.test(q)
        ? [VEST_VARIANTS, VEST_HEAD, MAT].join('\n\n')
        : GUIDES),
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cooling Vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|64\.95/);
    expect(out.responseText).toMatch(/\b(hai|ke liye|bata dein)\b/i);
  });

  it('named form binds: vest ask never answers the cooling mat', async () => {
    const kb = [GUIDES, MAT, VEST_VARIANTS, VEST_HEAD].join('\n\n');
    const out = await ask('garmi mein vest safe hai?', { ranked: GUIDES, dump: kb });
    expect(out.responseText).toMatch(/Cooling Vest —/);
    expect(out.responseText).not.toMatch(/Cooling Mat/);
  });
});

describe('brain9-3: named destination scope from dump shipping lines', () => {
  it('"Karachi deliver karte ho?" explicit Australia-only decline, qualified free line', async () => {
    const out = await ask('Karachi deliver karte ho?', {
      ranked: FREE_ONLY,
      dump: [FREE_ONLY, SHIPPING].join('\n\n'),
    });
    expect(out.responseText).toMatch(/Karachi/);
    expect(out.responseText).toMatch(/sirf Australia/);
    expect(out.responseText).not.toMatch(/7-17|dispatch ho jata/);
    // Free shipping, when mentioned, is scope-qualified.
    expect(out.responseText).not.toMatch(/^Shipping free hai/m);
    expect(out.responseText).toMatch(/Australia mein shipping free|free shipping sirf Australia/);
  });

  it('chip "Do you ship to Australia?" explicit yes with scope', async () => {
    const out = await ask('Do you ship to Australia?', {
      ranked: FREE_ONLY,
      dump: [FREE_ONLY, SHIPPING].join('\n\n'),
    });
    expect(out.responseText).toMatch(/Yes/i);
    expect(out.responseText).toMatch(/Australia/);
  });
});
