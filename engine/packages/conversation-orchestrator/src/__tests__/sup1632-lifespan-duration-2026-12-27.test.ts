import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { lifespanAskOf, coolingDurationAskOf } from '../advanced-sales';

/**
 * Sup1632 Team BRAIN: "kitni der chalega" lifespan-vs-duration
 * duplicate generic honest (hunt1553 remaining candidate,
 * probed real on base 25174006). Reproduced shapes: a lifespan
 * ask got the durability honest PLUS an appended generic
 * duration / cooling-duration honest (two not-listed for one
 * facet), and EN "how long will the vest last" read as
 * cooling-duration even beside a listed 2-year lifespan line;
 * brain79 lifespan+cooling-duration mechanism half dropped.
 * Class: lifespan ("how long will X last", "kitni der/kitne
 * saal chalega", "lifespan") is ONE typed facet bound to the
 * NAMED record's own listed lifespan/durability line, else a
 * single lifespan honest — never a cooling-duration answer,
 * never a sibling's lifespan, never stacked. A genuine
 * compound (lifespan + cooling duration / price / shipping)
 * keeps both halves. Cooling-duration-only, warranty-last
 * and delivery-time asks keep their own facets.
 * Generic core for every business, not WagBreeze-only.
 */
const KB_NONE = `[DEMO Wag Test Pet Store] DEMO pet store in Sydney, Australia, prices in Australian dollars.

[Dog Cooling Vest] Product: Dog Cooling Vest
Price: A$59.95
Details: Soak in water, wring out and wear. Helps dogs stay cool on warm days. Sizes XS to XL.

[Pet Cooling Mat] Product: Pet Cooling Mat
Price: A$64.95
Details: Gel mat. No refrigeration needed.

[Shipping] Free shipping Australia-wide. Delivery in 7 to 17 days.`;
const KB_LIFE = KB_NONE.replace('Sizes XS to XL.',
  'Sizes XS to XL. Lasts up to 2 years of regular use.');
const KB_SIBLING_LIFE = KB_NONE.replace('No refrigeration needed.',
  'Lasts up to 5 years of regular use. No refrigeration needed.');
const KB_SKIN = `[DEMO Skin Test Store] DEMO skin store, prices in Australian dollars.

[SPF50 Sunscreen] Product: SPF50 Sunscreen
Price: A$24.95
Details: Apply 20 minutes before sun exposure. Water resistant.

[Shipping] Free shipping Australia-wide. Delivery in 3 to 5 days.`;
const KB_WARM = `[DEMO Home Test Store] DEMO home store, prices in pounds sterling.

[Heated Throw Blanket] Product: Heated Throw Blanket
Price: GBP 39.99
Details: Helps keep you warm on cold nights. Three heat settings. Lasts up to 3 years of regular use.`;
const PET: any = { companyName: 'DEMO Wag', businessType: 'ecommerce', industry: 'Pet store' };
const SKIN: any = { companyName: 'DEMO Skin', businessType: 'ecommerce', industry: 'Skin care store' };
const HOME: any = { companyName: 'DEMO Home', businessType: 'ecommerce', industry: 'Home store' };
function ask(message: string, kb: string, profile: any = PET) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details/i;
const count = (s: string, re: RegExp) => (s.match(re) || []).length;
const notListed = (s: string) => count(s, /not listed|listed nahi/gi);

