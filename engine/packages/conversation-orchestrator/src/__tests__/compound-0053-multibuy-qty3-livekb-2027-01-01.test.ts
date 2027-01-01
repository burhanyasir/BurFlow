import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 00:53 PKT 2027-01-01 live defect (class):
 * "3 cooling vest aur 2 cat hammock lene hain, total kitna
 * hoga aur buy link bhej dein" bound "3 x edit 2-pack value
 * Dog Cooling Vest A$99.95 + 2 x AEDT WagBreeze Australia
 * Cat Window Hammock A$69.95 — total A$439.75", no buy link.
 * Cheapest correct: vest qty3 = 1x2-pack A$99.95 + 1 single
 * A$59.95 = A$159.90; + 2 hammock A$139.90 = A$299.80.
 * Compound2353 fixed this shape against a CLEAN KB (one
 * variant record per product); the live KB is duplicate /
 * stale / garble-named records: the 2-pack lives in its own
 * garble-titled record, the single in another, the hammock
 * under a timezone+brand prefix. Records for the same
 * product must pool their forms so the cheapest exact cover
 * wins in multi-item asks, garble tokens never ship, and a
 * buy link per item ships when asked.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const HAM_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

// Live-shaped A: split records, garble titles, shared URLs,
// no variant lines at all.
const LIVE_A = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${HAM_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

// Live-shaped B: clean variant record PLUS duplicate garble
// pack record, stale-priced duplicate single, garble +
// clean duplicate hammock records.
const LIVE_B = [
  `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 64.95\nURL: ${VEST_LINK}`,
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${HAM_LINK}`,
  `[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: ${HAM_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const GARBLE = /\bAEDT\b|\bedit\b|2-pack value|WagBreeze Australia Cat/i;

describe.each([
  ['liveA split/garble records', LIVE_A],
  ['liveB variant+duplicate/stale records', LIVE_B],
])('compound0053 multi-buy qty3 pack+single, %s (composer path)', (_name, KB) => {
  it('exact live ask 3+2: 159.90 + 139.90 = 299.80 + both links, no garble', async () => {
    const o = await ask('3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 3+2 =>', o.responseText);
    expect(o.responseText).toMatch(/2-pack \+ single Dog Cooling Vest A\$159\.90|Dog Cooling Vest 2-Pack \+ Dog Cooling Vest single \(A\$159\.90\)/);
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toMatch(/total A\$299.80/i);
    expect(o.responseText).not.toContain('439.75');
    expect(o.responseText).not.toMatch(/3\s*(x|×)\s*(edit\s+)?2-pack/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unseen qty4 vest + 1 hammock: 2x2-pack 199.90 + 69.95 = 269.85 + links', async () => {
    const o = await ask('4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 4+1 =>', o.responseText);
    expect(o.responseText).toContain('A$199.90');
    expect(o.responseText).toMatch(/total A\$269.85/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('unseen qty5 vest + 1 hammock: 259.85 + 69.95 = 329.80 + links', async () => {
    const o = await ask('5 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 5+1 =>', o.responseText);
    expect(o.responseText).toContain('A$259.85');
    expect(o.responseText).toMatch(/total A\$329.80/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('unseen qty3 vest + qty3 hammock: 159.90 + 209.85 = 369.75 + links', async () => {
    const o = await ask('3 cooling vest aur 3 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 3+3 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toMatch(/total A\$369.75/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('unseen swapped order 2 hammock + 3 vest: same 299.80 + links', async () => {
    const o = await ask('2 cat hammock aur 3 cooling vest lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 2ham+3vest =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toMatch(/total A\$299.80/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('unseen English 3+2: 299.80 + links, no garble', async () => {
    const o = await ask('I want 3 cooling vests and 2 cat hammocks, what is the total and send buy links', KB, WAG_P);
    console.log('WAG0053 3+2 EN =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$299.80');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('neighbour qty2 vest + 1 hammock = 169.90 stays exact', async () => {
    const o = await ask('2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 2+1 =>', o.responseText);
    expect(o.responseText).toMatch(/total A\$169.90/i);
    expect(o.responseText).not.toContain('269.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('neighbour qty1 + qty1 = 129.90 stays exact, never pack price', async () => {
    const o = await ask('1 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 1+1 =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toMatch(/total A\$129.90/i);
    expect(o.responseText).not.toContain('99.95');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('neighbour 3 vest alone = 159.90 + vest link stays exact', async () => {
    const o = await ask('3 cooling vest lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 single3 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).not.toContain('179.85');
    expect(o.responseText).not.toContain('299.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unseen 5 vest alone = 259.85 + vest link', async () => {
    const o = await ask('5 cooling vest lene hain, total kitna hoga aur buy link bhej dein', KB, WAG_P);
    console.log('WAG0053 single5 =>', o.responseText);
    expect(o.responseText).toContain('A$259.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
  });
});

describe('compound0053 live replies repaired (verifier path, live-shaped KB)', () => {
  it('exact live reply repaired on both KB shapes', () => {
    for (const KB of [LIVE_A, LIVE_B]) {
      const out = completeCompoundAnswer(
        '3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '3 × edit 2-pack value Dog Cooling Vest A$99.95 + 2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$439.75 bane ga, listed prices ke hisaab se.',
        KB, 'roman-urdu');
      console.log('REPAIR0053 exact =>', out.text);
      expect(out.text).toMatch(/2-pack \+ single Dog Cooling Vest A\$159\.90/);
      expect(out.text).toMatch(/Cat Window Hammock A\$139\.90/);
      expect(out.text).toContain('total A$299.80');
      expect(out.text).not.toMatch(GARBLE);
      expect(out.text).not.toContain('439.75');
      expect(out.text).toContain(VEST_LINK);
      expect(out.text).toContain(HAM_LINK);
    }
  });
  it('unseen verifier shapes: qty4 as 4 packs, qty5 as 5 packs, swapped, EN', () => {
    const cases: Array<[string, string, string, RegExp[]]> = [
      ['4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '4 × edit 2-pack value Dog Cooling Vest A$99.95 + AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$469.75 bane ga, listed prices ke hisaab se.',
        'roman-urdu', [/A\$199\.90/, /total A\$269\.85/]],
      ['5 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '5 × edit 2-pack value Dog Cooling Vest A$99.95 + 2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$639.65 bane ga, listed prices ke hisaab se.',
        'roman-urdu', [/A\$259\.85/, /A\$139\.90/, /total A\$399\.75/]],
      ['2 cat hammock aur 3 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        '2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 + 3 × edit 2-pack value Dog Cooling Vest A$99.95 — total A$439.75 bane ga, listed prices ke hisaab se.',
        'roman-urdu', [/A\$159\.90/, /total A\$299\.80/]],
      ['I want 3 cooling vests and 2 cat hammocks, what is the total and send buy links',
        '3 x edit 2-pack value Dog Cooling Vest A$99.95 + 2 x AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$439.75, at the listed prices.',
        'en', [/A\$159\.90/, /total A\$299\.80/]],
      // Correct total but garble names + wrong multiplier
      // claim beside it, links present: garble never ships.
      ['3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `3 × edit 2-pack value Dog Cooling Vest A$99.95 + 2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$299.80 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        'roman-urdu', [/2-pack \+ single Dog Cooling Vest A\$159\.90/, /total A\$299\.80/]],
    ];
    for (const KB of [LIVE_A, LIVE_B]) {
      for (const [msg, reply, lang, res] of cases) {
        const out = completeCompoundAnswer(msg, reply, KB, lang as any);
        console.log('REPAIR0053 =>', msg, '=>', out.text);
        for (const re of res) expect(out.text).toMatch(re);
        expect(out.text).not.toMatch(GARBLE);
        expect(out.text).toContain(VEST_LINK);
        expect(out.text).toContain(HAM_LINK);
      }
    }
  });
  it('guard: already-correct equation + links untouched on live-shaped KB', () => {
    const body = `2-pack + single Dog Cooling Vest A$159.90 + 2 x Cat Window Hammock A$139.90 — total A$299.80 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`;
    for (const KB of [LIVE_A, LIVE_B]) {
      const out = completeCompoundAnswer(
        '3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        body, KB, 'roman-urdu');
      console.log('GUARD0053 =>', out.text);
      expect(out.text).toContain('total A$299.80');
      expect(out.text).toContain(VEST_LINK);
      expect(out.text).toContain(HAM_LINK);
      expect(out.text).not.toMatch(GARBLE);
    }
  });
});
