import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 0753 (2026-12-28): named listed-product care ask missed
 * its own KB care line. "How do I wash the cooling vest?" /
 * "Cooling vest ko wash kese karoon?" answered "washing
 * guidance is not listed" + price although the vest's own
 * record lists "Hand wash cold and air dry." — the two
 * everyday-paraphrase wash branches only bound a care line
 * that repeats the product name in the sentence (or sits under
 * a generic care heading), never a care line inside the asked
 * product's own record / under its own heading, which is how
 * scanner KBs actually store care. Bare "How do I wash it?"
 * answered fine via productCareReply, which binds own-record.
 * Same class: furniture "wipe clean with a damp cloth" was
 * invisible to the care-line vocabulary (only "do not bleach"
 * quoted; RU saaf ask declined outright).
 * Fix: shared own-record care-line binding for both branches
 * (own record / own heading / line naming the product /
 * generic care heading; a sibling record's care never binds)
 * + wipe-clean/clean-with care vocabulary.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nHand wash cold and air dry. Free shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.\n[Products] Product: Lick Mat\nPrice: AUD 19.95\nWash after each use with warm soapy water.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nMachine wash cold on gentle cycle. Sizes S, M, L available. Returns within 30 days.\n[Products] Product: Silk Scarf\nPrice: EUR 39.95\nDry clean only.' },
  furniture: { profile: { companyName: 'OakHome', businessType: 'furniture store' },
    kb: '[Products] Product: Oak Dining Table\nPrice: GBP 499\nWipe clean with a damp cloth. Do not use bleach. Delivery within 7 days.\n[Products] Product: Leather Sofa\nPrice: GBP 899\nCondition the leather every six months.' },
  petHeading: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Dog Cooling Vest] Price: AUD 59.95. Hand wash cold and air dry. Free shipping Australia-wide.\n[Lick Mat] Price: AUD 19.95. Wash after each use.' },
  petNamed: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nWash the cooling vest by hand in cold water and air dry. Free shipping Australia-wide.' },
  petSiblingOnly: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.\n[Products] Product: Lick Mat\nPrice: AUD 19.95\nHand wash cold and air dry.' },
  petNoCare: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0753', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const NOT_LISTED = /not listed|listed nahi/i;
const CANNED = /temporarily unavailable/i;

describe('0753 named care ask binds own-record care line', () => {
  it('pet/fashion own-record wash line quoted EN + RU, chip-shape typed', async () => {
    const cases: [string, string, RegExp][] = [
      ['pet', 'How do I wash the cooling vest?', /hand wash cold/i],
      ['pet', 'Cooling vest ko wash kese karoon?', /hand wash cold/i],
      ['pet', 'Vest dhona kese hai?', /hand wash cold/i],
      ['petHeading', 'How do I wash the cooling vest?', /hand wash cold/i],
      ['fashion', 'How do I wash the summer dress?', /machine wash cold/i],
      ['fashion', 'Summer dress dhona kese hai?', /machine wash cold/i],
      ['fashion', 'How do I wash the silk scarf?', /dry clean only/i],
    ];
    for (const [k, q, want] of cases) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(want);
      expect(text, `${k}: ${q} false not-listed`).not.toMatch(NOT_LISTED);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('furniture wipe-clean line quoted EN + RU saaf ask', async () => {
    for (const q of ['How do I clean the oak dining table?',
      'Oak dining table ko saaf kese karoon?', 'Table saaf kese karoon?']) {
      const text = await ask(T.furniture, q);
      expect(text, q).toMatch(/wipe clean with a damp cloth/i);
      expect(text, `${q} false not-listed`).not.toMatch(NOT_LISTED);
      expect(text, `${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);
});

describe('0753 guards: sibling/no care stays honest, named-line + pronoun unchanged', () => {
  it('sibling-only and no-care records decline honest, never quote sibling care', async () => {
    for (const [k, q] of [
      ['petSiblingOnly', 'How do I wash the cooling vest?'],
      ['petSiblingOnly', 'Cooling vest ko wash kese karoon?'],
      ['petNoCare', 'How do I wash the cooling vest?'],
      ['pet', 'How do I wash the cat food?'],
    ] as [string, string][]) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(/not listed|listed nahi|don't have that in the details/i);
      expect(text, `${k}: ${q} sibling leak`).not.toMatch(/hand wash cold/i);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('care line naming the product and bare pronoun still answer', async () => {
    const named = await ask(T.petNamed, 'How do I wash the cooling vest?');
    expect(named).toMatch(/wash the cooling vest by hand/i);
    const namedRu = await ask(T.petNamed, 'Cooling vest ko wash kese karoon?');
    expect(namedRu).toMatch(/wash the cooling vest by hand/i);
    const pronoun = await ask(T.pet, 'How do I wash it?');
    expect(pronoun).toMatch(/hand wash cold/i);
  }, 90000);
});
