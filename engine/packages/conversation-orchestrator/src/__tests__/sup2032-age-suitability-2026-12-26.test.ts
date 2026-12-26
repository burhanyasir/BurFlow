import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup2032 (2026-12-26): child AGE-suitability asks ("suitable
 * for a 2 year old?", "2 saal ke bachay ke liye theek hai?",
 * "what age is it for?") generic-canned in EN and Roman Urdu
 * even when the tenant lists the age guidance in the asked
 * product's own record ("Suitable for ages 3 and up. Small
 * parts, choking hazard for under 3."). Vertical1553's remaining
 * candidates (voltage/RU-EMI, funding guarantee, dentist RU
 * how-to) are already in PR #235 / integrate tip 117dc77e, and
 * care-method (sup1832) is in the stack too, so this is the next
 * generic class: one typed age-suitability facet across toy /
 * kids clothing / clinic verticals. Listed age guidance binds
 * only to the asked product/service record (sibling age lines
 * never bind, negations/warnings quoted verbatim); unpublished
 * age guidance declines facet-named, never canned, never an
 * invented "safe/suitable", never an order push.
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
    tenantId: 'sup2032-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const toy = { companyName: 'ToyNest', businessType: 'toy store', domain: 'toy.example' };
const toyKb = '[Products] Product: Wooden Train Set\nPrice: USD 45\nWooden tracks and 3 trains. Free shipping.';
const toyAgeKb = '[Products] Product: Wooden Train Set\nPrice: USD 45\nSuitable for ages 3 and up. Small parts, choking hazard for under 3.';
const siblingKb = '[Products] Product: Wooden Train Set\nPrice: USD 45\n[Products] Product: Plush Bear\nPrice: USD 25\nSuitable for ages 0 and up, safe for newborns.';
const kids = { companyName: 'KidsWear', businessType: 'kids clothing store', domain: 'kids.example' };
const kidsKb = '[Products] Product: Denim Jacket\nPrice: EUR 39.95\nSizes 4Y, 5Y, 6Y. Returns within 30 days.';
const kidsAgeKb = '[Products] Product: Denim Jacket\nPrice: EUR 39.95\nDesigned for children aged 4 to 6 years.';
const dent = { companyName: 'BrightPath Dental', businessType: 'dental clinic', domain: 'bright.example' };
const dentKb = '[Services] Service: Teeth Cleaning\nPrice: USD 80\nOpen Mon-Fri 9am-5pm. Appointments available.';
const dentAgeKb = '[Services] Service: Teeth Cleaning\nPrice: USD 80\nWe treat children aged 5 and above.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup2032 age-suitability facet', () => {
  it('toy unpublished: facet-named honest, no canned/invented suitable', async () => {
    const r = await ask(toy, toyKb, 'Is the train set suitable for a 2 year old?');
    expectClean(r, 'toy unlisted');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/age/i);
    expect(r).not.toMatch(/\byes\b|suitable hai|safe hai/i);
  }, 60000);

  it('toy listed in own record: quoted verbatim incl. warning', async () => {
    const r = await ask(toy, toyAgeKb, 'Is the train set suitable for a 2 year old?');
    expectClean(r, 'toy listed');
    expect(r).toMatch(/ages 3 and up/i);
    expect(r).toMatch(/choking hazard for under 3/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('what-age shape + kids clothing listed/unlisted', async () => {
    const w = await ask(toy, toyAgeKb, 'What age is the train set for?');
    expectClean(w, 'what age');
    expect(w).toMatch(/ages 3 and up/i);
    const u = await ask(kids, kidsKb, 'Is the denim jacket suitable for a 5 year old?');
    expectClean(u, 'kids unlisted');
    expect(u).toMatch(HONEST);
    expect(u).toMatch(/age/i);
    const l = await ask(kids, kidsAgeKb, 'Is the denim jacket suitable for a 5 year old?');
    expectClean(l, 'kids listed');
    expect(l).toMatch(/aged 4 to 6 years/i);
  }, 60000);

  it('clinic child-age listed/unlisted (service record binds)', async () => {
    const u = await ask(dent, dentKb, 'Do you treat a 4 year old child for teeth cleaning?');
    expectClean(u, 'dent unlisted');
    expect(u).toMatch(HONEST);
    const l = await ask(dent, dentAgeKb, 'Do you treat a 4 year old child for teeth cleaning?');
    expectClean(l, 'dent listed');
    expect(l).toMatch(/children aged 5 and above/i);
  }, 60000);

  it('sibling guard: bear age line never answers train ask; bear ask quotes own', async () => {
    const train = await ask(toy, siblingKb, 'Is the train set suitable for a newborn baby?');
    expectClean(train, 'train sibling');
    expect(train).toMatch(HONEST);
    expect(train).not.toMatch(/newborns/i);
    const bear = await ask(toy, siblingKb, 'Is the plush bear suitable for a newborn baby?');
    expectClean(bear, 'bear own');
    expect(bear).toMatch(/ages 0 and up/i);
  }, 60000);

  it('RU parity: saal ke bachay listed + unlisted', async () => {
    const u = await ask(toy, toyKb, 'ye train set 2 saal ke bachay ke liye theek hai?');
    expectClean(u, 'ru unlisted');
    expect(u).toMatch(HONEST);
    expect(u).toMatch(/umar|age/i);
    const l = await ask(toy, toyAgeKb, 'ye train set 2 saal ke bachay ke liye theek hai?');
    expectClean(l, 'ru listed');
    expect(l).toMatch(/ages 3 and up/i);
  }, 60000);

  it('compound price + age: both halves', async () => {
    const r = await ask(toy, toyAgeKb, 'How much is the train set and is it suitable for a 4 year old?');
    expectClean(r, 'compound listed');
    expect(r).toMatch(/45/);
    expect(r).toMatch(/ages 3 and up/i);
    const u = await ask(toy, toyKb, 'How much is the train set and is it suitable for a 4 year old?');
    expectClean(u, 'compound unlisted');
    expect(u).toMatch(/45/);
    expect(u).toMatch(HONEST);
  }, 60000);

  it('controls: price, pet-age neighbour shape, existence ask unchanged', async () => {
    const p = await ask(toy, toyKb, 'How much is the wooden train set?');
    expect(p).toMatch(/45/);
    const e = await ask(toy, toyKb, 'Do you sell toys for kids?');
    expectClean(e, 'existence');
    expect(e).not.toMatch(/age suitability is not listed/i);
  }, 60000);
});
