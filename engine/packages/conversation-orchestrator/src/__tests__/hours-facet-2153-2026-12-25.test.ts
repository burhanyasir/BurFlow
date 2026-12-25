import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Live probe 2026-12-25 21:53 PKT (PR #229), hours day-set +
// facet-completeness class, four instances:
// 1. DENT "Saturday ko clinic khula hota hai?" quoted
//    "Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm"
//    then contradicted itself: "Saturday listed dinon mein
//    nahi hai". A day range plus a separate extra-day clause
//    is one day-set; never quote-then-deny the same day.
// 2. DENT "root canal mein kitni visits lagti hain aur price
//    kya hai?" -> price only, visits facet silently dropped
//    (visits not in KB -> facet-named honest, price kept).
// 3. CONS "monthly advisory mein kya kya shamil hai aur
//    charges kya hain?" -> blanket included/extra decline,
//    listed US$1200 charges dropped. Included details come
//    from the card Details when listed; price always answered.
// 4. HOME "kya mein kabhi bhi cancel kar sakta hoon, koi
//    lock-in hai?" -> lock-in honest only, listed cancel
//    terms dropped.
// Class: typed hours record day-set parsing (range + extra
// day clauses + closed-day clauses, plurals) and compound
// facet completion (every asked facet gets its listed answer
// or a facet-named honest; never a silent drop or a blanket
// decline when part is listed). Synthetic demo-like KBs.

const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish, 45 minutes.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Treatment for infected or damaged tooth pulp.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat.',
].join('\n\n');
const DENT_VISITS = DENT.replace(
  'Treatment for infected or damaged tooth pulp.',
  'Usually completed in two visits, one week apart.',
);
const REST = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Reservations can be requested through this chat.',
].join('\n\n');
const SALON = [
  '[DEMO Glow Test Salon] DEMO test salon. Hair services, prices in Australian dollars.',
  '[Haircut] Service: Haircut\nPrice: A$60.00\nDetails: Cut and finish, 45 minutes.',
  '[Opening hours] Open Monday to Saturday 9am to 6pm, closed on Sundays.',
].join('\n\n');
const CONS = `[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant, written summary included.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels with a written action plan, delivered in 7 days.

[Monthly Advisory] Service: Monthly Advisory
Price: USD 1200.00
Details: Four consultation hours per month plus email support, billed monthly.

[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule.`;
const CONS_NODETAILS = CONS.replace(
  'Details: Four consultation hours per month plus email support, billed monthly.',
  'Details: Ongoing advisory for growing companies.',
);
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for businesses. Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[Cancellation] You can cancel your plan at any time from your dashboard. Access continues until the end of the current billing period.',
  '[Demo] Book a demo through this chat and the team will confirm a time.',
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
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const R = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
const S = { companyName: 'DEMO Glow', businessType: 'salon', industry: 'Hair salon' };
const C = { companyName: 'DEMO NorthPeak', businessType: 'consulting', industry: 'Business consulting' };
const H = { companyName: 'BurFlow', businessType: 'saas', industry: 'Software' };

