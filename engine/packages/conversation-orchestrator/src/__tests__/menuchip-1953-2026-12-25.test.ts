import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  barePriceAskReply, catalogueListReply, compoundTwoQuestionCompletion,
  isCatalogueListAsk,
} from '../advanced-sales';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';
import { filterToolPageKnowledge } from '../tool-chunks';

// Live defects 2026-12-25 (PR #228 6e901b7), catalogue-chip
// decline + plan-pricing junk class:
// (a) REST chip "What is on the menu?" -> canned decline ("Ask me
//     about the menu, prices or opening hours") although dishes
//     are listed as typed records.
// (b) HOME chip "What are your prices?" -> correct plans with
//     trailing junk "AI Reply Generator BurFlow — USD 0" (scraped
//     free-tool catalogue card leaking into SaaS plan pricing).
// Typed records, core/generic: a menu/catalogue/services list ask
// answers from the tenant's own listed items with prices (per
// vertical); a plan-pricing answer never appends catalogue cards
// or USD 0 junk. EN + Roman Urdu, chip = typed.

const REST = `[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro
Price: EUR 14.00
Details: Tomato sauce, vegetarian.

[Caesar Salad] Dish: Caesar Salad
Price: EUR 9.00
Details: Romaine and parmesan.

[Opening hours] Open Monday to Sunday, 11am to 10pm. Bookings can be requested through this chat.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30.`;
const REST_PROSE = [
  '[Menu] Chicken Biryani is A$22. Family Platter is A$58 and serves four people. Garlic Bread is A$9.',
  '[Hours] Open Tuesday to Sunday, 11am to 10pm. Closed Mondays.',
].join('\n\n');
const HOME = `[BurFlow] BurFlow is an autonomous AI sales agent for business websites. It answers visitor questions, captures leads and helps book demos.

[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.
Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.

[AI Reply Generator | BurFlow] Product: AI Reply Generator BurFlow
Price: USD 0
Details: Generate a reply to a customer message with AI. Free online tool, no sign-up.

[FAQ Generator | BurFlow] Product: FAQ Generator BurFlow
Price: USD 0
Details: Generate FAQs from your website. Free tool.`;
const ELEC = `[DEMO VoltEdge] Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order.`;
const DENT = `[DEMO BrightPath] Dental treatments, prices in pounds sterling, located in London.

[Dental Checkup] Service: Dental Checkup
Price: GBP 45.00
Details: Full examination, 30 minutes.

[Teeth Cleaning] Service: Teeth Cleaning
Price: GBP 65.00
Details: Scale and polish, 45 minutes.

[Opening hours] Open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat.`;
const CONS = `[DEMO NorthPeak] Business consulting, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant.

[Discovery Call] Service: Discovery Call
Price: USD 0.00
Details: Free 30 minute introductory call, no obligation.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels.

[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.`;

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, profile: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb), businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const R = { companyName: 'DEMO OliveTable', businessType: 'restaurant', industry: 'Restaurant' };
const H = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const E = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const C = { companyName: 'DEMO NorthPeak', businessType: 'consultant', industry: 'Business consultant' };
const DECLINE = /don't have that in the details|ye tafseel mere paas/i;

describe('menuchip 1953 (a): menu/catalogue/services list from typed records', () => {
  it('exact live REST chip: dishes with prices, no canned decline', async () => {
    const a = await ask('What is on the menu?', REST, R);
    expect(a).toContain('Margherita Pizza');
    expect(a).toContain('12.50');
    expect(a).toContain('Pepperoni Pizza');
    expect(a).toContain('15.50');
    expect(a).toContain('Caesar Salad');
    expect(a).not.toMatch(DECLINE);
    expect(a).not.toMatch(/Dish:|Details:/);
  });
  it('typed chip payload "Can I see the menu?" same list', async () => {
    const a = await ask('Can I see the menu?', REST, R);
    expect(a).toContain('Margherita Pizza');
    expect(a).toContain('Spaghetti Pomodoro');
    expect(a).not.toMatch(DECLINE);
  });
  it('RU menu ask: dishes listed, RU framing', async () => {
    const a = await ask('menu mein kya kya hai?', REST, R);
    expect(a).toContain('Margherita Pizza');
    expect(a).toContain('12.50');
    expect(a).toMatch(/listed hai/i);
    expect(a).not.toMatch(DECLINE);
  });
  it('prose menu block: sentence-priced dishes listed', async () => {
    const a = await ask('What is on the menu?', REST_PROSE, R);
    expect(a).toContain('Chicken Biryani');
    expect(a).toContain('22');
    expect(a).toContain('Family Platter');
    expect(a).not.toMatch(DECLINE);
  });
  it('store catalogue EN: products with prices', async () => {
    const a = await ask('What products do you sell?', ELEC, E);
    expect(a).toContain('Wireless Headphones');
    expect(a).toContain('89.99');
    expect(a).toContain('Mechanical Keyboard');
    expect(a).not.toMatch(DECLINE);
  });
  it('store catalogue RU: catalogue dikhao', async () => {
    const a = await ask('catalogue dikhao', ELEC, E);
    expect(a).toContain('Wireless Headphones');
    expect(a).toContain('119.99');
    expect(a).not.toMatch(DECLINE);
  });
  it('clinic treatments: services with prices, no policy dump', async () => {
    const a = await ask('What treatments do you offer?', DENT, D);
    expect(a).toContain('Dental Checkup');
    expect(a).toContain('45');
    expect(a).toContain('Teeth Cleaning');
    expect(a).not.toMatch(/Monday to Friday/i);
    expect(a).not.toMatch(DECLINE);
  });
  it('consultant services: all records once, free discovery as free', async () => {
    const a = await ask('What services do you offer?', CONS, C);
    for (const t of ['Strategy Consultation', 'Discovery Call', 'Marketing Audit']) {
      expect(a.split(t).length - 1, t).toBe(1);
    }
    expect(a).toContain('150');
    expect(a).toContain('499');
    expect(a).toMatch(/Discovery Call — free/i);
    expect(a).not.toContain('USD 0');
    expect(a).not.toMatch(DECLINE);
  });
  it('RU services ask on clinic', async () => {
    const a = await ask('services kya kya hain?', DENT, D);
    expect(a).toContain('Dental Checkup');
    expect(a).not.toMatch(DECLINE);
  });
  it('menu + delivery compound: dishes and delivery charge', async () => {
    const a = await ask('menu dikhao aur delivery charges kitne hain?', REST, R);
    expect(a).toContain('Margherita Pizza');
    expect(a).toContain('2.95');
  });
});

