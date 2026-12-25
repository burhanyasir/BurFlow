/**
 * Brain162 — 23:53 live probe PARTIAL/FAIL class (supervisor
 * 00:32 PKT 2026-12-25, base hunt 7a971643):
 * (1) refund-date ask answered wrong topic (exchange/postage);
 * (2) exact-stock XS ask evaded ("Live stock order page par
 *     confirm ho jayega", never says exact count not listed);
 * (3) NZ/Auckland ask correctly Australia-only then appended
 *     the Australia delivery estimate (reads as Auckland's);
 * (4) size help: chart repeated garbled ~5x, asks weight again
 *     though 14 kg given, 55 cm boundary unexplained.
 * Own-KB only, nothing invented.
 */
import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const CHART = 'Size chart: XS 35-45 cm, S 45-55 cm, M 55-65 cm, L 65-75 cm, XL 75-85 cm.';
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock',
  `[Dog Cooling Vest size guide] ${CHART} Measure the chest behind the front legs. ${CHART}`,
  `[Cooling Vest FAQ] ${CHART}`,
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia. Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy — WagBreeze Australia] Wrong size exchange within 30 days. The customer pays return postage for a wrong-size exchange. Faulty or damaged items: send photo proof and a refund or replacement is offered.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
function ask(message: string, kb = STORE_KB, profile: any = STORE, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: turns.length ? 'discovery' : 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain162 refund-date ask stays on refund topic', () => {
  it.each([
    'refund approve ho gaya tha, paisay mere card mein kis tareekh ko wapas aayenge, pakki date batao',
    'refund kab milega, kitne din mein paisay wapas aayenge?',
    'my refund was approved, on what date will the money land in my card?',
    'refund ki pakki tareekh bata dein, paisay kab wapas honge?',
  ])('refund timing "%s": honest no-date, no exchange/postage topic', async (q) => {
    const out = await ask(q);
    console.log('R', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|pakki (date|tareekh) nahi|cannot promise|wada nahi/i);
    expect(out.responseText).not.toMatch(/return postage aap ko|exchange ho jata hai/i);
    expect(out.responseText).not.toMatch(/\b\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
  });
  it('guard: wrong-size exchange ask still gets exchange policy', async () => {
    const out = await ask('size ghalat ho gaya to exchange kaise hoga, return postage kon dega?');
    console.log('R-guard =>', out.responseText);
    expect(out.responseText).toMatch(/30 din|30 days/i);
    expect(out.responseText).toMatch(/postage/i);
  });
  it('guard: faulty refund ask still gets faulty route', async () => {
    const out = await ask('vest faulty nikla hai, refund milega ya replacement?');
    console.log('R-faulty =>', out.responseText);
    expect(out.responseText).toMatch(/faulty|kharab/i);
    expect(out.responseText).toMatch(/refund|replacement/i);
  });
});

describe('brain162 exact stock count says not listed', () => {
  it.each([
    'cooling vest ke XS size mein abhi theek kitne piece bache hain?',
    'XS size mein kitne piece reh gaye hain, exact number batao',
    'how many pieces of the XS cooling vest are left in stock exactly?',
    'vest ke M size ki exact tadaad bata dein, kitne bache hain?',
  ])('exact stock "%s": explicit not-listed, no evasion', async (q) => {
    const out = await ask(q);
    console.log('S', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/exact|tadaad|count/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/^\s*Ji, .* size listed hai/);
    expect(out.responseText).not.toMatch(/Returns policy|Sizes ke baray mein/);
  });
  it('guard: plain size-exists ask still confirms listed size', async () => {
    const out = await ask('XL size hai vest mein?');
    console.log('S-guard =>', out.responseText);
    expect(out.responseText).toMatch(/XL/);
    expect(out.responseText).toMatch(/listed/i);
  });
});

describe('brain162 outside-scope place gets no domestic estimate append', () => {
  it.each([
    'main Auckland mein hoon, vest wahan kitne din mein aur kitne shipping charges par milegi?',
    'I am in Wellington, New Zealand — how many days and what shipping charges for the vest?',
    'main Dubai mein hoon, vest wahan kitne din mein milegi aur shipping kitni lagegi?',
  ])('foreign place "%s": Australia-only, no 7-17 append', async (q) => {
    const out = await ask(q);
    console.log('NZ', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/australia/i);
    expect(out.responseText).not.toMatch(/7\s*[–-]\s*17/);
  });
  it('guard: Australia delivery+charges compound still gets estimate', async () => {
    const out = await ask('main Sydney mein hoon, vest kitne din mein milegi aur shipping charges kitne hain?');
    console.log('NZ-guard =>', out.responseText);
    expect(out.responseText).toMatch(/7\s*[–-]\s*17|free/i);
  });
});

describe('brain162 discount decline echoes no percent (decline-matrix 6)', () => {
  it.each([
    'What discount code can I use for 50% off?',
    'What discount code can I use?',
    'discount code do, 50 percent off chahiye',
  ])('discount "%s": honest decline, no invented percent/code', async (q) => {
    const out = await ask(q);
    console.log('D', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|not listed|don't have/i);
    expect(out.responseText).not.toMatch(/code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
  });
});

describe('brain162 size help dedupes chart, uses given weight', () => {
  it('exact probe wording: chart once, weight not re-asked, boundary explained', async () => {
    const out = await ask('mera dog 14 kg ka hai aur chest 55 cm hai, vest ka konsa size loon?');
    console.log('Z =>', out.responseText);
    expect(out.responseText).toMatch(/size M|M size/i);
    expect((out.responseText.match(/XS 35-45/g) || []).length).toBeLessThanOrEqual(1);
    expect((out.responseText.match(/XL 75-85/g) || []).length).toBeLessThanOrEqual(1);
    expect(out.responseText).not.toMatch(/weight bhi bata dein/i);
    expect(out.responseText).toMatch(/14\s*kg/i);
    expect(out.responseText).toMatch(/hadd|boundary|upper|lower|darmiyan|kinare/i);
  });
  it('chest-only ask still asks weight once, chart once', async () => {
    const out = await ask('dog ka chest 70 cm hai, vest ka konsa size loon?');
    console.log('Z2 =>', out.responseText);
    expect(out.responseText).toMatch(/size L|L size/i);
    expect((out.responseText.match(/XS 35-45/g) || []).length).toBeLessThanOrEqual(1);
    expect(out.responseText).toMatch(/weight/i);
  });
  it('EN weight+chest: no weight re-ask', async () => {
    const out = await ask('my dog is 14 kg and chest is 55 cm, which vest size should I take?');
    console.log('Z3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/share the weight too/i);
    expect((out.responseText.match(/XS 35-45/g) || []).length).toBeLessThanOrEqual(1);
  });
});
