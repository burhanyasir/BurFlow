import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0632 Team1 brain (2026-12-27): product spec facets
 * listed but missed. Dimensions named on a product whose
 * record lists them answered false-honest "not listed"
 * (the brain53 dimensions block never read the own record),
 * "how much does X weigh" dropped to price-only, RU size
 * ask price-only beside listed dimensions, and "compatible
 * with <accessory>" was hijacked by the rain usage-safety
 * shape. One typed spec-facet class in the brain53 block:
 * dimensions/size, weight and compatibility asks bind the
 * asked record's own spec line (never a sibling's), quoted
 * with price; unlisted stays facet-named honest; a size ask
 * with no dimension line falls through to size handling.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi/i;

async function ask(profile: any, kb: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0632-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const store = { companyName: 'Home Store', businessType: 'ecommerce', domain: 'home.example' };
const TABLES = '[Products] Oak Dining Table USD 499. Dimensions are 180 x 90 x 75 cm. Weight is 42 kg. Fits 6 chairs.\n\n[Products] Pine Coffee Table USD 199. Dimensions are 110 x 60 x 45 cm. Weight is 18 kg.';
const PACK = '[Products] Trail Backpack USD 89. Capacity 40 litres. Compatible with the Rain Cover Pro. Weight 1.2 kg.\n\n[Products] City Backpack USD 69. Weight 0.8 kg.';
const VEST = '[Products] Cooling Vest USD 59.95. Sizes XS, S, M, L, XL.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('hunt0632 spec facets (dimensions/weight/compatibility)', () => {
  it('dimensions named / RU size / compound quote own listed dimensions, sibling never', async () => {
    for (const q of ['What are the dimensions of the oak dining table?',
      'oak dining table ka size kya hai?',
      'oak dining table ki lambai chorai kya hai?']) {
      const r = await ask(store, TABLES, q);
      expectClean(r, q);
      expect(r, q).toMatch(/180 x 90 x 75 cm/);
      expect(r, q).not.toMatch(/110 x 60/);
      expect(r, q).not.toMatch(HONEST);
    }
    const pine = await ask(store, TABLES, 'What are the dimensions of the pine coffee table?');
    expectClean(pine, 'pine dims');
    expect(pine).toMatch(/110 x 60 x 45 cm/);
    expect(pine).not.toMatch(/180 x 90/);
    const compound = await ask(store, TABLES,
      'How much is the oak dining table and what are its dimensions?');
    expectClean(compound, 'compound');
    expect(compound).toMatch(/499/);
    expect(compound).toMatch(/180 x 90 x 75 cm/);
    const chip = await ask(store, TABLES, 'Dimensions');
    expectClean(chip, 'chip');
    expect(chip).toMatch(/cm/);
    expect(chip).not.toMatch(HONEST);
  }, 60000);

  it('weight named / RU wazan quotes own listed weight, sibling never', async () => {
    for (const q of ['How much does the oak dining table weigh?',
      'What is the weight of the oak dining table?',
      'oak dining table ka wazan kitna hai?']) {
      const r = await ask(store, TABLES, q);
      expectClean(r, q);
      expect(r, q).toMatch(/42 kg/);
      expect(r, q).not.toMatch(/18 kg/);
      expect(r, q).not.toMatch(HONEST);
    }
    const pack = await ask(store, PACK, 'How much does the trail backpack weigh?');
    expectClean(pack, 'pack weight');
    expect(pack).toMatch(/1\.2 kg/);
    expect(pack).not.toMatch(/0\.8 kg/);
  }, 60000);

  it('compatibility binds own listed pairing, not rain-usage honest', async () => {
    const r = await ask(store, PACK, 'Is the trail backpack compatible with the rain cover pro?');
    expectClean(r, 'compat');
    expect(r).toMatch(/Rain Cover Pro/);
    expect(r).not.toMatch(/That use/i);
    expect(r).not.toMatch(HONEST);
    const ru = await ask(store, PACK, 'trail backpack rain cover pro ke saath chalega?');
    expectClean(ru, 'compat ru');
    expect(ru).toMatch(/Rain Cover Pro/);
    expect(ru).not.toMatch(HONEST);
  }, 60000);

  it('guards: unlisted spec honest, clothing size falls through, controls untouched', async () => {
    const u = await ask(store, '[Products] Ceramic Vase USD 45. Handmade stoneware.',
      'What are the dimensions of the ceramic vase?');
    expectClean(u, 'unlisted dims');
    expect(u).toMatch(/dimensions/i);
    expect(u).toMatch(HONEST);
    const uw = await ask(store, '[Products] Ceramic Vase USD 45. Handmade stoneware.',
      'How much does the ceramic vase weigh?');
    expectClean(uw, 'unlisted weight');
    expect(uw).toMatch(/weight|wazan/i);
    expect(uw).toMatch(HONEST);
    const uc = await ask(store, PACK, 'Is the city backpack compatible with the rain cover pro?');
    expectClean(uc, 'unlisted compat');
    expect(uc).toMatch(/compatib/i);
    expect(uc).toMatch(HONEST);
    expect(uc).not.toMatch(/Compatible with the Rain Cover Pro\./);
    const size = await ask(store, VEST, 'cooling vest ka size kya hai?');
    expectClean(size, 'vest size');
    expect(size).toMatch(/XS|size/i);
    const price = await ask(store, TABLES, 'How much is the oak dining table?');
    expectClean(price, 'price control');
    expect(price).toMatch(/499/);
  }, 60000);
});
