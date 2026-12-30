import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { dealsReply } from '../advanced-sales';
import { sanitizeComposedAnswer } from '../tenant-grounding';
import {
  shadowCompareQuantityTurn,
  summarizeShadowGateMeasurements,
  type CatalogueRow,
} from '../quote-engine';

/**
 * Fixship 2042 slice A (2026-12-30):
 * 1. Single-price ask with a generic form noun ("strategy
 *    session") declined live while the quantity form totalled
 *    US$300 — the quantity path treats "session" as a non-naming
 *    unit word, the single path counted it as a second named
 *    term the title ("Strategy Consultation") had to hit.
 *    Class fix, every business type: a generic form noun beside
 *    a distinctive term that binds exactly one priced record
 *    quotes that record's single price; shared/ambiguous terms
 *    still clarify, never a silent pick.
 * 2. Stale sale date: KB still carrying an expired sale end
 *    ("ends 22 Dec", rescan pending) answered "sale khatam ho
 *    chuki hai, nahi chal rahi" while the sale was still on.
 *    An expired KB date is stale-prone (extension/rescan lag):
 *    suppress the date and the ended claim, say the current end
 *    is not confirmed here and listed prices are current.
 * 3. Catalogue shadow gates: coverage / clarify / verifier
 *    measurement on the shadow compare, aggregate summary —
 *    observe only, legacy answer still sends unchanged.
 */