describe('hours day-set 2153: range + extra day clause', () => {
  it('exact live DENT RU Saturday -> open 9am-1pm, never quote-then-deny', async () => {
    const a = await ask('Saturday ko clinic khula hota hai?', DENT, D);
    expect(a).toMatch(/saturday/i);
    expect(a).toMatch(/1\s?pm/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
    expect(a).not.toMatch(/not among the listed days/i);
  });
  it('EN Saturday open? -> yes with Saturday hours', async () => {
    const a = await ask('Are you open on Saturday?', DENT, D);
    expect(a).toMatch(/saturday/i);
    expect(a).toMatch(/1\s?pm/i);
    expect(a).not.toMatch(/not among the listed days/i);
  });
  it('RU Sunday (not listed anywhere) -> honest not-listed, no invented hours', async () => {
    const a = await ask('Sunday ko clinic khula hota hai?', DENT, D);
    expect(a).toMatch(/sunday/i);
    expect(a).toMatch(/listed dinon mein nahi|not among the listed/i);
  });
  it('EN Sunday open? -> honest not-listed', async () => {
    const a = await ask('Are you open on Sunday?', DENT, D);
    expect(a).toMatch(/sunday/i);
    expect(a).toMatch(/not among the listed|not listed/i);
  });
  it('RU weekday inside range: Wednesday khula? -> 9am-5pm', async () => {
    const a = await ask('Wednesday ko clinic khula hota hai?', DENT, D);
    expect(a).toMatch(/5\s?pm/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
  it('REST Monday closed-on-Mondays plural -> closed verdict', async () => {
    const a = await ask('Monday ko restaurant khula hota hai?', REST, R);
    expect(a).toMatch(/monday/i);
    expect(a).toMatch(/band|closed/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
  it('REST Sunday inside Tue-Sun range -> open 12-10', async () => {
    const a = await ask('Sunday ko restaurant khula hota hai?', REST, R);
    expect(a).toMatch(/10\s?pm/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
    expect(a).not.toMatch(/band listed/i);
  });
  it('SALON Sunday closed on Sundays -> closed verdict', async () => {
    const a = await ask('Sunday ko salon khula hota hai?', SALON, S);
    expect(a).toMatch(/sunday/i);
    expect(a).toMatch(/band|closed/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
  it('SALON Saturday inside Mon-Sat range -> open', async () => {
    const a = await ask('Saturday ko salon khula hota hai?', SALON, S);
    expect(a).toMatch(/6\s?pm/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
});

describe('hours day-set 2153: closed shapes + accumulated days', () => {
  const SPLIT = [
    '[DEMO BrightCare Test Clinic] DEMO test clinic. Dental treatments, prices in Australian dollars.',
    '[Dental Cleaning] Service: Dental Cleaning\nPrice: AUD 120.00\nDetails: Scale and polish.',
    '[Opening hours] Open Monday to Friday, 9am to 1pm and 4pm to 8pm. Saturday 10am to 2pm. Sunday closed.',
  ].join('\n\n');
  it('day-first "Sunday closed" -> closed verdict', async () => {
    const a = await ask('Sunday ko clinic khula hota hai?', SPLIT, D);
    expect(a).toMatch(/sunday/i);
    expect(a).toMatch(/band|closed/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
  it('split-shift Saturday own hours kept', async () => {
    const a = await ask('Saturday ko clinic khula hota hai?', SPLIT, D);
    expect(a).toMatch(/2\s?pm/i);
    expect(a).not.toMatch(/listed dinon mein nahi/i);
  });
});

describe('facet completeness 2153: visits + price', () => {
  it('exact live DENT RU visits+price -> £450 kept + visits facet-named honest', async () => {
    const a = await ask('root canal mein kitni visits lagti hain aur price kya hai?', DENT, D);
    expect(a).toMatch(/450/);
    expect(a).toMatch(/visits/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('EN visits+price -> price kept + visits honest', async () => {
    const a = await ask('How many visits does a root canal take and what is the price?', DENT, D);
    expect(a).toMatch(/450/);
    expect(a).toMatch(/visits/i);
    expect(a).toMatch(/not listed/i);
  });
  it('visits listed in Details -> quoted, price kept, no false honest', async () => {
    const a = await ask('root canal mein kitni visits lagti hain aur price kya hai?', DENT_VISITS, D);
    expect(a).toMatch(/450/);
    expect(a).toMatch(/two visits/i);
    expect(a).not.toMatch(/visits[^.]*listed nahi/i);
  });
});

describe('facet completeness 2153: included contents + charges', () => {
  it('exact live CONS RU included+charges -> Details contents + US$1200', async () => {
    const a = await ask('monthly advisory mein kya kya shamil hai aur charges kya hain?', CONS, C);
    expect(a).toMatch(/1,?200/);
    expect(a).toMatch(/four consultation hours|email support/i);
    expect(a).not.toMatch(/shamil hai ya extra\/alag charge hai yahan listed nahi/i);
  });
  it('EN what is included + charges -> contents + price', async () => {
    const a = await ask('What is included in the monthly advisory and what are the charges?', CONS, C);
    expect(a).toMatch(/1,?200/);
    expect(a).toMatch(/four consultation hours|email support/i);
  });
  it('other service included+price: marketing audit -> contents + 499', async () => {
    const a = await ask('marketing audit mein kya kya shamil hai aur charges kya hain?', CONS, C);
    expect(a).toMatch(/499/);
    expect(a).toMatch(/written action plan|review of your marketing/i);
  });
  it('contents not really listed -> honest on that facet only, price still answered', async () => {
    const a = await ask('monthly advisory mein kya kya shamil hai aur charges kya hain?', CONS_NODETAILS, C);
    expect(a).toMatch(/1,?200/);
    expect(a).toMatch(/shamil|included/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
});

describe('facet completeness 2153: cancel + lock-in', () => {
  it('exact live HOME RU cancel+lock-in -> listed cancel terms + lock-in honest', async () => {
    const a = await ask('kya mein kabhi bhi cancel kar sakta hoon, koi lock-in hai?', HOME, H);
    expect(a).toMatch(/cancel/i);
    expect(a).toMatch(/any time|kabhi bhi|dashboard|billing period/i);
    expect(a).toMatch(/lock-in/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('EN cancel anytime + lock-in -> cancel terms + lock-in honest', async () => {
    const a = await ask('Can I cancel at any time, and is there a lock-in?', HOME, H);
    expect(a).toMatch(/cancel/i);
    expect(a).toMatch(/any time|dashboard|billing period/i);
    expect(a).toMatch(/lock-in/i);
    expect(a).toMatch(/not listed/i);
  });
  it('cancel alone still answered from KB', async () => {
    const a = await ask('kya mein kabhi bhi cancel kar sakta hoon?', HOME, H);
    expect(a).toMatch(/cancel/i);
    expect(a).toMatch(/any time|kabhi bhi|dashboard|billing period/i);
  });
});
