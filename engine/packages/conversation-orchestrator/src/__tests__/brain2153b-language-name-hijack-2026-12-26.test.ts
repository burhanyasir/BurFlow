import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { languageSupportReply } from '../advanced-sales';

/**
 * Brain2153b (2026-12-26): language-name hijack — a dish/product
 * whose name contains a language word (Pad Thai, French fries,
 * Spanish omelette, Chinese dumplings, Urdu calligraphy print)
 * asked about with an ordinary auxiliary ("do you have…",
 * "can you tell me the price…") routed to the language-support
 * facet ("can't promise Thai — not among the 26 supported
 * languages") instead of the product answer. First seen in the
 * brain2053 allergen fixture draft (dish named Pad Thai).
 *
 * Class rule: a language name is a capability ask only when it is
 * bound to a language predicate (speak/support/chat in/reply in/
 * LANG mein jawab/bol…) as its object — never when it merely
 * modifies a product/dish noun or floats beside do-you/can-you.
 * Genuine asks ("do you speak Thai?", "chat in French?",
 * "kya aap Urdu mein jawab de sakte hain?") must keep working,
 * and a compound naming both a bound language and a dish must
 * only judge the bound one.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const LANG = /26 languages|supported languages/i;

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
    tenantId: 'brain2153b-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const restaurant = { companyName: 'Siam Table', businessType: 'restaurant', domain: 'siamtable.example' };
const menuKb = [
  '[Menu] Product: Pad Thai\nPrice: USD 18.50\nRice noodles with peanut sauce. Allergens: peanut, egg, soy.',
  '[Menu] Product: French Fries\nPrice: USD 6.50\nCrispy fries with sea salt.',
  '[Menu] Product: Spanish Omelette\nPrice: USD 12.00\nPotato and onion omelette.',
  '[Menu] Product: Chinese Dumplings\nPrice: USD 9.75\nSteamed pork dumplings.',
].join('\n');
const giftShop = { companyName: 'Gift House', businessType: 'retail', domain: 'gifthouse.example' };
const giftKb = '[Products] Product: Urdu Calligraphy Print\nPrice: GBP 24.00\nFramed calligraphy wall print.';

function expectProduct(text: string, q: string, price: RegExp) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(LANG);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
  expect(text, q).toMatch(price);
}

describe('brain2153b language-name hijack', () => {
  it('existence: "Do you have Pad Thai?" answers the dish, not Thai language', async () => {
    expectProduct(await ask(restaurant, menuKb, 'Do you have Pad Thai?'), 'pad thai existence', /18\.50/);
  }, 60000);

  it('contains: "Does the Pad Thai contain peanuts?" answers allergen, not language', async () => {
    const r = await ask(restaurant, menuKb, 'Does the Pad Thai contain peanuts?');
    expect(r).not.toMatch(LANG);
    expect(r).not.toMatch(CANNED);
    expect(r).toMatch(/peanut/i);
  }, 60000);

  it('price: "Can you tell me the price of the French fries?" answers price', async () => {
    expectProduct(await ask(restaurant, menuKb, 'Can you tell me the price of the French fries?'), 'french fries price', /6\.50/);
  }, 60000);

  it('existence: "Do you sell Spanish omelette?" and "Do you have Chinese dumplings?"', async () => {
    expectProduct(await ask(restaurant, menuKb, 'Do you sell Spanish omelette?'), 'spanish omelette', /12\.00/);
    expectProduct(await ask(restaurant, menuKb, 'Do you have Chinese dumplings?'), 'chinese dumplings', /9\.75/);
  }, 60000);

  it('product name: "Do you have Urdu calligraphy print?" answers product (EN + RU)', async () => {
    expectProduct(await ask(giftShop, giftKb, 'Do you have Urdu calligraphy print?'), 'urdu print EN', /24\.00/);
    const ru = await ask(giftShop, giftKb, 'Urdu calligraphy print hai kya?');
    expect(ru).not.toMatch(LANG);
    expect(ru).not.toMatch(CANNED);
    expect(ru).toMatch(/24\.00/);
  }, 60000);

  it('compound: price + do-you-deliver must not append a language half', async () => {
    const r = await ask(restaurant, menuKb, 'What is the price of the Pad Thai, and do you deliver?');
    expect(r).not.toMatch(LANG);
    expect(r).toMatch(/18\.50/);
  }, 60000);

  it('genuine capability asks still answer (supported + unsupported + RU)', async () => {
    const thai = await ask(restaurant, menuKb, 'Do you speak Thai?');
    expect(thai).toMatch(LANG);
    expect(thai).toMatch(/can't promise Thai/i);
    const french = await ask(restaurant, menuKb, 'Can you chat in French?');
    expect(french).toMatch(/French is supported/i);
    const ru = await ask(restaurant, menuKb, 'Kya aap Urdu mein jawab de sakte hain?');
    expect(ru).toMatch(LANG);
    expect(ru).toMatch(/Urdu supported/i);
  }, 60000);

  it('compound bound language + dish: only the bound language is judged', async () => {
    const r = languageSupportReply('Do you speak Urdu, and do you have Pad Thai?', {}, 'en');
    expect(r).toMatch(/Urdu is supported/i);
    expect(r).not.toMatch(/can't promise Thai/i);
  });

  it('unit: product-name shapes are not language asks; predicate shapes are', () => {
    const nulls = [
      'Do you have Pad Thai?',
      'Can you tell me the price of the French fries?',
      'Do you sell Spanish omelette?',
      'Does the French press support coarse grounds?',
      'Do you offer Spanish language courses?',
      'Urdu calligraphy print hai kya?',
      'Can you recommend the Thai green curry?',
      'Do you understand Thai food allergies?',
      'Is the menu available in French?',
    ];
    for (const q of nulls) expect(languageSupportReply(q, {}, 'en'), q).toBeNull();
    const yes = [
      'Do you speak Thai?',
      'Can you chat in French?',
      'Do you support Spanish?',
      'Is Chinese supported?',
      'Can you answer in Italian?',
      'What languages do you support?',
      'does it support Spanish and Italian?',
      'does it work in Dutch and Polish?',
    ];
    for (const q of yes) expect(languageSupportReply(q, {}, 'en'), q).toMatch(LANG);
    expect(languageSupportReply('kya aap Urdu bol sakte hain?', {}, 'roman-urdu')).toMatch(LANG);
    expect(languageSupportReply('Urdu mein jawab deta hai agent?', {}, 'roman-urdu')).toMatch(LANG);
  });
});
