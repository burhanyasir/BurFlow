import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 20:53 PKT (PR #228 6e901b7), DURATION
// facet class, two instances:
// (a) DENT "teeth cleaning ki price kya hai aur kitna time
//     lagta hai?" -> "duration yahan listed nahi hai" although
//     the Teeth Cleaning card Details list "45 minutes".
// (b) CONS "consultation session kitni dair ka hota hai?" ->
//     price only (US$150), duration dropped although the
//     Strategy Consultation Details list "One hour video call"
//     and Discovery Call lists "Free 30 minute introductory".
// Typed duration record bound to the named service's own card
// block (digit AND word-number durations: "45 minutes",
// "One hour", "30 minute"), never a sibling's duration, never
// invented, honest specific when truly not listed, never
// price-only when duration was asked and is listed.

const CONS = `[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant, written summary included.

[Discovery Call] Service: Discovery Call
Price: USD 0.00
Details: Free 30 minute introductory call to understand your goals, no obligation.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels with a written action plan, delivered in 7 days.

[Operations Review] Service: Operations Review
Price: USD 899.00
Details: Two week review of business operations and processes with recommendations.

[Monthly Advisory] Service: Monthly Advisory
Price: USD 1200.00
Details: Four consultation hours per month plus email support, billed monthly.

[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.`;
const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time. Please arrive 10 minutes early.',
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
const C = { companyName: 'DEMO NorthPeak', businessType: 'consultant', industry: 'Business consultant' };
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('duration 2053 (a): dentist named-service duration from own card', () => {
  it('exact live DENT compound price+duration: 45 minutes AND £65, no false decline', async () => {
    const a = await ask('teeth cleaning ki price kya hai aur kitna time lagta hai?', DENT, D);
    expect(a).toMatch(/45\s*(minutes?|minute|min)/i);
    expect(a).toContain('65');
    expect(a).not.toMatch(/duration[^.]{0,60}listed nahi/i);
  });
  it('EN chip wording: How long does teeth cleaning take? -> 45', async () => {
    const a = await ask('How long does teeth cleaning take?', DENT, D);
    expect(a).toMatch(/45\s*(minutes?|minute|min)/i);
    expect(a).not.toMatch(/not listed/i);
  });
  it('RU paraphrase: teeth cleaning mein kitni dair lagti hai? -> 45', async () => {
    const a = await ask('teeth cleaning mein kitni dair lagti hai?', DENT, D);
    expect(a).toMatch(/45\s*(minutes?|minute|min)/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('binding: dental checkup duration is its own 30, never cleaning 45', async () => {
    const a = await ask('dental checkup kitna time leta hai?', DENT, D);
    expect(a).toMatch(/30\s*(minutes?|minute|min)/i);
    expect(a).not.toMatch(/45\s*(minutes?|minute)/i);
  });
  it('honest neighbour: whitening duration not listed, price kept, nothing invented', async () => {
    const a = await ask('teeth whitening kitna time lagta hai?', DENT, D);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toContain('299');
    expect(a).not.toMatch(/\b(30|45)\s*(minutes?|minute)\b/i);
  });
  it('price-only neighbour unchanged: teeth cleaning price -> 65, no decline', async () => {
    const a = await ask('teeth cleaning ki price kya hai?', DENT, D);
    expect(a).toContain('65');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
});

describe('duration 2053 (b): consultant session duration, word numbers', () => {
  it('exact live CONS: consultation session kitni dair -> one hour, not price-only', async () => {
    const a = await ask('consultation session kitni dair ka hota hai?', CONS, C);
    expect(a).toMatch(/one hour|1 hour|ek ghanta/i);
    expect(a).not.toMatch(/30\s*minute/i);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('EN: How long is the strategy consultation? -> one hour', async () => {
    const a = await ask('How long is the strategy consultation?', CONS, C);
    expect(a).toMatch(/one hour|1 hour/i);
    expect(a).not.toMatch(/not listed/i);
  });
  it('RU discovery call duration -> its own 30 minute, never one hour', async () => {
    const a = await ask('discovery call kitni dair ki hoti hai?', CONS, C);
    expect(a).toMatch(/30\s*minute/i);
    expect(a).not.toMatch(/one hour/i);
  });
  it('compound price+duration: strategy consultation price aur duration -> 150 + one hour', async () => {
    const a = await ask('strategy consultation ki price kya hai aur kitna time lagta hai?', CONS, C);
    expect(a).toContain('150');
    expect(a).toMatch(/one hour|1 hour|ek ghanta/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('neighbour: reschedule notice stays 24 hours, not session duration', async () => {
    const a = await ask('consultation reschedule karne ke liye kitna notice chahiye?', CONS, C);
    expect(a).toMatch(/24\s*hours?/i);
  });
  it('compound completion: price-only answer + duration ask gets listed duration appended', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'consultation session kitni dair ka hota hai?', CONS, 'roman-urdu',
      'Strategy Consultation ki listed price US$150.00 hai.'));
    expect(t).toMatch(/one hour|1 hour|ek ghanta/i);
    expect(t).not.toMatch(/listed nahi/i);
  });
  it('compound completion: false duration decline beside listed 45 is corrected', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'teeth cleaning ki price kya hai aur kitna time lagta hai?', DENT, 'roman-urdu',
      'Teeth Cleaning ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price £65.00 hai.'));
    expect(t).toMatch(/45\s*(minutes?|minute)/i);
  });
});
