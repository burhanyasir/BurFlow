import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { listedVariantSizes } from '../advanced-sales';

/**
 * Sup1432 Team BRAIN: size-range listed binding (1232 future
 * plan candidate, probed real on base 7e84201b). A listed
 * range in prose — "Sizes XS to XL", "available in sizes S
 * to XXL" — bound nowhere: EN+RU single size asks on pet and
 * fashion tenants false-honested "size is not listed here"
 * beside the range, size+colour compounds false-honested
 * both halves ("Colours: Blue, Yellow" list form also
 * unbound in compound completion), price+size compounds
 * carried the price but a false size honest. The unlisted-
 * size path already expanded ranges; listedVariantSizes
 * (sup2232 prose path, compound sizes topic, bare size
 * flow) only knew variant lines, chart rows and [/,-] lists.
 * Class: a size-anchored letter range lists every size
 * between its endpoints; a "Colours:" list is a listed
 * colour line. Generic core, bound record only where the
 * caller scopes it.
 */
const PET_KB = `[Wag Test Pet Store] Pet store in Sydney, Australia, prices in Australian dollars.

[Dog Cooling Vest] Product: Dog Cooling Vest
Price: A$59.95
Details: Soak in water, wring out and wear. Sizes XS to XL. Colours: Blue, Yellow.

[Shipping] Free shipping Australia-wide. Delivery in 7 to 17 days.`;
const PET_NOSIZE = PET_KB.replace(' Sizes XS to XL.', '');
const PET_SIBLING = `${PET_KB}

[Dog Bandana] Product: Dog Bandana
Price: A$19.95
Details: Cotton bandana for dogs.`;
const FASHION_KB = `[Maison Test] Fashion boutique in Berlin, prices in euros.

[Summer Dress] Product: Summer Dress
Price: EUR 79
Details: Light cotton dress. Available in sizes S to XXL. Colours: Red, Green.

[Shipping] Delivery in 3 to 5 days.`;

const profiles: any = {
  pet: { companyName: 'Wag Test', businessType: 'ecommerce', industry: 'Pet store' },
  fashion: { companyName: 'Maison Test', businessType: 'fashion', industry: 'Fashion boutique' },
};
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|tafseel mere paas/i;
const FALSE_SIZE = /size .*not listed|size yahan listed nahi/i;
const FALSE_COLOUR = /colour options .*not listed|colour options yahan listed nahi/i;

describe('sup1432 size-range listed binding', () => {
  it('EN single size ask quotes the expanded range (pet)', async () => {
    const r: any = await ask('What sizes does the cooling vest come in?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
    expect(r.responseText).not.toMatch(CANNED);
  });
  it('RU single size ask quotes the expanded range (pet)', async () => {
    const r: any = await ask('Cooling vest ke sizes kya hain?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
  });
  it('EN size+colour compound answers both halves', async () => {
    const r: any = await ask('What sizes and colours does the cooling vest come in?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).toMatch(/Blue, Yellow/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
    expect(r.responseText).not.toMatch(FALSE_COLOUR);
  });
  it('RU size+colour compound answers both halves', async () => {
    const r: any = await ask('Cooling vest ke sizes aur colours kya hain?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).toMatch(/Blue, Yellow/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
    expect(r.responseText).not.toMatch(FALSE_COLOUR);
  });
  it('EN price+size compound carries price and listed sizes', async () => {
    const r: any = await ask('What is the price and what sizes does the cooling vest come in?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/59\.95/);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
  });
  it('RU price+size compound carries price and listed sizes', async () => {
    const r: any = await ask('Cooling vest ka price kitna hai aur sizes kya hain?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/59\.95/);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
  });
  it('fashion range S to XXL expands on single ask', async () => {
    const r: any = await ask('What sizes does the summer dress come in?', FASHION_KB, profiles.fashion);
    expect(r.responseText).toMatch(/S, M, L, XL, XXL/);
    expect(r.responseText).not.toMatch(FALSE_SIZE);
  });
  it('fashion RU size+colour compound answers both halves', async () => {
    const r: any = await ask('Summer dress ke sizes aur colours kya hain?', FASHION_KB, profiles.fashion);
    expect(r.responseText).toMatch(/S, M, L, XL, XXL/);
    expect(r.responseText).toMatch(/Red, Green/);
    expect(r.responseText).not.toMatch(FALSE_COLOUR);
  });
  it('bare available-sizes ask lists the range', async () => {
    const r: any = await ask('What sizes are available?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
  });
  it('unlisted sizes stay honest (no invented range)', async () => {
    const r: any = await ask('What sizes does the cooling vest come in?', PET_NOSIZE, profiles.pet);
    expect(r.responseText).toMatch(FALSE_SIZE);
    expect(r.responseText).not.toMatch(/XS, S, M, L, XL/);
  });
  it('sibling without sizes does not borrow the vest range', async () => {
    const r: any = await ask('What sizes does the dog bandana come in?', PET_SIBLING, profiles.pet);
    expect(r.responseText).not.toMatch(/XS, S, M, L, XL/);
  });
  it('asked size outside the range is named as not listed', async () => {
    const r: any = await ask('Do you have the cooling vest in XXL?', PET_KB, profiles.pet);
    expect(r.responseText).toMatch(/XXL is not a listed size/);
    expect(r.responseText).toMatch(/XS, S, M, L, XL/);
  });
  it('binder: hyphen, en-dash, variant and reversed range forms', () => {
    expect(listedVariantSizes('Details: Sizes XS-XL available.'))
      .toEqual(['XS', 'S', 'M', 'L', 'XL']);
    expect(listedVariantSizes('Details: sizes S–XXL.'))
      .toEqual(['S', 'M', 'L', 'XL', 'XXL']);
    expect(listedVariantSizes('Variant: M-XL'))
      .toEqual(['M', 'L', 'XL']);
    expect(listedVariantSizes('Details: XS to XL sizes in stock.'))
      .toEqual(['XS', 'S', 'M', 'L', 'XL']);
  });
  it('binder: unanchored letter pairs and measurements never bind', () => {
    expect(listedVariantSizes('Details: Grade A to B quality, 5 to 10 kg dogs.'))
      .toEqual([]);
    expect(listedVariantSizes('Details: Soak in water and wear.'))
      .toEqual([]);
  });
});
