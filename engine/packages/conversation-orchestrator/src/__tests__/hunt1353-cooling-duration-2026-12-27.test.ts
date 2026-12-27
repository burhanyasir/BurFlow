import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1353 Team BRAIN: cooling-duration duplicate generic-
 * duration honest + RU thanda efficacy-vs-duration.
 * Reproduced on base 7e99576d (typed+chip probes): EN
 * "How long does the cooling vest stay cool?" answered the
 * cooling honest then appended a second generic honest
 * ("How long cooling vest stay takes (the duration) is not
 * listed"); a listed "cool for up to 4 hours" (vest) and
 * "stays cool for up to 6 hours" (mat) both false-honested
 * (kbLine only knew hours-before-cool, whole-KB); RU bare
 * "vest kitni der thanda rakhta hai?" dropped duration into
 * an efficacy segment, and the mat wording quoted the VEST
 * helps line (cross-product); "keep my dog cool" appended a
 * data-retention honest; duration+shipping appended a false
 * "delivery days not listed" beside the quoted estimate.
 * Class: a duration ask crossed with cool/thanda (or warm/
 * garam) is ONE typed facet — binds the NAMED record's own
 * listed cooling-duration line in either word order, else a
 * single cooling-named honest, never a duplicate generic
 * duration honest, never efficacy, never a sibling product's
 * hours, never data retention. Efficacy (no duration words)
 * keeps its own facet.
 */
const KB_NONE = `[DEMO Wag Test Pet Store] DEMO pet store in Sydney, Australia, prices in Australian dollars.

[Dog Cooling Vest] Product: Dog Cooling Vest
Price: A$59.95
Details: Soak in water, wring out and wear. Helps dogs stay cool on warm days. Sizes XS to XL.

[Pet Cooling Mat] Product: Pet Cooling Mat
Price: A$64.95
Details: Gel mat. No refrigeration needed.

[Shipping] Free shipping Australia-wide. Delivery in 7 to 17 days.`;
const KB_MAT = KB_NONE.replace('No refrigeration needed.',
  'Stays cool for up to 6 hours without refrigeration.');
const KB_VEST = KB_NONE.replace('Helps dogs stay cool on warm days.',
  'Keeps your dog cool for up to 4 hours after soaking.');
const KB_WARM = `[DEMO Home Test Store] DEMO home store, prices in pounds sterling.

[Heated Throw Blanket] Product: Heated Throw Blanket
Price: GBP 39.99
Details: Keeps you warm for up to 3 hours per charge. Three heat settings.`;
const PET: any = { companyName: 'DEMO Wag', businessType: 'ecommerce', industry: 'Pet store' };
const HOME: any = { companyName: 'DEMO Home', businessType: 'ecommerce', industry: 'Home store' };
function ask(message: string, kb: string, profile: any = PET) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details/i;
const notListedCount = (s: string) => (s.match(/not listed|listed nahi/gi) || []).length;

describe('hunt1353 cooling duration typed facet', () => {
  it('EN typed unlisted: single cooling honest, no duplicate generic duration', async () => {
    const out = await ask('How long does the cooling vest stay cool?', KB_NONE);
    expect(out.responseText).toMatch(/stay cool|stays cool|cooling duration/i);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN typed listed vest duration quoted (cool before hours)', async () => {
    const out = await ask('How long does the cooling vest stay cool?', KB_VEST);
    expect(out.responseText).toMatch(/4 hours/i);
    expect(out.responseText).not.toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
  });
  it('EN typed mat listed, vest ask never quotes mat hours', async () => {
    const out = await ask('How long does the cooling vest stay cool?', KB_MAT);
    expect(out.responseText).not.toMatch(/6 hours/i);
    expect(notListedCount(out.responseText)).toBe(1);
  });
  it('EN typed mat listed duration quoted for mat ask', async () => {
    const out = await ask('How long does the cooling mat stay cool?', KB_MAT);
    expect(out.responseText).toMatch(/6 hours/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('EN keep-my-dog-cool: no data-retention stray, no duplicate', async () => {
    const out = await ask('How long will the vest keep my dog cool?', KB_NONE);
    expect(out.responseText).not.toMatch(/data is retained|retention/i);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
    expect(notListedCount(out.responseText)).toBe(1);
  });
  it('chip bare stay cool: single honest', async () => {
    const out = await ask('How long does it stay cool?', KB_NONE);
    expect(out.responseText).toMatch(/cool/i);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('chip cooling duration: single honest', async () => {
    const out = await ask('Cooling duration?', KB_NONE);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU bare vest kitni der thanda: duration facet, not efficacy', async () => {
    const out = await ask('vest kitni der thanda rakhta hai?', KB_NONE);
    expect(out.responseText).toMatch(/duration|kitni der|kitni dair/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/efficacy/i);
    expect(notListedCount(out.responseText)).toBe(1);
  });
  it('RU mat kitni der thanda listed: mat hours, never vest helps line', async () => {
    const out = await ask('cooling mat kitni der thanda rakhta hai?', KB_MAT);
    expect(out.responseText).toMatch(/6 hours/i);
    expect(out.responseText).not.toMatch(/helps dogs stay cool/i);
    expect(out.responseText).not.toMatch(/efficacy/i);
  });
  it('RU vest duration + price compound: both halves once', async () => {
    const out = await ask('cooling vest kitni der thanda rakhega aur price kya hai?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/efficacy/i);
  });
  it('EN duration + price compound: no duplicate honest', async () => {
    const out = await ask('How long does the cooling vest stay cool and what is the price?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
    expect(notListedCount(out.responseText)).toBe(1);
  });
  it('EN duration + shipping compound: free shipping, no false delivery honest', async () => {
    const out = await ask('How long does the cooling vest stay cool and is shipping free?', KB_NONE);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/delivery days are not listed/i);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
  });
  it('RU kitne ghante thanda: single duration honest', async () => {
    const out = await ask('vest kitne ghante thanda rakhta hai?', KB_NONE);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/efficacy/i);
  });
  it('EN hours of cooling: single honest', async () => {
    const out = await ask('How many hours of cooling does the vest give?', KB_NONE);
    expect(notListedCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU efficacy waqai thanda rakhega: efficacy, no order push, RU reply', async () => {
    const out = await ask('kya cooling vest waqai thanda rakhega?', KB_NONE);
    expect(out.responseText).toMatch(/thanda|helps dogs stay cool/i);
    expect(out.responseText).not.toMatch(/order link|complete the order/i);
    expect(out.responseText).not.toMatch(/duration/i);
  });
  it('RU efficacy kitna thanda + price: price and efficacy, no duration honest', async () => {
    const out = await ask('cooling vest kitna thanda rakhta hai aur price?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(/helps dogs stay cool|thanda/i);
    expect(out.responseText).not.toMatch(/duration.*listed nahi|listed nahi.*duration/i);
  });
  it('EN efficacy really keep cool still answers listed helps line', async () => {
    const out = await ask('Does the cooling vest really keep dogs cool?', KB_NONE);
    expect(out.responseText).toMatch(/helps dogs stay cool/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('warm blanket listed duration quoted, no duplicate', async () => {
    const out = await ask('How long does the heated throw blanket stay warm?', KB_WARM, HOME);
    expect(out.responseText).toMatch(/3 hours/i);
    expect(out.responseText).not.toMatch(/takes \(the duration\)/i);
    expect(out.responseText).not.toMatch(/data is retained/i);
  });
  it('warranty how long still not cooling (hunt0953 guard)', async () => {
    const kb = `${KB_NONE}\n\n[Warranty] The cooling vest has a 2 year warranty.`;
    const out = await ask('How long does the warranty last?', kb);
    expect(out.responseText).not.toMatch(/stays cool is not listed|cooling duration/i);
  });
  it('delivery how long still delivery facet', async () => {
    const out = await ask('How long does delivery take?', KB_NONE);
    expect(out.responseText).toMatch(/7 to 17|delivery/i);
    expect(out.responseText).not.toMatch(/stays cool/i);
  });
});
