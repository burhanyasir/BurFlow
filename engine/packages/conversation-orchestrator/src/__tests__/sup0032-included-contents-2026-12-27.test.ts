import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup0032 (2026-12-27): included-contents / in-the-box facet.
 * Probe on base 6cb8752b: "what is included in the box with
 * the sonic headphones?" shipped price + "what else is
 * included is not listed" even when the own record lists
 * "In the box: headphones, USB-C cable and carry case";
 * "does it come with a charger?" shipped the price only
 * listed ("Charger not included") and unlisted alike;
 * "come with a charging dock?" beside "sold separately"
 * was hijacked by a power-details honest; RU box/charger
 * asks shipped price + generic included honest beside the
 * listed contents; compound price+charger dropped the
 * charger half. One typed facet class: box/item-included
 * asks bind the asked record's own contents line (sibling
 * contents never bind, negated lines quoted verbatim),
 * unpublished contents decline facet-named EN+RU — never
 * price-only, never a false not-listed beside listed
 * contents. Warranty/shipping/assembly/tax/free-item and
 * plain-price shapes keep their own facets.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const ORDER_PUSH = /search for the|complete the order|order link|share your email or phone/i;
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
    tenantId: 'sup0032-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const elec = { companyName: 'VoltShop', businessType: 'electronics store', domain: 'volt.example' };
const furn = { companyName: 'OakHome', businessType: 'furniture store', domain: 'oak.example' };
const box = '[Products] Product: Sonic Headphones\nPrice: USD 129\nIn the box: headphones, USB-C cable and carry case. Charger not included.';
const plain = '[Products] Product: Sonic Headphones\nPrice: USD 129\nBluetooth 5.3, 40 hours playback.';
const sibling = '[Products] Product: Sonic Headphones\nPrice: USD 129\nBluetooth 5.3.\n[Products] Product: Boom Speaker\nPrice: USD 79\nIn the box: speaker, charging cable and remote. A charger is included with the boom speaker.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup0032 included-contents facet', () => {
  it('box listed: contents quoted, no false not-listed', async () => {
    const r = await ask(elec, box, 'What is included in the box with the sonic headphones?');
    expectClean(r, 'box listed');
    expect(r).toMatch(/USB-C cable/i);
    expect(r).toMatch(/carry case/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('box unlisted: facet-named honest, no canned', async () => {
    const r = await ask(elec, plain, 'What is included in the box with the sonic headphones?');
    expectClean(r, 'box unlisted');
    expect(r).toMatch(/box/i);
    expect(r).toMatch(HONEST);
  }, 60000);

  it('charger not-included listed: negated line quoted verbatim', async () => {
    const r = await ask(elec, box, 'Does the sonic headphones come with a charger?');
    expectClean(r, 'charger listed-not');
    expect(r).toMatch(/charger not included/i);
  }, 60000);

  it('charger unlisted: charger-named honest, never price only', async () => {
    const r = await ask(elec, plain, 'Does the sonic headphones come with a charger?');
    expectClean(r, 'charger unlisted');
    expect(r).toMatch(/charger/i);
    expect(r).toMatch(HONEST);
  }, 60000);

  it('item included listed + sold-separately listed', async () => {
    const c = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: USD 129\nA hard carry case is included.',
      'Is a carry case included with the sonic headphones?');
    expectClean(c, 'case listed');
    expect(c).toMatch(/carry case is included/i);
    expect(c).not.toMatch(HONEST);
    const d = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: USD 129\nThe charging dock is sold separately.',
      'Does the sonic headphones come with a charging dock?');
    expectClean(d, 'dock separate');
    expect(d).toMatch(/sold separately/i);
    expect(d).not.toMatch(/power/i);
  }, 60000);

  it('sibling guard: speaker contents never answer headphones ask', async () => {
    const b = await ask(elec, sibling, 'What is included in the box with the sonic headphones?');
    expectClean(b, 'sibling box');
    expect(b).toMatch(HONEST);
    expect(b).not.toMatch(/remote/i);
    const c = await ask(elec, sibling, 'Does the sonic headphones come with a charger?');
    expectClean(c, 'sibling charger');
    expect(c).toMatch(HONEST);
    expect(c).not.toMatch(/boom speaker/i);
  }, 60000);

  it('RU parity: box listed quoted, charger unlisted honest', async () => {
    const l = await ask(elec, box, 'sonic headphones ke box mein kya kya hai?');
    expectClean(l, 'ru box listed');
    expect(l).toMatch(/USB-C cable/i);
    expect(l).not.toMatch(HONEST);
    const u = await ask(elec, plain, 'sonic headphones ke sath charger shamil hai kya?');
    expectClean(u, 'ru charger unlisted');
    expect(u).toMatch(/charger/i);
    expect(u).toMatch(HONEST);
  }, 60000);

  it('compound price+charger keeps both halves', async () => {
    const r = await ask(elec, box,
      'What is the price of the sonic headphones and does it come with a charger?');
    expectClean(r, 'compound');
    expect(r).toMatch(/129/);
    expect(r).toMatch(/charger not included/i);
  }, 60000);

  it('controls: warranty, free shipping, plain price, assembly-included keep own facets', async () => {
    const w = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: USD 129\nComes with a 2 year warranty.',
      'Does the sonic headphones come with a warranty?');
    expect(w).toMatch(/2 year warranty/i);
    const s = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: USD 129\nFree shipping nationwide.',
      'Does the sonic headphones come with free shipping?');
    expect(s).toMatch(/free shipping/i);
    const p = await ask(elec, box, 'What is the price of the sonic headphones?');
    expect(p).toMatch(/129/);
    expect(p).not.toMatch(/USB-C/i);
    const a = await ask(furn,
      '[Products] Product: Oak Table\nPrice: GBP 299\n[Policy] Assembly service is available for GBP 49 per item.',
      'Is assembly included with the oak table?');
    expect(a).toMatch(/assembly/i);
    expect(a).toMatch(/49|not listed/i);
  }, 60000);
});
