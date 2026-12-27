import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup0432 Team1 brain (2026-12-27): student/bulk discount
 * listed-but-false-honest. The group-discount facets matched
 * only the singular group word in the KB line and only
 * discount/off/save wording, so "Students get 10% off…",
 * "Seniors receive 15% off…", "Student concession: 10%
 * reduced price…" and "Student rate is AUD 49.95…" all
 * answered "not listed" beside the listed fact; a plural
 * ask ("students ko discount milta hai kya?") fell to the
 * objection boilerplate; pensioner/concession asks had no
 * facet at all. The bulk path answered "A bulk/wholesale
 * rate is not listed here" unconditionally — pure ask,
 * chip, RU and quantity+product alike — beside a listed
 * "Bulk discount: orders of 20 or more units receive 15%
 * off", and quantity/trade discount asks dumped the
 * product price. One typed discount-class binding: the
 * named beneficiary/type (student/senior/pensioner/
 * teacher/veteran/military/concession, bulk/wholesale/
 * quantity, trade) binds its own listed line in singular
 * or plural, discount/concession/rate wording; sibling
 * groups never bind; negated lines stay honest; unlisted
 * stays facet-named honest.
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
    tenantId: 'sup0432-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const store = { companyName: 'PetStore', businessType: 'ecommerce store', domain: 'pet.example' };
