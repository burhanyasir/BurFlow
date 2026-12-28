import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Supervisor 0232 Team1 BRAIN (2026-12-28): policy-facet hijack,
 * named next candidate from hunt0153 brain (generic overview
 * a1b43b7f not in base — no overlap). Sibling of sup2232
 * size-facet: a policy ask (warranty/return/shipping/delivery/
 * exchange) naming an UNLISTED item must not be answered with
 * the listed product's policy facet; named listed item keeps
 * its policy; bare policy asks keep existing flow.
 */
const T: any = {
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes XS, S, M, L, XL available. Free shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  electronics: { profile: { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' },
    kb: '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days. 1-year warranty included.' },
  furniture: { profile: { companyName: 'Oakline Furniture', businessType: 'furniture store', domain: 'oakline.myshopify.com' },
    kb: '[Products] Product: Oak Dining Table\nPrice: GBP 349\n5-year warranty included. Free delivery over GBP 500, otherwise GBP 29. Returns within 14 days.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'sup0232', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

const HONEST = /not listed|isn't listed|listed nahi|don't have|won't guess|will not guess|won't invent|not sold/i;

describe('sup0232 policy-facet: named unlisted item honest decline, zero hijack', () => {
  it('furniture warranty/return for laptop declines, no table policy leaked', async () => {
    for (const q of ['What warranty does the laptop come with?', 'Can I return the laptop if I change my mind?', 'What is the return policy for the laptop?']) {
      const r = await ask(T.furniture, q);
      expect(r.text, q).toMatch(HONEST);
      expect(r.text, q).not.toMatch(/5-year|14 days/);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('electronics shipping for sofa declines, no headphones shipping leaked', async () => {
    for (const q of ['How much is shipping for the sofa?', 'Do you deliver the sofa to my home?', 'What warranty does the sofa come with?']) {
      const r = await ask(T.electronics, q);
      expect(r.text, q).toMatch(HONEST);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('pet exchange for cat food declines, no vest exchange leaked', async () => {
    for (const q of ['Can I exchange the cat food if my cat does not like it?', 'How much is shipping for the cat food?']) {
      const r = await ask(T.pet, q);
      expect(r.text, q).toMatch(HONEST);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('fashion shipping/returns for car tyres declines, no dress policy leaked', async () => {
    for (const q of ['How much is shipping for the car tyres?', 'Can I return the car tyres within 30 days?']) {
      const r = await ask(T.fashion, q);
      expect(r.text, q).toMatch(HONEST);
      expect(r.text, q).not.toMatch(/6\.95/);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
  it('RU unlisted policy ask declines in RU', async () => {
    const r = await ask(T.furniture, 'laptop ki warranty kitni hai?');
    expect(r.text).toMatch(/listed nahi/i);
  }, 60000);
});

describe('sup0232 policy-facet guards: listed item + bare policy keep flow', () => {
  it('listed-item policy answers stay', async () => {
    const cases: [string, string, RegExp][] = [
      ['furniture', 'What warranty does the oak dining table come with?', /5-year|5 year/],
      ['furniture', 'Can I return the oak dining table?', /14 days/],
      ['electronics', 'How much is shipping for the wireless headphones?', /free shipping/i],
      ['pet', 'Can I exchange the dog cooling vest if the size is wrong?', /30 days/],
      ['fashion', 'How much is shipping for the summer dress?', /6\.95|free shipping over/i],
      ['fashion', 'Can I return the summer dress?', /30 days/],
    ];
    for (const [k, q, re] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(re);
      expect(r.text, `${k}: ${q}`).not.toMatch(/is not listed here, so its/);
    }
  }, 60000);
  it('bare policy asks keep existing flow (chip payloads)', async () => {
    const cases: [string, string][] = [
      ['furniture', 'What is your warranty policy?'],
      ['fashion', 'What is your return policy?'],
      ['pet', 'How much is shipping?'],
      ['pet', 'Can I exchange a size?'],
      ['electronics', 'Do you offer free shipping?'],
    ];
    for (const [k, q] of cases) {
      const r = await ask(T[k], q);
      expect(r.text.length, `${k}: ${q}`).toBeGreaterThan(10);
      expect(r.text, `${k}: ${q}`).not.toMatch(/is not listed here, so its/);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);
});
