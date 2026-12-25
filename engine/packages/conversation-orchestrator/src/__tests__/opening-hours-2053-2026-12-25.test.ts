import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { outOfKnowledgeReply } from '../tenant-grounding';

// Live probe 2026-12-25 20:53 PKT (PR #228 6e901b7):
// REST typed "restaurant kis time khulta hai aur band kab hota
// hai?" -> canned decline suggesting "Menu, prices ya opening
// hours ke baray mein poochein" — self-contradictory (suggests
// the very topic just asked) AND false: the demo KB lists
// "[Opening hours and reservations] We are open Tuesday to
// Sunday, 12pm to 10pm, closed on Mondays."
// Class fix: typed opening-hours record (days + open/close +
// closed day) bound to the tenant KB, answered in the visitor's
// language for EN chip + Roman-Urdu paraphrases; a decline's
// suggested topics must exclude the topic just asked about, in
// every vertical. Never invent hours.

const REST = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Reservations can be requested through this chat.',
].join('\n\n');
const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat.',
].join('\n\n');
const REST_NOHOURS = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
].join('\n\n');
const CLINIC_NOHOURS = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
].join('\n\n');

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
const R = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };

describe('opening-hours 2053: listed hours answered (REST)', () => {
  it('exact live RU compound: khulta + band kab -> Tue-Sun 12-10, Mon closed, no canned', async () => {
    const a = await ask('restaurant kis time khulta hai aur band kab hota hai?', REST, R);
    expect(a).toMatch(/12\s?pm/i);
    expect(a).toMatch(/10\s?pm/i);
    expect(a).toMatch(/tuesday/i);
    expect(a).toMatch(/monday/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('RU timings kya hain', async () => {
    const a = await ask('timings kya hain?', REST, R);
    expect(a).toMatch(/12\s?pm/i);
    expect(a).toMatch(/10\s?pm/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('RU band kab hota hai alone', async () => {
    const a = await ask('band kab hota hai?', REST, R);
    expect(a).toMatch(/10\s?pm/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('RU Monday ko khula hai? -> closed verdict', async () => {
    const a = await ask('Monday ko khula hai?', REST, R);
    expect(a).toMatch(/monday/i);
    expect(a).toMatch(/band|closed/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('RU Tuesday ko khula hai? -> open verdict with hours', async () => {
    const a = await ask('Tuesday ko khula hai?', REST, R);
    expect(a).toMatch(/12\s?pm/i);
    expect(a).not.toMatch(/band listed/i);
  });
  it('EN chip: What are your opening hours?', async () => {
    const a = await ask('What are your opening hours?', REST, R);
    expect(a).toMatch(/12\s?pm/i);
    expect(a).toMatch(/10\s?pm/i);
    expect(a).toMatch(/monday/i);
    expect(a).not.toMatch(/don't have that/i);
  });
  it('EN when do you open / close', async () => {
    const a = await ask('When do you open and when do you close?', REST, R);
    expect(a).toMatch(/12\s?pm/i);
    expect(a).toMatch(/10\s?pm/i);
  });
});

describe('opening-hours 2053: listed hours answered (DENT)', () => {
  it('RU clinic kis time khulti hai', async () => {
    const a = await ask('clinic kis time khulti hai aur band kab hoti hai?', DENT, D);
    expect(a).toMatch(/9\s?am/i);
    expect(a).toMatch(/5\s?pm/i);
    expect(a).toMatch(/saturday/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('EN chip dentist opening hours', async () => {
    const a = await ask('What are your opening hours?', DENT, D);
    expect(a).toMatch(/9\s?am/i);
    expect(a).toMatch(/1\s?pm/i);
  });
  it('RU Sunday ko khula hai? -> not listed day, no invention', async () => {
    const a = await ask('Sunday ko khula hai?', DENT, D);
    expect(a).toMatch(/sunday/i);
    expect(a).not.toMatch(/ji, sunday ko listed timings/i);
  });
});

describe('opening-hours 2053: hours not listed -> honest, no self-suggestion', () => {
  it('REST no-hours RU: honest + does NOT suggest opening hours', async () => {
    const a = await ask('restaurant kis time khulta hai aur band kab hota hai?', REST_NOHOURS, R);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/opening hours ke baray mein poochein/i);
    expect(a).not.toMatch(/\d\s?(am|pm)/i);
  });
  it('REST no-hours EN chip: honest + does NOT suggest opening hours', async () => {
    const a = await ask('What are your opening hours?', REST_NOHOURS, R);
    expect(a).toMatch(/not listed|don't have|won't invent|will not invent/i);
    expect(a).not.toMatch(/ask me about[^.]*opening hours/i);
    expect(a).not.toMatch(/\d\s?(am|pm)/i);
  });
  it('CLINIC no-hours RU timings: honest, no invented time', async () => {
    const a = await ask('timings kya hain?', CLINIC_NOHOURS, D);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/\d\s?(am|pm)/i);
  });
});

describe('decline-suggestion guard: never suggest the topic just asked', () => {
  it('restaurant RU hours ask excludes opening hours, keeps menu/prices', () => {
    const a = outOfKnowledgeReply('roman-urdu', 'restaurant', 'restaurant kis time khulta hai?');
    expect(a).not.toMatch(/opening hours/i);
    expect(a).toMatch(/menu/i);
  });
  it('restaurant EN hours ask excludes opening hours', () => {
    const a = outOfKnowledgeReply('en', 'restaurant', 'What are your opening hours?');
    expect(a).not.toMatch(/opening hours/i);
    expect(a).toMatch(/menu/i);
  });
  it('restaurant menu ask excludes menu, keeps opening hours', () => {
    const a = outOfKnowledgeReply('en', 'restaurant', 'What is on the menu today special?');
    expect(a).not.toMatch(/ask me about the menu/i);
    expect(a).toMatch(/opening hours/i);
  });
  it('saas pricing ask excludes pricing', () => {
    const a = outOfKnowledgeReply('en', 'saas', 'What is your pricing for teams?');
    expect(a).not.toMatch(/pricing/i);
    expect(a).toMatch(/plans|features/i);
  });
  it('clinic appointment ask excludes appointments', () => {
    const a = outOfKnowledgeReply('roman-urdu', 'clinic', 'appointment kaise milegi?');
    expect(a).not.toMatch(/appointments ke baray/i);
    expect(a).toMatch(/services/i);
  });
  it('store price ask excludes prices', () => {
    const a = outOfKnowledgeReply('en', 'ecommerce', 'What is the price of the vest?');
    expect(a).not.toMatch(/ask me about prices/i);
  });
  it('education fees ask excludes fees', () => {
    const a = outOfKnowledgeReply('en', 'education', 'What are the course fees?');
    expect(a).not.toMatch(/fees/i);
    expect(a).toMatch(/courses|admission/i);
  });
  it('unrelated ask keeps full topic list (no over-filtering)', () => {
    const a = outOfKnowledgeReply('en', 'restaurant', 'Do you have parking nearby?');
    expect(a).toMatch(/menu/i);
    expect(a).toMatch(/opening hours/i);
  });
  it('no message arg: legacy behaviour unchanged', () => {
    const a = outOfKnowledgeReply('roman-urdu', 'restaurant');
    expect(a).toMatch(/opening hours ke baray mein poochein/i);
  });
});

describe('opening-hours 2053 neighbours', () => {
  it('menu ask still lists dishes, not hours', async () => {
    const a = await ask('menu mein kya kya hai?', REST, R);
    expect(a).toMatch(/Margherita/);
  });
  it('delivery-time ask not hijacked by hours record', async () => {
    const a = await ask('delivery mein kitna time lagta hai?', REST, R);
    expect(a).not.toMatch(/12\s?pm to 10\s?pm/i);
  });
  it('support-hours ask on saas not answered with shop hours', async () => {
    const a = await ask('support hours kya hain?', REST, R);
    expect(a).not.toMatch(/tuesday to sunday/i);
  });
});
