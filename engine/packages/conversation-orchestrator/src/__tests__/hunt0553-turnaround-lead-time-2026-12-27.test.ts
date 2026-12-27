import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0553 Team1 brain (2026-12-27): turnaround / lead-time
 * listed but canned or false-honest. "How long does X take"
 * binds the tenant's production/turnaround line, but the
 * same fact asked as "turnaround time" (named, bare chip,
 * RU) canned, "lead time on <product>" answered not-listed
 * when the KB words it production time / turnaround / made
 * to order, "when will it be ready" canned, a consultant
 * brand-audit turnaround was hijacked by an accountant-audit
 * decline, and a price+turnaround compound dropped the
 * turnaround half. One typed facet class (the brain82
 * lead-time shape widened): turnaround/lead-time/ready asks
 * bind the asked record's own time line (namedDurationBinding)
 * or a storewide turnaround/production/lead-time policy line,
 * never a sibling record's time and never a pure delivery
 * estimate dressed as turnaround. Unlisted stays facet-named
 * honest; rush/photo/dry-cleaning shapes keep their facets.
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
    tenantId: 'hunt0553-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const store = { companyName: 'Gift Store', businessType: 'ecommerce', domain: 'gift.example' };
const SIB = '[Products] Custom Engraved Mug USD 30. Production time is 5 business days before shipping.\n\n[Products] Photo Blanket USD 60. Production time is 9 business days before shipping.';
const consultant = { companyName: 'Bright Advice', businessType: 'consultant', domain: 'bright.example' };
const CKB = '[Services] Brand Audit USD 900. Turnaround for the brand audit is 10 working days from kickoff.';
const restaurant = { companyName: 'Olive Table', businessType: 'restaurant', domain: 'olive.example' };
const RKB = '[Menu] Mains from USD 18.\n\n[Catering] Catering orders need a lead time of 3 days. We cater for groups of 20 or more.';
const print = { companyName: 'Quick Print', businessType: 'printing', domain: 'qp.example' };
const PKB = '[Services] Business Cards USD 40 for 100. Standard turnaround is 2 business days. Rush turnaround is 24 hours for an extra USD 15.';
const salon = { companyName: 'Glow Salon', businessType: 'salon', domain: 'glow.example' };
const SKB = '[Services] Haircut USD 45, takes 45 minutes. Balayage USD 180, takes 3 hours.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('hunt0553 turnaround/lead-time facet', () => {
  it('ecommerce: turnaround named / chip / RU / ready asks quote the listed production time', async () => {
    for (const q of ["What's the turnaround time for the custom engraved mug?",
      'turnaround kitna hai custom mug ka?',
      'When will the custom mug be ready?']) {
      const r = await ask(store, SIB, q);
      expectClean(r, q);
      expect(r, q).toMatch(/5 business days/);
      expect(r, q).not.toMatch(/9 business days/);
      expect(r, q).not.toMatch(HONEST);
    }
    const chip = await ask(store, SIB, 'Turnaround time');
    expectClean(chip, 'chip');
    expect(chip).toMatch(/business days/);
    expect(chip).not.toMatch(HONEST);
  }, 60000);

  it('lead-time ask binds production/turnaround/made-to-order wording, sibling never', async () => {
    const b = await ask(store, SIB, 'What is the lead time on the photo blanket?');
    expectClean(b, 'blanket lead');
    expect(b).toMatch(/9 business days/);
    expect(b).not.toMatch(/5 business days/);
    expect(b).not.toMatch(HONEST);
    const m = await ask(store,
      '[Products] Custom Mug USD 30. Made to order in 4 days.',
      "What's the turnaround time for the custom mug?");
    expectClean(m, 'made to order');
    expect(m).toMatch(/4 days/);
    expect(m).not.toMatch(HONEST);
    const c = await ask(restaurant, RKB, 'How much lead time do you need for catering?');
    expectClean(c, 'catering lead');
    expect(c).toMatch(/3 days/);
    expect(c).not.toMatch(HONEST);
  }, 60000);

  it('consultant + printing + salon turnaround binds own record', async () => {
    const a = await ask(consultant, CKB, 'What is the turnaround time for the brand audit?');
    expectClean(a, 'brand audit');
    expect(a).toMatch(/10 working days/);
    expect(a).not.toMatch(/accountant/i);
    expect(a).not.toMatch(HONEST);
    const p = await ask(print, PKB, 'What is your turnaround time?');
    expectClean(p, 'printing bare');
    expect(p).toMatch(/2 business days/);
    expect(p).not.toMatch(HONEST);
    const s = await ask(salon, SKB, 'What is the turnaround time for a haircut?');
    expectClean(s, 'salon');
    expect(s).toMatch(/45 minutes/);
    expect(s).not.toMatch(HONEST);
  }, 60000);

  it('compound: price + turnaround both answered', async () => {
    const r = await ask(store, SIB,
      'How much is the photo blanket and what is its turnaround time?');
    expectClean(r, 'compound');
    expect(r).toMatch(/60/);
    expect(r).toMatch(/9 business days/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('guards: unlisted honest, delivery-only never dressed as turnaround, controls untouched', async () => {
    const u = await ask(print, '[Services] Business Cards USD 40.',
      'What is your turnaround time?');
    expectClean(u, 'unlisted');
    expect(u).toMatch(/turnaround/i);
    expect(u).toMatch(HONEST);
    const d = await ask(store,
      '[Products] Custom Mug USD 30. Delivery takes 7 to 10 days.',
      "What's the turnaround time for the custom mug?");
    expectClean(d, 'delivery only');
    expect(d).toMatch(HONEST);
    expect(d).not.toMatch(/7 to 10 days/);
    const h = await ask(store, SIB, 'How long does it take to make the custom engraved mug?');
    expectClean(h, 'how-long control');
    expect(h).toMatch(/5 business days/);
    const rush = await ask(print, PKB, 'Do you offer rush turnaround?');
    expectClean(rush, 'rush control');
    expect(rush).toMatch(/24 hours/);
    const neg = await ask(print,
      '[Services] Business Cards USD 40. We do not offer rush turnaround.',
      'Do you offer rush turnaround?');
    expectClean(neg, 'negated rush');
    expect(neg).toMatch(/do not offer rush/i);
  }, 60000);
});
