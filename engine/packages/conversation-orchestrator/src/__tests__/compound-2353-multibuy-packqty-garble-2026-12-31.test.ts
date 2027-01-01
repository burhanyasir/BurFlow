import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 23:53 PKT 2026-12-31 live defect (class):
 * "2 cooling vest aur 1 cat hammock lene hain, total kitna
 * hoga aur buy link bhej dein" bound "2 x edit 2-pack
 * value Dog Cooling Vest A$99.95 + AEDT WagBreeze
 * Australia Cat Window Hammock A$69.95 — total A$269.85",
 * no buy link. Qty exactly equal to pack size binds ONE
 * pack (2 vest = one 2-pack A$99.95, never 2 x pack price,
 * never 2 singles A$119.90); qty 3 = pack+single, qty 4 =
 * 2 packs, reversed mention order and mixed qty both >=2
 * bind each item once at its cheapest exact cover, every
 * price bound to its named product/form, garble tokens
 * (edit/AEDT/stray title fragments) never ship in an
 * equation, a buy link per item when asked. Neighbours
 * 1+2 = A$199.85 (compound2253) and 3 vest stay exact.
 */
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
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
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const HAM_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

describe('compound2353 multi-buy pack-qty binding (composer path)', () => {
  it('wag exact 2+1: one 2-pack 99.95 + 69.95 = 169.90 + both links, no garble', async () => {
    const o = await ask('2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 2+1 =>', o.responseText);
    expect(o.responseText).toMatch(/2-?pack[^.]{0,24}A\$99\.95|A\$99\.95[^.]{0,24}2-?pack/i);
    expect(o.responseText).toContain('A$169.90');
    expect(o.responseText).not.toContain('A$269.85');
    expect(o.responseText).not.toContain('A$119.90');
    expect(o.responseText).not.toMatch(/2\s*(x|×)\s*(edit\s+)?2-pack/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('reversed 1 hammock + 2 vest: same 169.90 + links', async () => {
    const o = await ask('1 cat hammock aur 2 cooling vest lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 1+2rev =>', o.responseText);
    expect(o.responseText).toContain('A$169.90');
    expect(o.responseText).not.toContain('A$269.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('qty 3 vest + 1 hammock: pack+single 159.90 + 69.95 = 229.85 + links', async () => {
    const o = await ask('3 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 3+1 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$229.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('qty 4 vest + 1 hammock: 2 packs 199.90 + 69.95 = 269.85 + links', async () => {
    const o = await ask('4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 4+1 =>', o.responseText);
    expect(o.responseText).toContain('A$199.90');
    expect(o.responseText).toContain('A$269.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('mixed both >=2: 2 vest + 3 hammock = 99.95 + 209.85 = 309.80 + links', async () => {
    const o = await ask('2 cooling vest aur 3 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 2+3 =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toContain('A$309.80');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('mixed both >=2: 3 vest + 2 hammock = 159.90 + 139.90 = 299.80 + links', async () => {
    const o = await ask('3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 3+2 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$299.80');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it('single-item qty=2: one 2-pack 99.95 total + vest link, never 119.90/199.90', async () => {
    const o = await ask('2 cooling vest lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 single2 =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).not.toContain('A$119.90');
    expect(o.responseText).not.toContain('A$199.90');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(/bhej dein yahan listed nahi|combined total main nahi bana sakta/i);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('single-item qty=3: pack+single 159.90 total + vest link', async () => {
    const o = await ask('3 cooling vest lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 single3 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).not.toContain('A$179.85');
    expect(o.responseText).toContain(VEST_LINK);
  });
  it('single-item qty=2 EN: one 2-pack 99.95 + link, no ask-grammar garble', async () => {
    const o = await ask('I want 2 cooling vests, what is the total and send the buy link', WAG, WAG_P);
    console.log('WAG2353 single2 EN =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).not.toContain('A$119.90');
    expect(o.responseText).not.toMatch(/send is not listed|combined total for both/i);
    expect(o.responseText).toContain(VEST_LINK);
  });
  it('neighbour 1 vest + 2 hammock = 199.85 stays exact', async () => {
    const o = await ask('1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG2353 1+2 =>', o.responseText);
    expect(o.responseText).toContain('A$199.85');
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
  it.each([
    'I want 2 cooling vests and 1 cat hammock, what is the total and send buy links',
    'do cooling vest aur ek cat hammock lene hain, total batao aur buy link bhej do',
    '2 cooling vest chahiye aur 1 cat hammock bhi, dono ka total aur order link dein',
  ])('unseen neighbour qty=pack-size clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('WAG2353 NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('169.90');
    expect(o.responseText).not.toContain('269.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
  });
});

describe('compound2353 live replies repaired (verifier path)', () => {
  it('live replies: pack-qty binding, garble strip, links, equation-only', () => {
    const cases: Array<[string, string, RegExp[], RegExp[]]> = [
      // Exact live 23:53 reply.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '2 × edit 2-pack value Dog Cooling Vest A$99.95 + AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$269.85 bane ga, listed prices ke hisaab se.',
        [/2-pack Dog Cooling Vest A\$99\.95/, /Cat Window Hammock A\$69\.95/, /total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [GARBLE, /269\.85/, /2\s*(x|×)/]],
      // Correct total but lowercase garble + wrong multiplier
      // claim beside it, links present: garble never ships.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `2 × edit 2-pack value Dog Cooling Vest A$99.95 + AEDT Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [GARBLE, /2\s*(x|×)/]],
      // Lowercase garble only, correct total, links present.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `edit 2-pack value Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$169\.90/],
        [GARBLE]],
      // Wrong multiplier claim only, correct total + links.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `2 × Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$169\.90/],
        [/2\s*(x|×)\s*Dog/i]],
      // Pack form unnamed: qty-2 price bound to bare title.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$169\.90/],
        [GARBLE]],
      // Prices swapped between named products, total right.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `Dog Cooling Vest A$69.95 + Cat Window Hammock A$99.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`,
        [/2-pack Dog Cooling Vest A\$99\.95/, /Cat Window Hammock A\$69\.95/, /total A\$169\.90/],
        [/Dog Cooling Vest A\$69\.95/, /Cat Window Hammock A\$99\.95/]],
      // Equation-only body, reversed mention order.
      ['1 cat hammock aur 2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        'Cat Window Hammock A$69.95 + 2 × 2-pack Dog Cooling Vest A$99.95 = A$269.85.',
        [/total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [/269\.85/, /2\s*(x|×)\s*2-pack/i]],
      // Qty 3 bound as 3 x 2-pack.
      ['3 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '3 × 2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$369.80 bane ga, listed prices ke hisaab se.',
        [/2-pack \+ single Dog Cooling Vest A\$159\.90/, /total A\$229\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [/369\.80/, /3\s*(x|×)\s*2-pack/i]],
      // Qty 4 bound as 4 singles, no links.
      ['4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '4 × Dog Cooling Vest A$59.95 + Cat Window Hammock A$69.95 — total A$309.75 bane ga, listed prices ke hisaab se.',
        [/A\$199\.90/, /total A\$269\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [/309\.75/]],
      // Mixed both >=2, pack qty multiplied, equation-only.
      ['2 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '2 × 2-pack Dog Cooling Vest A$99.95 + 2 × Cat Window Hammock A$69.95 = A$339.80.',
        [/A\$139\.90/, /total A\$239\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [/339\.80/, /2\s*(x|×)\s*2-pack/i]],
      // Single-item qty=2 bound as 2 x 2-pack, garble, no link.
      ['2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        '2 × edit 2-pack value Dog Cooling Vest A$99.95 — total A$199.90 bane ga, listed prices ke hisaab se.',
        [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$99\.95/, /dog-cooling-vest/],
        [GARBLE, /199\.90/, /2\s*(x|×)/]],
      // Single-item qty=2 bound as 2 singles.
      ['2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        '2 × Dog Cooling Vest A$59.95 — total A$119.90 bane ga, listed prices ke hisaab se.',
        [/A\$99\.95/, /dog-cooling-vest/],
        [/119\.90/]],
      // Single-item qty=3 bound as 3 x 2-pack, equation-only.
      ['3 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        '3 × 2-pack Dog Cooling Vest A$99.95 = A$299.85.',
        [/2-pack \+ single Dog Cooling Vest A\$159\.90/, /dog-cooling-vest/],
        [/299\.85/, /3\s*(x|×)\s*2-pack/i]],
      // Only one of the two buy links shipped.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        `2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}.`,
        [/total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [GARBLE]],
      // Ask-grammar read as a second item beside a correct
      // single-item pack price (composer shape, RU + EN).
      ['2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
        `Dog Cooling Vest 2-Pack ki listed price A$99.95 hai. Lekin bhej dein yahan listed nahi hai, is liye dono ka combined total main nahi bana sakta — bhej dein ki price listed honay par hi total banega. Order yahan se kar sakte hain: Dog Cooling Vest — ${VEST_LINK}.`,
        [/A\$99\.95/, /dog-cooling-vest/],
        [/bhej dein yahan listed nahi/i, /combined total main nahi/i]],
      ['I want 2 cooling vests and 1 cat hammock, what is the total and send buy links',
        `2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90, at the listed prices. But send is not listed here, so I cannot give a combined total for both — that needs a listed send price. You can order here: ${VEST_LINK}; ${HAM_LINK}.`,
        [/A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [/send is not listed/i, /combined total for both/i]],
      // Neighbour 1+2 live shape still repaired to 199.85.
      ['1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        'Edit 2-pack value Dog Cooling Vest A$99.95 + 2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$239.85 bane ga, listed prices ke hisaab se.',
        [/Dog Cooling Vest A\$59\.95/, /total A\$199\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [GARBLE, /239\.85/, /99\.95/]],
    ];
    for (const [msg, reply, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, WAG, /^I want/.test(msg) ? 'en' : 'roman-urdu');
      console.log('REPAIR2353 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
    }
  });
  it('guard: already-correct equation + links untouched', () => {
    const body = `2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`;
    const out = completeCompoundAnswer(
      '2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
      body, WAG, 'roman-urdu');
    console.log('GUARD2353 =>', out.text);
    expect(out.text).toContain('total A$169.90');
    expect(out.text).toContain(VEST_LINK);
    expect(out.text).toContain(HAM_LINK);
    expect(out.text).not.toMatch(GARBLE);
  });
  it('guard: qty-4 legit 2 x 2-pack form stays', () => {
    const body = `2 x 2-pack Dog Cooling Vest A$199.90 + Cat Window Hammock A$69.95 — total A$269.85 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}; ${HAM_LINK}.`;
    const out = completeCompoundAnswer(
      '4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
      body, WAG, 'roman-urdu');
    console.log('GUARD2353 Q4 =>', out.text);
    expect(out.text).toContain('total A$269.85');
    expect(out.text).toMatch(/2 x 2-pack/);
  });
});