describe('sup1632 lifespan typed facet', () => {
  it('EN how long will vest last, unlisted: single lifespan honest, no cooling duration', async () => {
    const out = await ask('How long will the cooling vest last?', KB_NONE);
    expect(out.responseText).toMatch(/last|durab/i);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/stays cool|stay cool|cooling duration/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN how long will vest last, listed 2 years quoted, no honest, no cooling', async () => {
    const out = await ask('How long will the cooling vest last?', KB_LIFE);
    expect(out.responseText).toMatch(/2 years/i);
    expect(notListed(out.responseText)).toBe(0);
    expect(out.responseText).not.toMatch(/stays cool|cooling duration/i);
    expect(count(out.responseText, /2 years/gi)).toBe(1);
  });
  it('RU kitni der chalega, unlisted: ek listed nahi, duplicate generic nahi', async () => {
    const out = await ask('cooling vest kitni der chalega?', KB_NONE);
    expect(out.responseText).toMatch(/chalega|mazboot/i);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/thanda rakhta|cooling duration/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU kitni der chalega, listed 2 years quoted once', async () => {
    const out = await ask('cooling vest kitni der chalega?', KB_LIFE);
    expect(out.responseText).toMatch(/2 years/i);
    expect(notListed(out.responseText)).toBe(0);
    expect(count(out.responseText, /2 years/gi)).toBe(1);
  });
  it('RU kitne saal chalega, unlisted: single honest', async () => {
    const out = await ask('vest kitne saal chalega?', KB_NONE);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('sibling mat lifespan never binds vest ask', async () => {
    const out = await ask('How long will the cooling vest last?', KB_SIBLING_LIFE);
    expect(out.responseText).not.toMatch(/5 years/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN mat lifespan ask quotes mat own line', async () => {
    const out = await ask('How long will the cooling mat last?', KB_SIBLING_LIFE);
    expect(out.responseText).toMatch(/5 years/i);
    expect(notListed(out.responseText)).toBe(0);
  });
  it('chip bare how long will it last: single facet, no stack', async () => {
    const out = await ask('How long will it last?', KB_NONE);
    expect(notListed(out.responseText)).toBeLessThanOrEqual(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU lifespan + cooling duration compound: both halves, mechanism listed', async () => {
    const kb = KB_NONE.replace('Helps dogs stay cool on warm days.',
      'As the water evaporates, the fabric feels cool. Helps dogs stay cool on warm days.');
    const out = await ask('vest kitne saal chalega, kitni dair tak cooling rehti hai ek dafa geela karne par?', kb);
    expect(out.responseText).toMatch(/cooling|thand/i);
    expect(out.responseText).toMatch(/evaporat|geela|wet/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/\b\d+\s*(ghante|hours|saal tak chalega)/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN lifespan + stay-cool compound, lifespan listed: both halves', async () => {
    const out = await ask('How long will the cooling vest last and how long does it stay cool?', KB_LIFE);
    expect(out.responseText).toMatch(/2 years/i);
    expect(out.responseText).toMatch(/stay cool|stays cool|cooling duration/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN lifespan + price compound: both halves, single honest', async () => {
    const out = await ask('How long will the cooling vest last and what is the price?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('RU lifespan + shipping compound: both halves', async () => {
    const out = await ask('cooling vest kitni der chalega aur shipping free hai?', KB_NONE);
    expect(out.responseText).toMatch(/free/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN sunscreen how long will it last: generic, no vest/cooling invented', async () => {
    const out = await ask('How long will the sunscreen last?', KB_SKIN, SKIN);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/vest|soak|stays cool/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU blanket kitni der chalegi, listed 3 years quoted (generic)', async () => {
    const out = await ask('heated throw blanket kitni der chalegi?', KB_WARM, HOME);
    expect(out.responseText).toMatch(/3 years/i);
    expect(notListed(out.responseText)).toBe(0);
    expect(out.responseText).not.toMatch(/vest/i);
  });
  it('guard: cooling duration only stays duration facet', async () => {
    const out = await ask('vest kitni der thanda rakhta hai?', KB_NONE);
    expect(out.responseText).toMatch(/duration|kitni der/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('guard: EN stay cool only stays cooling duration', async () => {
    const out = await ask('How long does the cooling vest stay cool?', KB_LIFE);
    expect(out.responseText).toMatch(/stay cool|stays cool|cooling duration/i);
    expect(out.responseText).not.toMatch(/2 years/i);
  });
  it('guard: warranty how long last stays warranty facet', async () => {
    const out = await ask('How long does the warranty last on the cooling vest?', KB_LIFE);
    expect(out.responseText).toMatch(/warranty/i);
    expect(out.responseText).not.toMatch(/2 years/i);
  });
  it('guards: warranty/battery/cooling-subject/widget/session are not lifespan', () => {
    expect(lifespanAskOf('how long does the warranty last?')).toBe(false);
    expect(lifespanAskOf('battery kitni der chalegi?')).toBe(false);
    expect(lifespanAskOf('how long will the cooling last?')).toBe(false);
    expect(lifespanAskOf('widget kitni der chalega?')).toBe(false);
    expect(lifespanAskOf('how long does the session last?')).toBe(false);
    expect(lifespanAskOf('vest ke saath chalega kya?')).toBe(false);
    expect(coolingDurationAskOf('how long will the cooling vest last?')).toBe(false);
    expect(coolingDurationAskOf('how long does it stay cool?')).toBe(true);
    expect(coolingDurationAskOf('vest kitni der thanda rakhta hai?')).toBe(true);
  });
  it('guard: delivery how long stays shipping facet', async () => {
    const out = await ask('How long will delivery take for the cooling vest?', KB_NONE);
    expect(out.responseText).toMatch(/7 to 17|delivery/i);
    expect(out.responseText).not.toMatch(/durability|mazboot/i);
  });
});
