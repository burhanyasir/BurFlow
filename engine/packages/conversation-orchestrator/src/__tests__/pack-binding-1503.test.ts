import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';
import { KB } from './phase2-verify20-variant.test';

// Live defect 2026-12-25 15:03 PKT (Burhan "Ship"): compound
// "vest price and shipping charge?" bound the 2-Pack record
// A$99.95 instead of the single vest A$59.95. Reproduced when
// the pack record ranks/appears BEFORE the base record (separate
// pack product record, or ranked pool pack-first): the compound
// completion's named-price half took the first money unit/block
// naming the product — bundle/combo were excluded, pack form
// was not, and visitor pack intent was never consulted.
// Rule: a pack record binds only when the visitor asked for a
// pack/bundle/quantity; otherwise the base/single record binds.

const SHIP = '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days.';
const PACK_FIRST = [
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack',
  'Price: AUD 99.95',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  SHIP,
].join('\n');
const PROSE_PACK_FIRST = [
  '[Vest guide] The Dog Cooling Vest 2-Pack is A$99.95. The Dog Cooling Vest is A$59.95.',
  SHIP,
].join('\n');
const SHOES_PACK_FIRST = [
  '[Trail Shoe 2-Pack] Product: Trail Shoe 2-Pack',
  'Price: USD 140.00',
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

describe('pack binding 1503: compound completion typed record', () => {
  it('exact ask, pack record first: single A$59.95 binds, never pack', () => {
    const c = compoundTwoQuestionCompletion(
      'vest price and shipping charge?', PACK_FIRST, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('59.95');
    expect(text).not.toContain('99.95');
  });

  it('unseen phrasings bind the single record', () => {
    for (const q of [
      'cooling vest price and delivery charge?',
      'what is the vest price and postage?',
      'vest ki price aur shipping charge?',
    ]) {
      const c = compoundTwoQuestionCompletion(q, PACK_FIRST,
        /ki price/.test(q) ? 'roman-urdu' : 'en', SHIP_ANSWER);
      const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
      expect(text, q).toContain('59.95');
      expect(text, q).not.toContain('99.95');
    }
  });

  it('prose pack sentence first: single sentence binds', () => {
    const c = compoundTwoQuestionCompletion(
      'vest price and shipping charge?', PROSE_PACK_FIRST, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('59.95');
    expect(text).not.toContain('99.95');
  });

  it('generic tenant (shoes): base record binds, not its 2-pack', () => {
    const c = compoundTwoQuestionCompletion(
      'shoe price and shipping charge?', SHOES_PACK_FIRST, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('80.00');
    expect(text).not.toContain('140.00');
  });

  it('pack asked: pack record binds A$99.95', () => {
    const c = compoundTwoQuestionCompletion(
      'vest 2-pack price and shipping charge?', PACK_FIRST, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('99.95');
  });

  it('bundle asked: bundle record still binds', () => {
    const kb = [
      '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle',
      'Price: AUD 74.90',
      '[Dog Cooling Vest] Product: Dog Cooling Vest',
      'Price: AUD 59.95',
      SHIP,
    ].join('\n');
    const c = compoundTwoQuestionCompletion(
      'vest bundle price and shipping charge?', kb, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('74.90');
  });

  it('pack-only catalogue: pack price still quoted, labelled pack', () => {
    const kb = [
      '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack',
      'Price: AUD 24.95',
      SHIP,
    ].join('\n');
    const c = compoundTwoQuestionCompletion(
      'bandana price and shipping charge?', kb, 'en', SHIP_ANSWER);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    expect(text).toContain('24.95');
    expect(text).toMatch(/2-Pack/);
  });
});

describe('pack binding 1503: brain compound asks', () => {
  it('exact "vest price and shipping charge?" pack-first: A$59.95 + free shipping', async () => {
    const a = await ask('vest price and shipping charge?', PACK_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('99.95');
    expect(a).toMatch(/free shipping|shipping is free/i);
  });

  it('ranked pool pack-first, dump live KB: A$59.95, never A$99.95', async () => {
    const a = await ask('vest price and shipping charge?', KB, PACK_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('99.95');
  });

  it('unseen brain phrasing pack-first: cost + delivery binds single', async () => {
    const a = await ask('cooling vest cost and delivery charge?', PACK_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('99.95');
  });

  it('Roman Urdu compound pack-first: A$59.95', async () => {
    const a = await ask('vest ki price aur shipping charge?', PACK_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('99.95');
  });

  it('reversed compound pack-first: shipping charge and vest price', async () => {
    const a = await ask('shipping charge and vest price?', PACK_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('99.95');
    expect(a).toMatch(/free shipping|shipping is free/i);
  });

  it('pack asked compound: A$99.95 total + shipping', async () => {
    const a = await ask('vest 2-pack price and shipping charge?', PACK_FIRST);
    expect(a).toContain('99.95');
    expect(a).toMatch(/shipping/i);
  });

  it('quantity arithmetic neighbour: two vests compound totals A$99.95', async () => {
    const a = await ask('two vests price and shipping charge?', KB);
    expect(a).toContain('99.95');
    expect(a).toMatch(/shipping/i);
  });

  it('neighbours: plain price and plain shipping unchanged', async () => {
    const p = await ask('vest price?', PACK_FIRST);
    expect(p).toContain('59.95');
    expect(p).not.toContain('99.95');
    const s = await ask('shipping charge?', PACK_FIRST);
    expect(s).toMatch(/free shipping|shipping is free/i);
    expect(s).not.toContain('99.95');
  });
});
