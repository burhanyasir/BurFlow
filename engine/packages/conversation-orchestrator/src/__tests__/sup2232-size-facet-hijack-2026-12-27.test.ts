import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Supervisor 2232 Team1 BRAIN (2026-12-27): size-facet hijack pair
 * left by decline-2153 hunt.
 *  - fashion "What sizes do your car tyres come in?" -> dress sizes
 *    S/M/L (no decline): an unlisted item's size ask hijacked by
 *    the listed product's size facet.
 *  - inverse "What sizes does the summer dress come in?" ->
 *    wrongly declined ("size not listed") though S/M/L listed and
 *    bare "What sizes are available?" answers.
 *  - pet size-help similarly hijacks car-tyres ask.
 * Generic class: a size ask must bind to the item it names;
 * named listed item -> its sizes, named unlisted item -> honest
 * decline, bare/generic size ask -> existing size flow.
 */
const T: any = {
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes XS, S, M, L, XL available. Free shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  electronics: { profile: { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' },
    kb: '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days.' },
  furniture: { profile: { companyName: 'Oakline Furniture', businessType: 'furniture store', domain: 'oakline.myshopify.com' },
    kb: '[Products] Product: Oak Dining Table\nPrice: GBP 349\n5-year warranty included. Free delivery over GBP 500, otherwise GBP 29. Returns within 14 days.' },
  multi: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available.\nProduct: Wireless Headphones\nPrice: EUR 89.95\nBluetooth 5.3, 40-hour battery.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'sup2232', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

const HONEST = /not listed|isn't listed|listed nahi|don't have|won't guess|will not guess|won't invent|not sold/i;

describe('sup2232 size-facet: named listed item gets its sizes (chip+typed EN/RU)', () => {
  it('fashion named dress sizes EN typed + chip payload', async () => {
    for (const q of ['What sizes does the summer dress come in?', 'Which size should I choose?', 'What sizes are available?']) {
      const r = await ask(T.fashion, q);
      expect(r.text, q).toMatch(/S.*M.*L|S, M, L/);
      expect(r.text, q).not.toMatch(HONEST);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('fashion named dress sizes RU typed', async () => {
    const r = await ask(T.fashion, 'summer dress ke sizes konsay hain?');
    expect(r.text).toMatch(/S.*M.*L|S, M, L/);
    expect(r.text).not.toMatch(HONEST);
  }, 60000);
  it('pet named vest sizes EN/RU', async () => {
    const en = await ask(T.pet, 'What sizes does the dog cooling vest come in?');
    expect(en.text).toMatch(/XS/); expect(en.text).not.toMatch(HONEST);
    const ru = await ask(T.pet, 'cooling vest ke sizes konsay hain?');
    expect(ru.text).toMatch(/XS/); expect(ru.text).not.toMatch(HONEST);
  }, 60000);
});

describe('sup2232 size-facet: named unlisted item honest decline, zero hijack', () => {
  it('car tyres / wedding cake / laptop size asks decline, no listed sizes leaked as theirs', async () => {
    const cases: [string, string][] = [
      ['fashion', 'What sizes do your car tyres come in?'],
      ['pet', 'What sizes do your car tyres come in?'],
      ['fashion', 'What sizes does the wedding cake come in?'],
      ['electronics', 'What sizes does the sofa come in?'],
      ['furniture', 'What sizes do your car tyres come in?'],
    ];
    for (const [k, q] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(HONEST);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('RU unlisted size ask declines in RU', async () => {
    const r = await ask(T.fashion, 'car tyres ke sizes konsay hain?');
    expect(r.text).toMatch(/listed nahi/i);
  }, 60000);
  it('guards: bare size, wrong-size exchange, which-size chip keep flow', async () => {
    const bare = await ask(T.fashion, 'What sizes are available?');
    expect(bare.text).not.toMatch(HONEST);
    const exch = await ask(T.pet, 'Can I exchange a size?');
    expect(exch.text).toMatch(/30 days/);
    const chip = await ask(T.pet, 'Which size should I choose?');
    expect(chip.text).not.toMatch(HONEST);
    expect(chip.text.toLowerCase()).not.toContain('temporarily unavailable');
    // Sibling guard: dress sizes must not bind to headphones.
    const sib = await ask(T.multi, 'What sizes does the wireless headphones come in?');
    expect(sib.text).not.toMatch(/S, M, L/);
    const own = await ask(T.multi, 'What sizes does the summer dress come in?');
    expect(own.text).toMatch(/S, M, L/);
  }, 60000);
});
