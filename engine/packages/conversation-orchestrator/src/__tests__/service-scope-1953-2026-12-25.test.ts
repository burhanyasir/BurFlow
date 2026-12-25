import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 (PR #228 6e901b7), service-scope
// misroute class, four instances:
// (a) CONS "kya aap tax filing bhi kar dete hain companies
//     ki?" -> "GST/tax price mein included hai ya nahi listed
//     nahi" (service-scope ask answered as tax-in-price).
// (b) CONS "pehli meeting free hoti hai ya paid?" -> generic
//     canned decline, although a free Discovery Call and a
//     priced Strategy Consultation are listed.
// (c) HOME "kya aap meri website par WhatsApp se order le
//     sakte hain?" -> generic not-listed, no steer to the
//     listed features/integrations.
// (d) DENT "appointment reschedule karni ho to kaise hogi?"
//     -> contradictory double answer (capture note + listed
//     nahi + team connect garble).
// Typed generic: scope/capability asks answered from the
// tenant's listed services/features (present confirms,
// absent facet-named honest + steer), tax-in-price only when
// actually asked, first-meeting from the listed consultation
// record, reschedule one coherent capture answer.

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
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites. It answers visitor questions, recommends products, captures leads and books demos through a website chat widget.',
  '[Plans] Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[Features] Website chat widget, product recommendations, lead capture, demo booking, visitor behaviour tracking, owner dashboard. Integrations: Shopify, WooCommerce and custom websites via embed script.',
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
const H = { companyName: 'BurFlow', businessType: 'saas', industry: 'Software' };
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
const CANNED_RU = 'Ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga. Services, pricing ya appointments ke baray mein poochein — ya main aap ko team se connect kar dunga.';

describe('service-scope 1953 (a): scope ask is not tax-in-price', () => {
  it('exact live CONS RU: tax filing honest + listed services steer, no tax-in-price', async () => {
    const a = await ask('kya aap tax filing bhi kar dete hain companies ki?', CONS, C);
    expect(a).toMatch(/tax filing[^.]{0,60}listed nahi/i);
    expect(a).toContain('Strategy Consultation');
    expect(a).toContain('Marketing Audit');
    expect(a).not.toMatch(/GST\/tax price mein included/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('EN CONS: tax filing not listed + steer, no GST-inclusion', async () => {
    const a = await ask('Do you also do tax filing for companies?', CONS, C);
    expect(a).toMatch(/tax filing[^.]{0,80}(not in the listed|not listed)/i);
    expect(a).toContain('Strategy Consultation');
    expect(a).not.toMatch(/Whether GST\/tax is included/i);
  });
  it('present scope CONS: marketing audit confirmed listed', async () => {
    const a = await ask('kya aap marketing audit bhi kar dete hain?', CONS, C);
    expect(a).toMatch(/Marketing Audit/i);
    expect(a).toMatch(/listed/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('generic absent scope DENT: braces honest + dental steer', async () => {
    const a = await ask('kya aap braces bhi kar dete hain?', DENT, D);
    expect(a).toMatch(/braces[^.]{0,60}listed nahi/i);
    expect(a).toContain('Dental Checkup');
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('present scope unit: canned replaced by listed confirm + price', () => {
    const c = compoundTwoQuestionCompletion(
      'kya aap marketing audit bhi kar dete hain?', CONS, 'roman-urdu', CANNED_RU);
    expect(c?.replace || '').toMatch(/Marketing Audit/);
    expect(c?.replace || '').toContain('499');
  });
  it('covered scope answer: no duplicate segment', () => {
    const c = compoundTwoQuestionCompletion(
      'kya aap tax filing bhi kar dete hain companies ki?', CONS, 'roman-urdu',
      'tax filing yahan listed nahi hai. Yahan listed services ye hain: Strategy Consultation USD 150, Marketing Audit USD 499.');
    expect(seg(c)).not.toContain('Strategy Consultation');
  });
  it('compound scope + price: both halves', async () => {
    const a = await ask('tax filing kar dete hain kya, aur strategy consultation ki price kya hai?', CONS, C);
    expect(a).toContain('150');
    expect(a).toMatch(/tax filing[^.]{0,80}listed nahi/i);
  });
});

describe('service-scope 1953 (b): first meeting free/paid', () => {
  it('exact live CONS RU: free Discovery Call + paid consultation, no canned', async () => {
    const a = await ask('pehli meeting free hoti hai ya paid?', CONS, C);
    expect(a).toMatch(/Discovery Call/);
    expect(a).toMatch(/free/i);
    expect(a).toContain('150');
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('EN CONS: first meeting free discovery + 150', async () => {
    const a = await ask('Is the first meeting free or paid?', CONS, C);
    expect(a).toMatch(/Discovery Call/);
    expect(a).toMatch(/free/i);
    expect(a).toContain('150');
  });
  it('generic DENT no free record: honest + listed checkup price', async () => {
    const a = await ask('pehli visit free hoti hai ya paid?', DENT, D);
    expect(a).toMatch(/free[^.]{0,60}listed nahi|listed nahi[^.]{0,60}free/i);
    expect(a).toContain('45');
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('covered first-meeting answer: no duplicate', () => {
    const c = compoundTwoQuestionCompletion(
      'pehli meeting free hoti hai ya paid?', CONS, 'roman-urdu',
      'Pehli meeting ke tor par Discovery Call free listed hai. Strategy Consultation USD 150 listed hai.');
    expect(seg(c)).not.toContain('Discovery Call');
  });
});

describe('service-scope 1953 (c): capability absent + listed steer', () => {
  it('exact live HOME RU: WhatsApp order honest + named features/integrations steer', async () => {
    const a = await ask('kya aap meri website par WhatsApp se order le sakte hain?', HOME, H);
    expect(a).toMatch(/whatsapp[^.]{0,60}listed nahi/i);
    expect(a).toMatch(/chat widget/i);
    expect(a).toMatch(/Shopify/);
    expect(a).not.toMatch(/ye cheez yahan listed nahi/i);
  });
  it('EN HOME: substantive channel picture untouched, no double honest', async () => {
    const a = await ask('Can you take orders on my website through WhatsApp?', HOME, H);
    expect(a).toMatch(/WhatsApp/);
    expect(a).not.toMatch(/not in the listed details here, so I cannot promise/i);
  });
});

describe('service-scope 1953 (d): reschedule single coherent capture', () => {
  it('exact live DENT RU: capture only, no listed-nahi tail', async () => {
    const a = await ask('appointment reschedule karni ho to kaise hogi?', DENT, D);
    expect(a).toMatch(/reschedule/i);
    expect(a).toMatch(/note kar/i);
    expect(a).toMatch(/naam/i);
    expect(a).not.toMatch(/listed tareeqa yahan listed nahi/i);
    expect(a).not.toMatch(/main team se connect kar dunga/i);
  });
  it('EN DENT: capture only, no honest tail', async () => {
    const a = await ask('How do I reschedule my appointment?', DENT, D);
    expect(a).toMatch(/reschedule/i);
    expect(a).not.toMatch(/listed way to reschedule is not listed/i);
    expect(a).not.toMatch(/I can connect you/i);
  });
  it('CONS listed reschedule line beside capture, no contradiction', async () => {
    const a = await ask('appointment reschedule karni ho to kaise hogi?', CONS, C);
    expect(a).toMatch(/reschedule/i);
    expect(a).toContain('24');
    expect(a).not.toMatch(/listed nahi/i);
  });
});

describe('service-scope 1953 neighbours', () => {
  it('legit tax-in-price ask still tax-in-price honest', async () => {
    const a = await ask('kya price mein tax included hai?', CONS, C);
    expect(a).toMatch(/GST\/tax price mein included/i);
    expect(a).toMatch(/listed nahi/i);
  });
  it('GST included on product still honest (brain32 shape)', async () => {
    const a = await ask('kya vest par GST included hai', DENT, D);
    expect(a).toMatch(/GST[^.]*listed nahi/i);
  });
  it('services list chip untouched (brain188 shape)', async () => {
    const a = await ask('What services do you offer?', CONS, C);
    expect(a).toContain('Strategy Consultation');
    expect(a).toContain('Monthly Advisory');
    expect(a).not.toMatch(/listed nahi/i);
  });
});
