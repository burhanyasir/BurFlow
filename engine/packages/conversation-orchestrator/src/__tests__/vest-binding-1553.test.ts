import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live defect 2026-12-25 15:35 PKT (PR #226): compound
// "vest price and shipping charge?" bound the harness record
// "Dog Cooling Vest Harness — A$79.95 (was A$109.95)" while
// plain "bhai vest ki price kya hai?" correctly bound the base
// vest A$59.95. The pack-form half was fixed in 8830201c; this
// is the residual: a qualified sibling record (extra title
// qualifier the visitor never named — harness) ranked before
// the base record and the compound named-price half took the
// first candidate. Rule: the record whose title the visitor
// actually named binds — most named title words, then fewest
// unnamed qualifiers; a qualifier binds only when named.

const SHIP = '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days.';
const HARNESS_FIRST = [
  '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness',
  'Price: AUD 79.95',
  'Variant: Yellow / Single | Price: AUD 79.95 | Compare-at price: AUD 109.95 | Availability: In stock',
  'Variant: Yellow / 2-Pack | Price: AUD 159.90 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  SHIP,
].join('\n');
const PROSE_HARNESS_FIRST = [
  '[Vest guide] The Dog Cooling Vest Harness is A$79.95 (was A$109.95). The Dog Cooling Vest is A$59.95.',
  SHIP,
].join('\n');
const SHOES_QUALIFIED_FIRST = [
  '[Trail Shoe Waterproof] Product: Trail Shoe Waterproof',
  'Price: USD 120.00',
  '[Trail Shoe] Product: Trail Shoe',
  'Price: USD 80.00',
  '[Shipping Policy] Shipping is free on all orders — there is no shipping charge at checkout.',
].join('\n');
const SHIP_ANSWER = 'Free shipping is listed in Australia — no shipping charge at checkout.';

function provider(ranked: string, dump: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, ranked?: string) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(ranked ?? kb, kb),
    businessProfile: {
      companyName: 'WagBreeze', businessType: 'E-commerce',
      domain: 'wagbreeze-au.myshopify.com',
    },
  } as any);
  return out.responseText as string;
}
function compoundText(q: string, kb: string, lang: any = 'en') {
  const c = compoundTwoQuestionCompletion(q, kb, lang, SHIP_ANSWER);
  return `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
}

describe('vest binding 1553: compound completion typed record', () => {
  it('exact ask, harness record first: base vest A$59.95 binds, never harness', () => {
    const text = compoundText('vest price and shipping charge?', HARNESS_FIRST);
    expect(text).toContain('59.95');
    expect(text).not.toContain('79.95');
    expect(text).not.toMatch(/Harness/);
  });

  it('prose harness sentence first: base vest sentence binds', () => {
    const text = compoundText('vest price and shipping charge?', PROSE_HARNESS_FIRST);
    expect(text).toContain('59.95');
    expect(text).not.toContain('79.95');
  });

  it('unseen phrasings bind the base vest', () => {
    for (const q of [
      'cooling vest price and delivery charge?',
      'what is the vest price and postage?',
      'vest ki price aur shipping charge?',
    ]) {
      const text = compoundText(q, HARNESS_FIRST,
        /ki price/.test(q) ? 'roman-urdu' : 'en');
      expect(text, q).toContain('59.95');
      expect(text, q).not.toContain('79.95');
    }
  });

  it('harness named: harness record binds A$79.95', () => {
    for (const q of [
      'harness vest price and shipping charge?',
      'cooling vest harness price and shipping charge?',
    ]) {
      const text = compoundText(q, HARNESS_FIRST);
      expect(text, q).toContain('79.95');
      expect(text, q).not.toContain('59.95');
    }
  });

  it('2-pack named: pack form of the base vest binds A$99.95', () => {
    const text = compoundText('2-pack vest price and shipping charge?', HARNESS_FIRST);
    expect(text).toContain('99.95');
    expect(text).not.toContain('79.95');
    expect(text).not.toContain('159.90');
  });

  it('generic tenant (shoes): base record binds, qualifier only when named', () => {
    const base = compoundText('shoe price and shipping charge?', SHOES_QUALIFIED_FIRST);
    expect(base).toContain('80.00');
    expect(base).not.toContain('120.00');
    const named = compoundText('waterproof shoe price and shipping charge?', SHOES_QUALIFIED_FIRST);
    expect(named).toContain('120.00');
  });

  it('qualified-only catalogue: harness price still quoted, labelled', () => {
    const kb = [
      '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness',
      'Price: AUD 79.95',
      SHIP,
    ].join('\n');
    const text = compoundText('vest price and shipping charge?', kb);
    expect(text).toContain('79.95');
    expect(text).toMatch(/Harness/);
  });
});

describe('vest binding 1553: brain compound asks', () => {
  it('exact "vest price and shipping charge?" harness-first: A$59.95 + free shipping', async () => {
    const a = await ask('vest price and shipping charge?', HARNESS_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('79.95');
    expect(a).toMatch(/free shipping|shipping is free/i);
  });

  it('harness named compound: A$79.95 + shipping', async () => {
    const a = await ask('harness vest price and shipping charge?', HARNESS_FIRST);
    expect(a).toContain('79.95');
    expect(a).toMatch(/shipping/i);
  });

  it('2-pack compound: A$99.95 + shipping, never harness pack', async () => {
    const a = await ask('2-pack vest price and shipping charge?', HARNESS_FIRST);
    expect(a).toContain('99.95');
    expect(a).not.toContain('159.90');
    expect(a).toMatch(/shipping/i);
  });

  it('Roman Urdu harness ask: "cooling vest harness kitne ka hai"', async () => {
    const a = await ask('cooling vest harness kitne ka hai', HARNESS_FIRST);
    expect(a).toContain('79.95');
    expect(a).not.toContain('59.95');
  });

  it('neighbours: plain price and plain shipping unchanged', async () => {
    const p = await ask('bhai vest ki price kya hai?', HARNESS_FIRST);
    // Base vest price present; harness price only ever inside an
    // explicit which-one disambiguation, never bound as the vest.
    expect(p).toContain('59.95');
    expect(p).toContain('Wet, Wring');
    if (p.includes('79.95')) expect(p).toMatch(/konsa|which/i);
    const s = await ask('shipping charge?', HARNESS_FIRST);
    expect(s).toMatch(/free shipping|shipping is free/i);
    expect(s).not.toContain('79.95');
  });
});
