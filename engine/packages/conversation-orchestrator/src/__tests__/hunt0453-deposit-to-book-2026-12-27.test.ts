import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0453 Team1 brain (2026-12-27): deposit-to-book listed but
 * false-honest. The payment-terms deposit shape only bound a KB
 * line when "deposit" sat near reserve/lock/balance/check-in/due,
 * so the ordinary tenant wording "A USD 25 deposit is required to
 * book an appointment" (dentist), "a 50% deposit is required at
 * the time of booking" (consultant) and even the negated "No
 * deposit is required to book" all answered "not listed here".
 * Restaurant wording ("deposit to reserve a table") already
 * passed, proving the class. One typed facet widening, generic
 * for every vertical: a deposit ask binds the tenant's own
 * deposit-requirement line (required/book/booking/appointment/
 * reserve/hold/secure/upfront/deducted context, or a stated
 * deposit amount), an upfront-payment-to-book ask binds the
 * listed booking-fee/upfront line, and a deposit-refund ask
 * binds plural/refunded wording. Unlisted and refund-only lines
 * stay honest; no deposit is ever invented.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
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
    tenantId: 'hunt0453-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const dentist = { companyName: 'Smile Dental', businessType: 'dentist', domain: 'smile.example' };
const DKB = '[Services] Dental checkup USD 80.\n\n[Booking] A USD 25 deposit is required to book an appointment. The deposit is deducted from your treatment cost.';
const consultant = { companyName: 'Bright Advice', businessType: 'consultant', domain: 'bright.example' };
const CKB = '[Services] Strategy consultation USD 200.\n\n[Booking] To secure your consultation, a 50% deposit is required at the time of booking.';
const restaurant = { companyName: 'Olive Table', businessType: 'restaurant', domain: 'olive.example' };
const RKB = '[Menu] Mains from USD 18.\n\n[Reservations] Groups of 8 or more require a USD 10 per person deposit to reserve a table.';
const store = { companyName: 'Gear Store', businessType: 'ecommerce', domain: 'gear.example' };
const EKB = '[Products] Trail Shoes USD 120.\n\n[Preorders] Preorders require a 20% deposit, with the balance due before shipping.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('hunt0453 deposit-to-book facet', () => {
  it('dentist: pure / how-much / chip / RU asks quote the listed deposit', async () => {
    for (const q of ['Do I need to pay a deposit to book?',
      'How much is the booking deposit?', 'Booking deposit',
      'booking ke liye deposit dena parega kya?']) {
      const r = await ask(dentist, DKB, q);
      expectClean(r, q);
      expect(r, q).toMatch(/25/);
      expect(r, q).toMatch(/deposit/i);
      expect(r, q).not.toMatch(HONEST);
    }
  }, 60000);

  it('consultant + restaurant + ecommerce deposit lines bind', async () => {
    const c = await ask(consultant, CKB, 'Is a deposit required to book a consultation?');
    expectClean(c, 'consultant');
    expect(c).toMatch(/50%/);
    expect(c).not.toMatch(HONEST);
    const r = await ask(restaurant, RKB, 'Do you require a deposit for a table booking?');
    expectClean(r, 'restaurant');
    expect(r).toMatch(/10/);
    expect(r).toMatch(/8 or more/);
    expect(r).not.toMatch(HONEST);
    const g = await ask(restaurant, RKB, 'We are a group of 10, is there a deposit to reserve?');
    expectClean(g, 'restaurant group');
    expect(g).toMatch(/10/);
    expect(g).not.toMatch(HONEST);
    const e = await ask(store, EKB, 'Do preorders need a deposit?');
    expectClean(e, 'ecommerce preorder');
    expect(e).toMatch(/20%/);
    expect(e).not.toMatch(HONEST);
  }, 60000);

  it('negated listed line quotes as no-deposit, never false-honest', async () => {
    const kb = '[Services] Dental checkup USD 80.\n\n[Booking] No deposit is required to book. Pay at your appointment.';
    const r = await ask(dentist, kb, 'Do I need to pay a deposit to book?');
    expectClean(r, 'negated');
    expect(r).toMatch(/no deposit/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('upfront booking-fee wording binds an upfront-to-book ask', async () => {
    const salon = { companyName: 'Glow Salon', businessType: 'salon', domain: 'glow.example' };
    const kb = '[Services] Haircut USD 45.\n\n[Policy] We take a USD 15 booking fee upfront to hold your appointment, deducted from your service.';
    const r = await ask(salon, kb, 'Do I have to pay anything upfront to book?');
    expectClean(r, 'salon upfront');
    expect(r).toMatch(/15/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('deposit refund ask binds plural / refunded wording', async () => {
    const kb = '[Services] Dental checkup USD 80.\n\n[Booking] A USD 25 deposit is required to book. Deposits are refundable if you cancel 48 hours ahead.';
    const r = await ask(dentist, kb, 'Is the deposit refundable if I cancel?');
    expectClean(r, 'refund plural');
    expect(r).toMatch(/48 hours/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('compound: checkup price + deposit both answered', async () => {
    const r = await ask(dentist, DKB, 'How much is a checkup and do I need a deposit to book?');
    expectClean(r, 'compound');
    expect(r).toMatch(/80/);
    expect(r).toMatch(/25/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('guards: unlisted and refund-only lines stay honest, price control untouched', async () => {
    const u = await ask(dentist, '[Services] Dental checkup USD 80.',
      'Do I need to pay a deposit to book?');
    expectClean(u, 'unlisted');
    expect(u).toMatch(/deposit/i);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/USD ?25|50%/);
    const refundOnly = '[Services] Dental checkup USD 80.\n\n[Policy] Deposits are refundable if you cancel 48 hours ahead.';
    const s = await ask(dentist, refundOnly, 'How much deposit do I need to pay to book?');
    expectClean(s, 'refund-only sibling');
    expect(s).toMatch(HONEST);
    const p = await ask(dentist, DKB, 'How much is a dental checkup?');
    expectClean(p, 'price control');
    expect(p).toMatch(/80/);
  }, 60000);
});