describe('menuchip 1953 (b): plan pricing carries no catalogue/USD 0 junk', () => {
  it('exact live HOME chip: plans only, no generator card', async () => {
    const a = await ask('What are your prices?', HOME, H);
    expect(a).toContain('Starter $29');
    expect(a).toContain('Pro $49');
    expect(a).toContain('Advanced $99');
    expect(a).not.toMatch(/generator/i);
    expect(a).not.toContain('USD 0');
  });
  it('RU prices ask: plans, no junk', async () => {
    const a = await ask('prices batao', HOME, H);
    expect(a).toContain('29');
    expect(a).toContain('49');
    expect(a).not.toMatch(/generator/i);
    expect(a).not.toContain('USD 0');
  });
  it('bare-price unit: "What are your prices?" is a plans ask on SaaS', () => {
    const a = barePriceAskReply('What are your prices?',
      { vertical: 'saas', trialDemo: true }, HOME, 'en' as any);
    expect(a).toContain('Starter $29');
    expect(a).not.toMatch(/generator/i);
  });
  it('completion unit: plan answer gains no catalogue segment', () => {
    const planAns = 'Here are the plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month. Want help choosing, or shall I book a demo?';
    const c = compoundTwoQuestionCompletion(
      'What are your prices?', HOME, 'en' as any, planAns);
    const seg = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(seg).not.toMatch(/generator/i);
    expect(seg).not.toContain('USD 0');
  });
  it('completion unit: card-only answer gains the listed plans', () => {
    const c = compoundTwoQuestionCompletion(
      'What are your prices?', HOME, 'en' as any,
      'AI Reply Generator BurFlow — USD 0');
    const seg = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(seg).toContain('29');
    expect(seg).toContain('49');
  });
  it('extractive unit: prices ask never quotes the USD 0 card', () => {
    const a = buildGroundedExtractiveAnswer(
      'What are your prices?', HOME, 'en' as any) || '';
    expect(a).not.toMatch(/generator/i);
    expect(a).not.toContain('USD 0');
  });
  it('tool-chunk unit: AI generator chunk is filtered out', () => {
    const filtered = filterToolPageKnowledge(HOME, 'What are your prices?');
    expect(filtered).not.toMatch(/AI Reply Generator/);
    expect(filtered).toContain('Starter $29');
  });
});

describe('menuchip 1953 neighbours', () => {
  it('single dish price ask: that price only, no menu list', async () => {
    const a = await ask('How much is the Margherita Pizza?', REST, R);
    expect(a).toContain('12.50');
    expect(a).not.toContain('Pepperoni');
  });
  it('booking ask keeps its flow, not the menu list', async () => {
    const a = await ask('How do I book a table?', REST, R);
    expect(a).toMatch(/book|reserve|requested through this chat/i);
    expect(a).not.toContain('Pepperoni');
  });
  it('ranking ask is not a catalogue list', () => {
    expect(isCatalogueListAsk('What is your best dish?')).toBe(false);
    expect(catalogueListReply('What is your best dish?',
      { vertical: 'restaurant' }, REST, 'en' as any)).toBeNull();
  });
  it('SaaS catalogue ask never lists tool cards', () => {
    expect(catalogueListReply('What products do you sell?',
      { vertical: 'saas', trialDemo: true }, HOME, 'en' as any)).toBeNull();
  });
  it('named product price compound still binds its record', async () => {
    const a = await ask('keyboard ki price aur delivery charges kitne hain?', ELEC, E);
    expect(a).toContain('119.99');
    expect(a).toContain('6.99');
  });
});
