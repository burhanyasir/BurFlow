import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup0232 Team1 (2026-12-27): gift-wrap facet compound
 * misroute. Candidate from fix0153 probe: "Can I get the
 * candle gift wrapped? What is the charge?" answered the
 * direct-gift-shipping honest although "Gift wrap available
 * for an extra USD 5" was listed. The gift-wrap gate only
 * matched "gift wrap / gift wrapping / wrapping / wrap kar",
 * so the whole typed facet class in its other surface forms
 * (gift wrapped, gift-wrap, wrap X as a gift, tohfe ke liye
 * wrap) fell through to gift-shipping. One typed facet: a
 * gift-wrap service ask (EN+RU, availability or charge,
 * compound included) binds the listed gift-wrap line —
 * store-policy line or the asked record's own line, never a
 * sibling product's wrap line — and unpublished wrap
 * declines facet-named, never as direct gift shipping.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi/i;
const SHIP_MISROUTE = /direct gift shipping|gift direct bhejne|recipient's delivery address at checkout|lene wale ke address par bhejna/i;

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
    tenantId: 'sup0232-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const giftShop = { companyName: 'GlowStore', businessType: 'gift store', domain: 'glow.example' };

const KB = [
  '[Scented Candle] Product: Scented Candle\nPrice: USD 24\nSoy wax candle, 40 hours burn time.',
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 18\nHandmade ceramic mug, 350ml.',
  '[Policies] Gift wrap available for an extra USD 5.',
].join('\n\n');

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup0232 gift-wrap facet', () => {
  it('compound gift wrapped + charge: listed USD 5 quoted, no shipping misroute', async () => {
    const r = await ask(giftShop, KB,
      'Can I get the candle gift wrapped? What is the charge?');
    expectClean(r, 'compound');
    expect(r).toMatch(/gift wrap/i);
    expect(r).toMatch(/USD 5|5 dollars|\$5/);
    expect(r).not.toMatch(SHIP_MISROUTE);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('hyphenated gift-wrap charges ask binds the listed line', async () => {
    const r = await ask(giftShop, KB,
      'What are the gift-wrap charges for the candle?');
    expectClean(r, 'hyphen ask');
    expect(r).toMatch(/USD 5|\$5/);
    expect(r).not.toMatch(SHIP_MISROUTE);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('wrap-as-a-gift paraphrase binds the listed line', async () => {
    const r = await ask(giftShop, KB,
      'Can you wrap the candle as a gift? How much extra is that?');
    expectClean(r, 'wrap as gift');
    expect(r).toMatch(/USD 5|\$5/);
    expect(r).not.toMatch(SHIP_MISROUTE);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('RU gift wrapped + charges binds the listed line', async () => {
    const r = await ask(giftShop, KB,
      'candle ko gift wrapped kar dein, charges kitne hain?');
    expectClean(r, 'ru wrapped');
    expect(r).toMatch(/USD 5|\$5/);
    expect(r).not.toMatch(SHIP_MISROUTE);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('RU tohfe ke liye wrap binds the listed line', async () => {
    const r = await ask(giftShop, KB,
      'tohfe ke liye candle wrap kar dein, kitna charge hoga?');
    expectClean(r, 'ru tohfa wrap');
    expect(r).toMatch(/USD 5|\$5/);
    expect(r).not.toMatch(SHIP_MISROUTE);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('hyphenated KB line (gift-wrap service) is found by a wrapping ask', async () => {
    const kb = KB.replace('Gift wrap available for an extra USD 5.',
      'Gift-wrap service is USD 5 per item.');
    const r = await ask(giftShop, kb, 'How much is gift wrapping?');
    expectClean(r, 'hyphen kb');
    expect(r).toMatch(/USD 5|\$5/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('unlisted wrap: facet-named honest, never direct-shipping honest', async () => {
    const kb = KB.replace('\n\n[Policies] Gift wrap available for an extra USD 5.', '');
    const r = await ask(giftShop, kb,
      'Can I get the candle gift wrapped? What is the charge?');
    expectClean(r, 'unlisted');
    expect(r).toMatch(/gift wrap|gift wrapping/i);
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/direct gift shipping is not listed/i);
  }, 60000);

  it('sibling guard: mug-only wrap line never binds to the candle', async () => {
    const kb = [
      '[Scented Candle] Product: Scented Candle\nPrice: USD 24\nSoy wax candle, 40 hours burn time.',
      '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 18\nGift wrap available for the ceramic mug for USD 3.',
    ].join('\n\n');
    const r = await ask(giftShop, kb,
      'Can I get the candle gift wrapped? What is the charge?');
    expectClean(r, 'sibling');
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/USD 3|\$3/);
    const mug = await ask(giftShop, kb,
      'Can I get the ceramic mug gift wrapped? What is the charge?');
    expectClean(mug, 'sibling own');
    expect(mug).toMatch(/USD 3|\$3/);
    expect(mug).not.toMatch(HONEST);
  }, 60000);

  it('controls: plain price, direct gift shipping and gift card untouched', async () => {
    const p = await ask(giftShop, KB, 'What is the price of the scented candle?');
    expectClean(p, 'price control');
    expect(p).toMatch(/24/);
    expect(p).not.toMatch(/gift wrap/i);
    const shipKb = `${KB}\n\n[Shipping] We ship Australia-wide. Free shipping on all orders.`;
    const s = await ask(giftShop, shipKb,
      "Can you send the candle as a gift directly to my sister's address in Perth?");
    expectClean(s, 'ship control');
    expect(s).toMatch(/Perth|Australia|address/i);
    expect(s).not.toMatch(/USD 5/);
    const c = await ask(giftShop, KB, 'Do you sell gift cards?');
    expectClean(c, 'card control');
    expect(c).toMatch(/gift card/i);
    expect(c).not.toMatch(/USD 5/);
    const neg = await ask(giftShop, KB,
      'Gift wrap nahi chahiye, candle ki price kya hai?');
    expectClean(neg, 'negated wrap control');
    expect(neg).toMatch(/24/);
    expect(neg).not.toMatch(/USD 5/);
  }, 60000);
});
