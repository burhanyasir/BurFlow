import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { efficacyAskOf } from '../advanced-sales';

/**
 * Hunt1553 Team BRAIN: cooling-vest "how effective / kitna
 * effective hai" proof-honest + efficacy stack (integrate-1453
 * next candidate, confirmed real on base 2f661af5).
 * Reproduced on base (typed+chip probes): EN/RU effective ask
 * quoted the listed helps line as the effectiveness answer,
 * then compound completion appended the SAME helps line again
 * as an efficacy segment (coverage regex knew "helps keep"
 * but not "helps dogs stay cool"); a sibling mat's listed
 * "reduces temperature by 5 degrees" proof bound the VEST ask
 * (whole-KB kbLine); a sunscreen tenant got the hardcoded
 * vest soak/wring instructions invented for it plus a
 * keeps-cool honest; "does it actually work?" / "asar hoga ya
 * nahi?" got an order-link push, "kitna fayda karega?" price
 * only; a listed "proven effective" line was never quoted;
 * effective+duration dropped the efficacy half.
 * Class: an efficacy/proof ask is ONE typed facet — proof
 * asks (effective/efficacy/proof/proven/actually-work/asar/
 * fayda) bind only the NAMED record's own proof line, else a
 * single proof/percentage honest with the own listed helps
 * line quoted once as a claim, never as proof, never a
 * sibling's proof, never invented use instructions. Soft
 * keep-cool asks keep quoting the listed helps line.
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
const KB_SIBLING_PROOF = KB_NONE.replace('No refrigeration needed.',
  'Reduces surface temperature by 5 degrees in tests. No refrigeration needed.');
const KB_PROVEN = KB_NONE.replace('Helps dogs stay cool on warm days.',
  'Independently tested and proven effective for hot days. Helps dogs stay cool on warm days.');
const KB_SKIN = `[DEMO Skin Test Store] DEMO skin store, prices in Australian dollars.

[SPF50 Sunscreen] Product: SPF50 Sunscreen
Price: A$24.95
Details: Apply 20 minutes before sun exposure. Water resistant.

[Shipping] Free shipping Australia-wide. Delivery in 3 to 5 days.`;
const KB_WARM = `[DEMO Home Test Store] DEMO home store, prices in pounds sterling.

[Heated Throw Blanket] Product: Heated Throw Blanket
Price: GBP 39.99
Details: Helps keep you warm on cold nights. Three heat settings.`;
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
const helpsCount = (s: string) => count(s, /helps dogs stay cool/gi);

describe('hunt1553 efficacy/proof typed facet', () => {
  it('EN effective, helps listed no proof: proof honest once, helps once', async () => {
    const out = await ask('How effective is the cooling vest?', KB_NONE);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN effective, sibling mat proof never binds vest ask', async () => {
    const out = await ask('How effective is the cooling vest?', KB_SIBLING_PROOF);
    expect(out.responseText).not.toMatch(/5 degrees/i);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(helpsCount(out.responseText)).toBe(1);
  });
  it('EN mat proof ask quotes mat own proof line, no honest', async () => {
    const out = await ask('Is there any proof the cooling mat works?', KB_SIBLING_PROOF);
    expect(out.responseText).toMatch(/5 degrees/i);
    expect(notListed(out.responseText)).toBe(0);
  });
  it('RU kitna effective: listed nahi once, helps once, RU reply', async () => {
    const out = await ask('cooling vest kitna effective hai?', KB_NONE);
    expect(out.responseText).toMatch(/(effective|proof)[^.]*listed nahi/i);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('RU garmi mein kitna effective, koi proof: proof honest once', async () => {
    const out = await ask('garmi mein vest kitna effective hai, koi proof hai', KB_NONE);
    expect(out.responseText).toMatch(/(effective|proof)[^.]*listed nahi/i);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN effective + shipping compound: both halves, helps once', async () => {
    const out = await ask('How effective is the cooling vest and is shipping free?', KB_NONE);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('RU effective + price compound: price once, helps once', async () => {
    const out = await ask('cooling vest kitna effective hai aur price kya hai?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN effective + duration compound: neither half dropped, helps once', async () => {
    const out = await ask('How effective is the cooling vest and how long does it stay cool?', KB_NONE);
    expect(out.responseText).toMatch(/stay cool|stays cool|cooling duration/i);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(helpsCount(out.responseText)).toBeLessThanOrEqual(1);
  });
  it('EN sunscreen effective: no vest soak invented, single honest', async () => {
    const out = await ask('How effective is the sunscreen?', KB_SKIN, SKIN);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(out.responseText).not.toMatch(/soak|wring|vest|keeps cool/i);
    expect(notListed(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU sunscreen kitni effective: no bhigo/vest invented', async () => {
    const out = await ask('sunscreen kitni effective hai?', KB_SKIN, SKIN);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/bhigo|nichor|vest/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('EN actually work: efficacy answer, no order push', async () => {
    const out = await ask('Does the cooling vest actually work?', KB_NONE);
    expect(out.responseText).toMatch(/helps dogs stay cool|not listed/i);
    expect(out.responseText).not.toMatch(/order link|complete the order/i);
    expect(helpsCount(out.responseText)).toBeLessThanOrEqual(1);
  });
  it('RU asar hoga ya nahi: efficacy answer, no order push', async () => {
    const out = await ask('vest ka asar hoga ya nahi?', KB_NONE);
    expect(out.responseText).toMatch(/helps dogs stay cool|listed nahi/i);
    expect(out.responseText).not.toMatch(/order link|complete the order/i);
  });
  it('RU kitna fayda karega: not price-only', async () => {
    const out = await ask('cooling vest kitna fayda karega?', KB_NONE);
    expect(out.responseText).toMatch(/helps dogs stay cool|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN proven listed on own record quoted, no honest contradiction', async () => {
    const out = await ask('How effective is the cooling vest?', KB_PROVEN);
    expect(out.responseText).toMatch(/proven effective/i);
    expect(notListed(out.responseText)).toBe(0);
    expect(count(out.responseText, /proven effective/gi)).toBe(1);
  });
  it('chip bare how effective is it: single facet, no stack', async () => {
    const out = await ask('How effective is it?', KB_NONE);
    expect(notListed(out.responseText)).toBeLessThanOrEqual(1);
    expect(helpsCount(out.responseText)).toBeLessThanOrEqual(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('warm blanket effective: proof honest + warm helps once, no vest', async () => {
    const out = await ask('How effective is the heated throw blanket?', KB_WARM, HOME);
    expect(out.responseText).toMatch(/(proof|effective)[^.]*not listed/i);
    expect(count(out.responseText, /helps keep you warm/gi)).toBe(1);
    expect(out.responseText).not.toMatch(/soak|vest/i);
  });
  it('soft RU waqai thanda rakhega still helps, no duration (hunt1353 guard)', async () => {
    const out = await ask('kya cooling vest waqai thanda rakhega?', KB_NONE);
    expect(out.responseText).toMatch(/helps dogs stay cool/i);
    expect(helpsCount(out.responseText)).toBe(1);
    expect(out.responseText).not.toMatch(/duration|order link/i);
  });
  it('duration only still duration facet, never efficacy (hunt1353 guard)', async () => {
    const out = await ask('vest kitni der thanda rakhta hai?', KB_NONE);
    expect(out.responseText).toMatch(/duration|kitni der/i);
    expect(out.responseText).not.toMatch(/efficacy|proof/i);
    expect(notListed(out.responseText)).toBe(1);
  });
  it('photo proof faulty guard: refund facet, never efficacy', async () => {
    const kb = `${KB_NONE}\n\n[Returns] Faulty or damaged items get a refund or replacement with photo proof.`;
    const out = await ask('item faulty hai, photo proof bhej dun to refund milega?', kb);
    expect(out.responseText).toMatch(/refund|replacement/i);
    expect(out.responseText).not.toMatch(/efficacy|how effective|kitna effective/i);
  });
  it('duplicate vest records: proof honest, never typo-price clarifier', async () => {
    const kb = `${KB_NONE}\n\n[Dog Cooling Vest — Wet Wring Wear] Product: Dog Cooling Vest — Wet Wring Wear\nPrice: A$59.95\nDetails: Soak the vest in water, wring it out and put it on your dog.`;
    const out = await ask('garmi mein vest kitna effective hai, koi proof hai', kb);
    expect(out.responseText).toMatch(/(effective|proof)[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/konsa wala|products listed hain/i);
  });
  it('guards: widget access / proof-of-purchase are not efficacy', () => {
    expect(efficacyAskOf('screen reader ke liye widget kaam karega?')).toBeNull();
    expect(efficacyAskOf('proof of purchase milega kya?')).toBeNull();
    expect(efficacyAskOf('photo proof bhej dun to refund milega?')).toBeNull();
    expect(efficacyAskOf('vest kitni der thanda rakhta hai?')).toBeNull();
  });
  it('EN does it work + price compound: both halves', async () => {
    const out = await ask('Does the cooling vest actually work and what is the price?', KB_NONE);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(/helps dogs stay cool|not listed/i);
    expect(helpsCount(out.responseText)).toBeLessThanOrEqual(1);
  });
});
