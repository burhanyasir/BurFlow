import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain2053 (2026-12-26): allergen-contains asks (sup2032 probe
 * candidate, not fixed there) — a listed peanut sauce answered
 * generic canned, and a vegan ask wrongly bound a gluten line.
 * Allergen/dietary substance must bind to the ASKED facet in the
 * asked product/dish's own record only (peanut line never
 * answers gluten/vegan and vice versa, sibling dish never
 * binds), warnings/negations verbatim, unpublished facet =
 * facet-named honest decline, never invented "safe /
 * allergen-free / does not contain". EN + Roman Urdu, compound
 * price + allergen both halves.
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
    tenantId: 'brain2053-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const restaurant = { companyName: 'Siam Table', businessType: 'restaurant', domain: 'siamtable.example' };
const padThaiKb = '[Menu] Product: Satay Noodles\nPrice: USD 18.50\nRice noodles with peanut sauce. Allergens: peanut, egg, soy.';
const padThaiPlainKb = '[Menu] Product: Satay Noodles\nPrice: USD 18.50\nRice noodles with tamarind sauce, spring onions and bean sprouts.';
const padThaiGlutenKb = '[Menu] Product: Satay Noodles\nPrice: USD 18.50\nRice noodles. Gluten-free option available on request.';
const padThaiVeganKb = '[Menu] Product: Satay Noodles\nPrice: USD 18.50\nRice noodles. Vegan option available on request.';
const siblingKb = '[Menu] Product: Satay Noodles\nPrice: USD 18.50\nRice noodles with peanut sauce. Allergens: peanut, egg, soy.\n[Menu] Product: Green Curry\nPrice: USD 19.00\nCoconut curry with bamboo shoots and basil.';
const bakery = { companyName: 'Crumb Bakery', businessType: 'bakery', domain: 'crumb.example' };
const loafKb = '[Products] Product: Sourdough Loaf\nPrice: GBP 6.50\nContains wheat and gluten. May contain sesame seeds.';
const loafPlainKb = '[Products] Product: Sourdough Loaf\nPrice: GBP 6.50\nSlow-fermented loaf, baked fresh every morning.';
const nutFreeKb = '[Products] Product: Oat Bar\nPrice: GBP 2.50\nDoes not contain peanuts. Prepared in a kitchen that handles nuts.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('brain2053 allergen-contains facet', () => {
  it('listed peanut sauce answers contains-peanut ask, quoted', async () => {
    const r = await ask(restaurant, padThaiKb, 'Does the satay noodles contain peanuts?');
    expectClean(r, 'peanut listed');
    expect(r).toMatch(/peanut/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('allergen list ask quotes listed allergens', async () => {
    const r = await ask(restaurant, padThaiKb, 'What allergens are in the satay noodles?');
    expectClean(r, 'allergens listed');
    expect(r).toMatch(/peanut/i);
    expect(r).toMatch(/egg|soy/i);
  }, 60000);

  it('unpublished peanut: facet-named honest, never safe/peanut-free invented', async () => {
    const r = await ask(restaurant, padThaiPlainKb, 'Does the satay noodles contain peanuts?');
    expectClean(r, 'peanut unlisted');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/peanut/i);
    expect(r).not.toMatch(/peanut[- ]free|does not contain|allergen[- ]free|\bsafe\b/i);
  }, 60000);

  it('bakery gluten listed quoted incl may-contain warning; unpublished honest', async () => {
    const r = await ask(bakery, loafKb, 'Does the sourdough loaf contain gluten?');
    expectClean(r, 'gluten listed');
    expect(r).toMatch(/contains wheat and gluten/i);
    const u = await ask(bakery, loafPlainKb, 'Is the sourdough loaf gluten-free?');
    expectClean(u, 'gluten unlisted');
    expect(u).toMatch(HONEST);
    expect(u).toMatch(/gluten/i);
    expect(u).not.toMatch(/gluten[- ]free hai|is gluten[- ]free|\byes\b/i);
  }, 60000);

  it('vegan ask must not bind gluten line, and vice versa', async () => {
    const v = await ask(restaurant, padThaiGlutenKb, 'Is the satay noodles vegan?');
    expectClean(v, 'vegan vs gluten line');
    expect(v).toMatch(HONEST);
    expect(v).toMatch(/vegan/i);
    expect(v).not.toMatch(/gluten/i);
    const g = await ask(restaurant, padThaiVeganKb, 'Is the satay noodles gluten-free?');
    expectClean(g, 'gluten vs vegan line');
    expect(g).toMatch(HONEST);
    expect(g).toMatch(/gluten/i);
    expect(g).not.toMatch(/vegan/i);
  }, 60000);

  it('vegan listed quoted; peanut ask does not bind vegan line', async () => {
    const v = await ask(restaurant, padThaiVeganKb, 'Is the satay noodles vegan?');
    expectClean(v, 'vegan listed');
    expect(v).toMatch(/vegan option available/i);
    const p = await ask(restaurant, padThaiVeganKb, 'Does the satay noodles contain peanuts?');
    expectClean(p, 'peanut vs vegan line');
    expect(p).toMatch(HONEST);
    expect(p).toMatch(/peanut/i);
  }, 60000);

  it('listed negation + warning verbatim (does not contain / handles nuts)', async () => {
    const r = await ask(bakery, nutFreeKb, 'Does the oat bar contain peanuts?');
    expectClean(r, 'negation listed');
    expect(r).toMatch(/does not contain peanuts/i);
    expect(r).toMatch(/handles nuts/i);
  }, 60000);

  it('sibling guard: satay noodles peanut line never answers green curry ask', async () => {
    const r = await ask(restaurant, siblingKb, 'Does the green curry contain peanuts?');
    expectClean(r, 'sibling');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/peanut/i);
    expect(r).not.toMatch(/peanut sauce|allergens:/i);
    const own = await ask(restaurant, siblingKb, 'Does the satay noodles contain peanuts?');
    expectClean(own, 'own record');
    expect(own).toMatch(/peanut/i);
    expect(own).not.toMatch(HONEST);
  }, 60000);

  it('compound price + allergen: both halves listed and unpublished', async () => {
    const r = await ask(restaurant, padThaiKb, 'How much is the satay noodles and does it contain peanuts?');
    expectClean(r, 'compound listed');
    expect(r).toMatch(/18\.50/);
    expect(r).toMatch(/peanut/i);
    const u = await ask(restaurant, padThaiPlainKb, 'How much is the satay noodles and does it contain peanuts?');
    expectClean(u, 'compound unlisted');
    expect(u).toMatch(/18\.50/);
    expect(u).toMatch(/peanut/i);
    expect(u).toMatch(HONEST);
  }, 60000);

  it('Roman Urdu parity: peanut/gluten/vegan asks', async () => {
    const r = await ask(restaurant, padThaiKb, 'satay noodles mein peanut hai kya?');
    expectClean(r, 'ru peanut listed');
    expect(r).toMatch(/peanut/i);
    expect(r).not.toMatch(HONEST);
    const u = await ask(restaurant, padThaiPlainKb, 'satay noodles mein moongphali hai kya?');
    expectClean(u, 'ru moongphali unlisted');
    expect(u).toMatch(HONEST);
    expect(u).toMatch(/moongphali|peanut/i);
    const g = await ask(bakery, loafKb, 'sourdough loaf mein gluten hai kya?');
    expectClean(g, 'ru gluten listed');
    expect(g).toMatch(/gluten/i);
    const v = await ask(restaurant, padThaiGlutenKb, 'satay noodles vegan hai kya?');
    expectClean(v, 'ru vegan vs gluten');
    expect(v).toMatch(HONEST);
    expect(v).not.toMatch(/gluten/i);
  }, 60000);

  it('controls: price ask and existence unchanged', async () => {
    const p = await ask(restaurant, padThaiKb, 'How much is the satay noodles?');
    expect(p).toMatch(/18\.50/);
    const e = await ask(restaurant, padThaiKb, 'Do you have satay noodles?');
    expect(e.toLowerCase()).not.toContain('temporarily unavailable');
    expect(e).toMatch(/satay noodles/i);
  }, 60000);
});