const dentist = { companyName: 'Smile Dental', businessType: 'dentist', domain: 'smile.example' };
const gym = { companyName: 'FitPro', businessType: 'gym', domain: 'fit.example' };
const saas = { companyName: 'CloudDesk', businessType: 'saas', domain: 'cloud.example' };
const VEST = 'Product: Cooling Vest\nPrice: AUD 59.95';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup0432 discount-class facet', () => {
  it('plural KB group lines bind: students / seniors / teachers / veterans', async () => {
    const s = await ask(store, `${VEST}\n\n[Offers] Students get 10% off with a valid student card.`,
      'Do you offer a student discount?');
    expectClean(s, 'students kb');
    expect(s).toMatch(/10%/);
    expect(s).not.toMatch(HONEST);
    const d = await ask(dentist,
      '[Services] Dental checkup USD 80.\n\n[Offers] Seniors receive 15% off checkups on Tuesdays.',
      'Do you offer a senior discount?');
    expectClean(d, 'seniors kb');
    expect(d).toMatch(/15%/);
    expect(d).not.toMatch(HONEST);
    const t = await ask(store, `${VEST}\n\n[Offers] Teachers get 10% off with school ID.`,
      'Do you offer a teacher discount?');
    expectClean(t, 'teachers kb');
    expect(t).toMatch(/10%/);
    expect(t).not.toMatch(HONEST);
    const v = await ask(store, `${VEST}\n\n[Offers] Veterans receive 10% off.`,
      'Do you offer a veteran discount?');
    expectClean(v, 'veterans kb');
    expect(v).toMatch(/10%/);
    expect(v).not.toMatch(HONEST);
  }, 60000);

  it('concession / rate KB wording binds; pensioner + concession asks bind', async () => {
    const c = await ask(store,
      `${VEST}\n\n[Offers] Student concession: 10% reduced price with a valid student card.`,
      'Do you offer a student discount?');
    expectClean(c, 'student concession kb');
    expect(c).toMatch(/10%/);
    expect(c).not.toMatch(HONEST);
    const r = await ask(store,
      `${VEST}\n\n[Offers] Student rate is AUD 49.95 with a valid student card.`,
      'Do you offer a student discount?');
    expectClean(r, 'student rate kb');
    expect(r).toMatch(/49\.95/);
    expect(r).not.toMatch(HONEST);
    const p = await ask(dentist,
      '[Services] Dental checkup USD 80.\n\n[Offers] Pensioner discount: 15% off checkups on Tuesdays.',
      'Do you offer a pensioner discount?');
    expectClean(p, 'pensioner ask');
    expect(p).toMatch(/15%/);
    expect(p).not.toMatch(HONEST);
    const g = await ask(gym,
      '[Classes] Yoga class USD 20.\n\n[Offers] Concession discount: 20% off memberships for concession card holders.',
      'Do you offer a concession discount?');
    expectClean(g, 'concession ask');
    expect(g).toMatch(/20%/);
    expect(g).not.toMatch(HONEST);
  }, 60000);

  it('plural + RU asks and chip shape bind the listed line', async () => {
    const kb = `${VEST}\n\n[Offers] Student discount: 10% off with a valid student card.`;
    const ru = await ask(store, kb, 'students ko discount milta hai kya?');
    expectClean(ru, 'students ru ask');
    expect(ru).toMatch(/10%/);
    expect(ru).not.toMatch(HONEST);
    const chip = await ask(store,
      `${VEST}\n\n[Offers] Students get 10% off with a valid student card.`,
      'Student discount');
    expectClean(chip, 'student chip');
    expect(chip).toMatch(/10%/);
    expect(chip).not.toMatch(HONEST);
    const bulkChip = await ask(store,
      `${VEST}\n\n[Wholesale] Bulk discount: orders of 20 or more units receive 15% off.`,
      'Bulk discount');
    expectClean(bulkChip, 'bulk chip');
    expect(bulkChip).toMatch(/15%/);
    expect(bulkChip).not.toMatch(HONEST);
  }, 60000);

  it('bulk/wholesale/quantity/trade listed lines bind, never false-honest', async () => {
    const kb = `${VEST}\n\n[Wholesale] Bulk discount: orders of 20 or more units receive 15% off.`;
    for (const q of ['Do you offer a bulk discount?', 'bulk discount milta hai kya?',
      'Do you offer wholesale pricing?', 'Do you offer a quantity discount?']) {
      const r = await ask(store, kb, q);
      expectClean(r, q);
      expect(r, q).toMatch(/15%/);
      expect(r, q).not.toMatch(HONEST);
    }
    const qty = await ask(store, kb,
      'If I buy 20 cooling vests, do I get a bulk discount?');
    expectClean(qty, 'bulk qty product');
    expect(qty).toMatch(/15%/);
    expect(qty).not.toMatch(HONEST);
    const trade = await ask(store,
      `${VEST}\n\n[Trade] Trade discount: 20% off for registered trade accounts.`,
      'Do you offer a trade discount?');
    expectClean(trade, 'trade ask');
    expect(trade).toMatch(/20%/);
    expect(trade).not.toMatch(HONEST);
  }, 60000);

  it('saas student discount listed binds without a contradictory no-discount half', async () => {
    const r = await ask(saas,
      '[Plans] Starter $29/month. Pro $49/month.\n\n[Offers] Student discount: 50% off the Pro plan with a student email.',
      'Do you offer a student discount?');
    expectClean(r, 'saas student');
    expect(r).toMatch(/50%/);
    expect(r).not.toMatch(/do not have a discount|not listed/i);
  }, 60000);

  it('compound student discount + price both answered', async () => {
    const r = await ask(dentist,
      '[Services] Dental checkup USD 80.\n\n[Offers] Students receive 10% off checkups.',
      'Do you offer a student discount, and how much is a checkup?');
    expectClean(r, 'compound');
    expect(r).toMatch(/10%/);
    expect(r).toMatch(/80/);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('guards: unlisted, negated and sibling-group lines stay honest', async () => {
    const u = await ask(store, VEST, 'Do you offer a student discount?');
    expectClean(u, 'student unlisted');
    expect(u).toMatch(HONEST);
    const ub = await ask(store, VEST, 'Do you offer a bulk discount?');
    expectClean(ub, 'bulk unlisted');
    expect(ub).toMatch(HONEST);
    const neg = await ask(store,
      `${VEST}\n\n[Offers] No student discount is available.`,
      'Do you offer a student discount?');
    expectClean(neg, 'student negated');
    expect(neg).toMatch(HONEST);
    const sib = await ask(store,
      `${VEST}\n\n[Offers] Senior discount: 15% off for seniors.`,
      'Do you offer a student discount?');
    expectClean(sib, 'sibling senior');
    expect(sib).toMatch(HONEST);
    expect(sib).not.toMatch(/15% off for seniors/);
    const sibBulk = await ask(store,
      `${VEST}\n\n[Offers] Student discount: 10% off with a valid student card.`,
      'Do you offer a bulk discount?');
    expectClean(sibBulk, 'sibling student vs bulk');
    expect(sibBulk).toMatch(HONEST);
  }, 60000);

  it('controls: plain price and deals ask untouched', async () => {
    const p = await ask(store, VEST, 'How much is the cooling vest?');
    expectClean(p, 'price control');
    expect(p).toMatch(/59\.95/);
    const deals = await ask(store,
      `${VEST}\n\n[Sale] Christmas Sale is on now. Cooling Vest sale price AUD 59.95, was AUD 79.95.`,
      'Any deals?');
    expectClean(deals, 'deals control');
    expect(deals).toMatch(/Christmas Sale|59\.95/);
  }, 60000);
});
