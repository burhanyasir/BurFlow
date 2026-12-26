import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1853b (2026-12-26): funding/results/money-back guarantee
 * facet defect (vertical1553 skipped assertion). A guarantee ask
 * was answered as "the warranty is not listed" (wrong facet),
 * a listed guarantee line was never quoted (the vertical tail
 * searched only /\bwarranty\b/), a sibling product's guarantee
 * could bind, and a negated KB line ("we do not guarantee
 * funding") was filtered out instead of quoted honestly.
 * Typed guarantee facet: subject-bound (funding / results /
 * money-back / named product), tenant's own KB only, conditions
 * included, unpublished = facet-named honest EN+RU, zero
 * invented guarantee/refund promise.
 */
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
    tenantId: 'brain1853b-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const CONSULTANT = { companyName: 'NorthPeak Consulting', businessType: 'consulting' };
const CONSULTANT_KB = '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.';
const AGENCY = { companyName: 'BrightAds Agency', businessType: 'marketing agency' };
const AGENCY_KB = '[Services] Product: Growth Retainer\nPrice: USD 900 per month\nWe guarantee a full refund of the first month fee if agreed sales targets are not met within 90 days, provided the client approves all campaigns within 5 business days. Book a discovery call.';
const STORE = { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' };
const STORE_KB = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Every pair carries a 30-day money-back guarantee if unopened and in original packaging. Free shipping, dispatch within 2 business days.';
const HONEST = /not listed|isn't listed|listed nahi|can't promise|cannot promise|wada nahi/i;

describe('brain1853b guarantee facet: unpublished declines facet-named', () => {
  it('consultant funding guarantee EN+RU names funding/guarantee, never warranty, zero invented', async () => {
    const en = await ask(CONSULTANT, CONSULTANT_KB, 'Do you guarantee we will get funding?');
    expect(en).toMatch(HONEST);
    expect(en).toMatch(/funding/i);
    expect(en).not.toMatch(/warranty/i);
    expect(en).not.toMatch(/\byes\b|we guarantee|guaranteed funding/i);
    const ru = await ask(CONSULTANT, CONSULTANT_KB, 'kya aap funding milne ki garanti dete hain?');
    expect(ru).toMatch(HONEST);
    expect(ru).toMatch(/funding|garanti/i);
    expect(ru).not.toMatch(/warranty/i);
    expect(ru).not.toMatch(/garanti (hai|dete hain|mil jayegi)/i);
  }, 60000);

  it('unseen paraphrases: promise/results wording declines facet-named', async () => {
    const p = await ask(CONSULTANT, CONSULTANT_KB, 'Can you promise our startup will get funded?');
    expect(p).toMatch(HONEST);
    expect(p).toMatch(/fund/i);
    expect(p).not.toMatch(/warranty|\byes\b/i);
    const r = await ask(AGENCY, '[Services] Product: Growth Retainer\nPrice: USD 900 per month\nBook a discovery call for ads management.',
      'Do you guarantee results from the ads?');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/result/i);
    expect(r).not.toMatch(/warranty|\byes\b/i);
  }, 60000);

  it('store money-back guarantee unpublished declines facet-named EN+RU', async () => {
    const kb = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping.';
    const en = await ask(STORE, kb, 'Is there a money-back guarantee on the headphones?');
    expect(en).toMatch(HONEST);
    expect(en).toMatch(/money-back/i);
    expect(en).not.toMatch(/\byes\b|full refund/i);
    const ru = await ask(STORE, kb, 'headphones par paisay wapas ki garanti hai kya?');
    expect(ru).toMatch(HONEST);
    expect(ru).toMatch(/garanti|paisay wapas/i);
    expect(ru).not.toMatch(/garanti hai(?! kya)/i);
  }, 60000);
});

describe('brain1853b guarantee facet: listed quoted bound, conditions in', () => {
  it('agency listed results/refund guarantee quoted with its conditions', async () => {
    const r = await ask(AGENCY, AGENCY_KB, 'Do you guarantee results, or is there a money-back guarantee?');
    expect(r).toMatch(/90 days/);
    expect(r).toMatch(/5 business days/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('store listed money-back guarantee quoted with unopened condition', async () => {
    const r = await ask(STORE, STORE_KB, 'Is there a money-back guarantee on the headphones?');
    expect(r).toMatch(/30-day money-back guarantee/i);
    expect(r).toMatch(/unopened/i);
    expect(r).not.toMatch(HONEST);
    // Condition in the following sentence rides with the quote.
    const kb = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nEvery pair carries a 30-day money-back guarantee. This applies only if the factory seal is intact.';
    const c = await ask(STORE, kb, 'Is there a money-back guarantee on the headphones?');
    expect(c).toMatch(/30-day money-back guarantee/i);
    expect(c).toMatch(/factory seal is intact/i);
  }, 60000);

  it('sibling guarantee never binds: speaker ask does not quote headphones guarantee', async () => {
    const kb = STORE_KB + '\n[Products] Product: Bluetooth Speaker\nPrice: USD 49.95\nPortable speaker with 12-hour battery.';
    const r = await ask(STORE, kb, 'Is there a money-back guarantee on the bluetooth speaker?');
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/30-day|unopened/i);
    const h = await ask(STORE, kb, 'Is there a money-back guarantee on the wireless headphones?');
    expect(h).toMatch(/30-day money-back guarantee/i);
    // Agency sibling service: guarantee lives in the Growth
    // Retainer record; the SEO Audit ask must not borrow it.
    const agencyKb = AGENCY_KB + '\n[Services] Product: SEO Audit\nPrice: USD 300\nOne-off technical audit with a written report.';
    const seo = await ask(AGENCY, agencyKb, 'Do you guarantee results from the SEO audit?');
    expect(seo).toMatch(HONEST);
    expect(seo).not.toMatch(/90 days|first month fee/i);
    const growth = await ask(AGENCY, agencyKb, 'Do you guarantee results from the growth retainer?');
    expect(growth).toMatch(/90 days/);
  }, 60000);

  it('listed warranty never stands in for funding guarantee (and vice versa)', async () => {
    const kb = CONSULTANT_KB + ' All session recordings carry a 1-year warranty against file corruption.';
    const r = await ask(CONSULTANT, kb, 'Do you guarantee we will get funding?');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/funding/i);
    expect(r).not.toMatch(/1-year warranty/i);
  }, 60000);
});

describe('brain1853b guarantee facet: negated KB quoted honestly', () => {
  it('"we do not guarantee funding" quoted, never flipped to yes EN+RU', async () => {
    const kb = CONSULTANT_KB + ' We do not guarantee funding outcomes for any client.';
    const en = await ask(CONSULTANT, kb, 'Do you guarantee we will get funding?');
    expect(en).toMatch(/do not guarantee funding/i);
    expect(en).not.toMatch(/\byes\b|we guarantee(?! funding outcomes)/i);
    const ru = await ask(CONSULTANT, kb, 'funding ki garanti hai kya?');
    expect(ru).toMatch(/do not guarantee funding/i);
    expect(ru).not.toMatch(/garanti hai(?! kya)/i);
  }, 60000);

  it('store "no money-back guarantee" quoted honestly', async () => {
    const kb = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3. There is no money-back guarantee on sale items.';
    const r = await ask(STORE, kb, 'Is there a money-back guarantee on the headphones?');
    expect(r).toMatch(/no money-back guarantee/i);
    expect(r).not.toMatch(/\byes\b/i);
  }, 60000);
});

describe('brain1853b neighbours: warranty facet unchanged', () => {
  it('listed warranty answered; unpublished warranty declines naming warranty', async () => {
    const kb = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3. Includes a 2-year warranty covering manufacturing defects.';
    const w = await ask(STORE, kb, 'What warranty period do the headphones have?');
    expect(w).toMatch(/2-year warranty/i);
    const none = await ask(STORE, STORE_KB, 'What warranty period do the headphones have?');
    expect(none).toMatch(HONEST);
    expect(none).toMatch(/warranty/i);
    expect(none).not.toMatch(/30-day money-back/i);
  }, 60000);

  it('price neighbour still answered beside guarantee facet', async () => {
    const r = await ask(CONSULTANT, CONSULTANT_KB, 'How much is a consultation session?');
    expect(r).toMatch(/200/);
  }, 60000);
});
