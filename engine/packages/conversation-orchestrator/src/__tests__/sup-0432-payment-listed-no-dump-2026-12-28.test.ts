import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup 0432 Team1 brain (2026-12-28), hunt-0353 residual 1:
 * the primary payment-terms handler appended a pricing dump
 * + "confirm with the team" under a fully listed answer.
 * "Do you accept PayPal?" on a SaaS tenant listing
 * "We accept Visa, Mastercard and PayPal" answered that line
 * and then "What is listed is this: BurFlow pricing: Free
 * $0/month, Starter $29/month… Please confirm with the team"
 * (EN + Roman Urdu; consultant tenant got the team tail).
 * Root: paymentTermsCompletion always built the honest-branch
 * suffix (related priced/billing line + plan/single price +
 * team route) even when every asked shape was listed and
 * quoted. That suffix only belongs beside an honest
 * not-listed half. Fix is generic across shapes/verticals:
 * listed-only answers end at the quoted line; any unlisted
 * shape keeps the price/billing beside + team route exactly.
 */
const T: any = {
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed monthly, no setup fee, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. [Payments] We accept Visa, Mastercard and PayPal. Book a demo.' },
  consultant: { profile: { companyName: 'Apex Advisory', businessType: 'consultant' },
    kb: '[Services] Tax filing and bookkeeping for small businesses. Consultation AUD 150. We accept Visa, Mastercard and PayPal.' },
  salonListed: { profile: { companyName: 'Glow Salon', businessType: 'Salon' },
    kb: '[Services] Haircut A$45. Colour from A$90. Beard trim A$25.\n[Hours] Open Tuesday to Saturday 9am to 5pm.\n[Payment] Afterpay is available in salon for services over A$50.' },
  hotelListed: { profile: { companyName: 'Harbour Hotel', businessType: 'Hotel' },
    kb: '[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.\n[Hours] Check-in from 2pm, check-out by 10am.\n[Payment] A deposit of A$50 reserves your room, with the balance due at check-in.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  dentist: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available. We accept Visa and Mastercard.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'sup0432', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const DUMP = /What is listed is this|Jo listed hai woh ye hai|Listed monthly prices|confirm with the team|Team se confirm kar dein|temporarily unavailable/i;

describe('sup0432 listed payment answer carries no pricing dump / team tail', () => {
  it('listed PayPal quoted once, no dump (SaaS EN+RU typed, consultant)', async () => {
    const en = await ask(T.saas, 'Do you accept PayPal?');
    expect(en).toContain('We accept Visa, Mastercard and PayPal');
    expect(en).not.toMatch(DUMP);
    expect(en).not.toContain('$29');
    const ru = await ask(T.saas, 'PayPal accept karte hain?');
    expect(ru).toContain('We accept Visa, Mastercard and PayPal');
    expect(ru).not.toMatch(DUMP);
    expect(ru).not.toContain('$29');
    const cons = await ask(T.consultant, 'Do you accept PayPal?');
    expect(cons).toContain('We accept Visa, Mastercard and PayPal');
    expect(cons).not.toMatch(DUMP);
  }, 90000);

  it('same class, other listed shapes: Afterpay + deposit end at the quoted line', async () => {
    const afterpay = await ask(T.salonListed, 'haircut Afterpay par qiston me karwa sakta hun?');
    expect(afterpay).toMatch(/Afterpay is available/i);
    expect(afterpay).not.toMatch(DUMP);
    const deposit = await ask(T.hotelListed, 'deposit de kar room reserve kar lun, baqi check-in par de dunga?');
    expect(deposit).toMatch(/deposit of A\$50/i);
    expect(deposit).not.toMatch(DUMP);
  }, 90000);
});

describe('sup0432 guards: chip, unlisted honest, real scope unchanged', () => {
  it('chip payment ask stays single-answer', async () => {
    const chip = await ask(T.saas, 'Payment methods');
    expect(chip).toContain('Visa, Mastercard and PayPal');
    expect(chip).not.toMatch(DUMP);
  }, 90000);

  it('unlisted payment stays honest with team route (pet PayPal, SaaS Bitcoin, dentist PayPal)', async () => {
    const pet = await ask(T.pet, 'Do you accept PayPal?');
    expect(pet).toMatch(/not listed/i);
    expect(pet).toMatch(/team/i);
    const btc = await ask(T.saas, 'Do you accept Bitcoin?');
    expect(btc).toMatch(/not listed/i);
    expect(btc).toMatch(/team/i);
    const dent = await ask(T.dentist, 'Do you accept PayPal?');
    expect(dent).toMatch(/not listed/i);
    expect(dent).toMatch(/team/i);
  }, 90000);

  it('real service-scope ask keeps its steer', async () => {
    const tax = await ask(T.saas, 'Do you do tax filing?');
    expect(tax).toMatch(/tax filing is not in the listed details/i);
    expect(tax).toMatch(/Listed features here are: AI sales agent/);
  }, 90000);
});