const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 75.00\nDetails: Assessment and treatment plan for dental implants.',
  '[Opening hours] We are open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
].join('\n\n');
const SHOP_KB = [
  '[Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95',
  '[Cooling Mat] Product: Dog Cooling Mat\nPrice: AUD 49.95\nVariant: M / Single | Price: AUD 49.95',
  '[Laptop Stand] Product: Laptop Stand\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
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
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
const SHOP: any = { companyName: 'Pet Shop', businessType: 'ecommerce', industry: 'E-commerce' };

describe('fixship2042 single price + generic form noun', () => {
  it('consultant exact live ask: strategy session -> US$150, no decline', async () => {
    const out = await ask('How much is a strategy session?', CONSULTANT_KB, CONSULTANT);
    console.log('CONS-SINGLE =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/don't have that|won't guess|not listed/i);
  });
  it('consultant quantity still US$300 total', async () => {
    const out = await ask('2 strategy session ka total kitna hoga?', CONSULTANT_KB, CONSULTANT);
    console.log('CONS-QTY =>', out.responseText);
    expect(out.responseText).toMatch(/300/);
  });
  it('consultant appointment synonym: marketing appointment -> 499', async () => {
    const out = await ask('How much is a marketing appointment?', CONSULTANT_KB, CONSULTANT);
    console.log('CONS-APPT =>', out.responseText);
    expect(out.responseText).toMatch(/499/);
  });
  it('dentist: implant session -> GBP 75', async () => {
    const out = await ask('How much is an implant session?', DENTIST_KB, DENTIST);
    console.log('DENT-SESSION =>', out.responseText);
    expect(out.responseText).toMatch(/75/);
    expect(out.responseText).not.toMatch(/don't have that|won't guess/i);
  });
  it('restaurant: margherita serving -> EUR 12.50', async () => {
    const out = await ask('How much is a margherita serving?', RESTAURANT_KB, RESTAURANT);
    console.log('REST-SERVING =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
  });
  it('ambiguous shared term + form noun never silently picks one', async () => {
    const out = await ask('How much is a cooling session?', SHOP_KB, SHOP);
    console.log('SHOP-COOLING-SESSION =>', out.responseText);
    // Cooling binds vest + mat at different prices: both named
    // (clarify) or honest decline — never one silent price.
    const mentionsBoth = /59\.95/.test(out.responseText) && /49\.95/.test(out.responseText);
    const honest = /which|konsa|not listed|won't guess|don't have/i.test(out.responseText);
    expect(mentionsBoth || honest).toBe(true);
    if (!mentionsBoth) expect(out.responseText).not.toMatch(/59\.95|49\.95/);
  });
  it('modifier-only neighbour without form noun still clarifies (laptop)', async () => {
    const out = await ask('How much is a laptop?', SHOP_KB, SHOP);
    console.log('SHOP-LAPTOP =>', out.responseText);
    expect(out.responseText).toMatch(/Laptop Stand/);
    expect(out.responseText).not.toMatch(/39\.95/);
  });
});

const STALE_SALE_KB = [
  '[Home] Christmas Sale ends 22 Dec 2020 — prices go back up after 11:59pm AEDT.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95',
  '[Shipping] Shipping is free Australia-wide. Dispatch 1-3 business days.',
].join('\n\n');
const LIVE_SALE_KB = [
  '[Home] Sale policy: Christmas Sale ends 31 Dec 2099 — prices go back up after 11:59pm AEDT.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95',
  '[Shipping] Shipping is free Australia-wide. Dispatch 1-3 business days.',
].join('\n\n');

describe('fixship2042 stale sale date suppress', () => {
  it('expired KB date: no date quoted, no ended/not-running claim (RU)', async () => {
    const out = await ask('Christmas sale kab tak hai, last date kya hai?', STALE_SALE_KB, SHOP);
    console.log('SALE-STALE-RU =>', out.responseText);
    expect(out.responseText).not.toMatch(/22 Dec/);
    expect(out.responseText).not.toMatch(/khatam ho chuki|nahi chal rahi|ended on|not running/i);
    expect(out.responseText).toMatch(/confirm/i);
  });
  it('expired KB date: EN end ask suppressed the same way', async () => {
    const out = await ask('When does the Christmas sale end?', STALE_SALE_KB, SHOP);
    console.log('SALE-STALE-EN =>', out.responseText);
    expect(out.responseText).not.toMatch(/22 Dec/);
    expect(out.responseText).not.toMatch(/ended on|not running/i);
    expect(out.responseText).toMatch(/confirm/i);
    // Suppress wording once, never duplicated by completers.
    expect(out.responseText.match(/can't confirm/gi)).toHaveLength(1);
  });
  it('deals ask with expired KB date: no ended claim', () => {
    const out = dealsReply('any deals?', { vertical: 'ecommerce', ordering: true }, STALE_SALE_KB, 'en');
    console.log('SALE-DEALS-STALE =>', out);
    expect(out).not.toMatch(/22 Dec|ended on|not running/i);
    expect(out).toMatch(/confirm/i);
  });
  it('future listed sale end still quoted (no over-suppress)', async () => {
    const out = await ask('When does the Christmas sale end?', LIVE_SALE_KB, SHOP);
    console.log('SALE-LIVE =>', out.responseText);
    expect(out.responseText).toMatch(/31 Dec/);
  });
  it('sanitizer strips a stale sale-date sentence, keeps the rest', () => {
    const out = sanitizeComposedAnswer(
      'The Christmas Sale ended on 22 Dec 2020, so it is not running now. The Dog Cooling Vest is A$59.95.',
      STALE_SALE_KB,
    );
    console.log('SALE-SANITIZE =>', out);
    expect(out).not.toMatch(/22 Dec/);
    expect(out).toMatch(/59\.95/);
  });
  it('sanitizer keeps a future sale-date sentence', () => {
    const out = sanitizeComposedAnswer(
      'The Christmas Sale ends 31 Dec 2099. The Dog Cooling Vest is A$59.95.',
      LIVE_SALE_KB,
    );
    expect(out).toMatch(/31 Dec/);
    expect(out).toMatch(/59\.95/);
  });
});

const vestRows: CatalogueRow[] = [
  { productId: 'vest', tenantId: 't1', title: 'Dog Cooling Vest', form: 'single', size: 1, priceCents: 5995, currency: 'AUD', status: 'active' },
  { productId: 'vest', tenantId: 't1', title: 'Dog Cooling Vest 2-Pack', form: 'pack2', size: 2, priceCents: 9995, currency: 'AUD', status: 'active' },
];

describe('fixship2042 catalogue shadow gates measure', () => {
  it('quote turn: coverage exact, no clarify, verifier pass both sides', () => {
    const r = shadowCompareQuantityTurn({
      message: '3 vests total?', qty: 3, rows: vestRows, productId: 'vest',
      legacyAnswer: 'The total for 3 vests is A$159.90.',
    });
    expect(r.diff).toBe('match');
    expect(r.answerToSend).toBe('The total for 3 vests is A$159.90.');
    expect(r.gates.coverage.rowsActive).toBe(2);
    expect(r.gates.coverage.exactQtyCovered).toBe(true);
    expect(r.gates.coverage.formsAvailable).toEqual([1, 2]);
    expect(r.gates.clarify.needed).toBe(false);
    expect(r.gates.verifier.catalogue.action).toBe('pass');
    expect(r.gates.verifier.legacy.action).toBe('pass');
    expect(r.logRecord.gates).toBeTruthy();
  });
  it('conflict rows: clarify gate measured, legacy still sends', () => {
    const rows: CatalogueRow[] = [
      ...vestRows,
      { productId: 'vest', tenantId: 't1', title: 'Sale Dog Cooling Vest', form: 'single', size: 1, priceCents: 8495, currency: 'AUD', status: 'conflict' },
    ];
    const r = shadowCompareQuantityTurn({
      message: '3 vests total?', qty: 3, rows, productId: 'vest',
      legacyAnswer: 'The total for 3 vests is A$184.90.',
    });
    expect(r.outcome.kind).toBe('clarify');
    expect(r.gates.clarify.needed).toBe(true);
    expect(r.gates.clarify.reason).toBe('conflict');
    expect(r.gates.coverage.rowsConflict).toBe(1);
    expect(r.answerToSend).toBe('The total for 3 vests is A$184.90.');
  });
  it('no rows: coverage zero, handoff measured', () => {
    const r = shadowCompareQuantityTurn({
      message: '3 vests total?', qty: 3, rows: [], productId: 'vest',
      legacyAnswer: 'I will check with the team.',
    });
    expect(r.outcome.kind).toBe('handoff');
    expect(r.gates.coverage.rowsTotal).toBe(0);
    expect(r.gates.coverage.exactQtyCovered).toBe(false);
    expect(r.gates.coverage.activeRatio).toBe(0);
  });
  it('legacy unbound money: verifier gate flags it, send unchanged', () => {
    const r = shadowCompareQuantityTurn({
      message: '3 vests total?', qty: 3, rows: vestRows, productId: 'vest',
      legacyAnswer: 'The total for 3 vests is A$999.95.',
    });
    expect(r.diff).toBe('legacy-wrong-total');
    expect(r.gates.verifier.legacy.action).not.toBe('pass');
    expect(r.gates.verifier.legacy.unboundCount).toBeGreaterThan(0);
    expect(r.answerToSend).toBe('The total for 3 vests is A$999.95.');
  });
  it('aggregate summary counts outcomes, diffs, verifier, coverage', () => {
    const results = [
      shadowCompareQuantityTurn({ message: 'a', qty: 3, rows: vestRows, productId: 'vest', legacyAnswer: 'The total is A$159.90.' }),
      shadowCompareQuantityTurn({ message: 'b', qty: 3, rows: [], productId: 'vest', legacyAnswer: 'Team will confirm.' }),
      shadowCompareQuantityTurn({
        message: 'c', qty: 3, productId: 'vest', legacyAnswer: 'The total is A$184.90.',
        rows: [...vestRows, { productId: 'vest', tenantId: 't1', title: 'Sale Vest', form: 'single', size: 1, priceCents: 8495, currency: 'AUD', status: 'conflict' }],
      }),
    ];
    const s = summarizeShadowGateMeasurements(results);
    expect(s.total).toBe(3);
    expect(s.outcomes).toEqual({ quote: 1, clarify: 1, handoff: 1 });
    expect(s.clarifyRate).toBeCloseTo(1 / 3);
    // Conflict turn still has exact form coverage (1+2) — the
    // clarify gate, not coverage, blocks it. Hence 2/3.
    expect(s.exactCoverageRate).toBeCloseTo(2 / 3);
    expect(s.verifierCataloguePassRate).toBe(1);
    expect(s.diffs.match).toBe(1);
  });
});
