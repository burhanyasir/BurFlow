import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Brain192 — live probe 17:53 PKT 2026-12-25 (PR #228 6e901b7):
// "vest ki qeemat batao, aur agar size ghalat ho gaya to exchange
// ho jayega?" answered the bound vest A$59.95 correctly, then the
// compound facet completer appended a raw scraped card-unit dump
// "Price ke baray mein listed ye hai: A$109.95 A$79.95 Sale Summer
// cooling Dog Cooling Vest Harness ..." — two contradictory prices
// for a qualified sibling the visitor never named. Class: a
// scraped card unit (amounts before the title, "Sale" marker, no
// Price: label) is not a typed price record; it must never be
// quoted verbatim as the named-price facet, and its compare-at /
// sibling amounts must never mark the facet uncovered beside an
// already-bound correct price. Core generic, every tenant.

const WAG_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest Harness — Reflective Quick-Release] A$109.95 A$79.95 Sale Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release Reflective trim and quick-release buckles.',
  '[Refund policy — WagBreeze Australia] Refund policy Wrong-size exchange If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');

const SHOE_KB = [
  '[Trail Shoe] Product: Trail Shoe\nPrice: USD 80.00\nVariant: UK 9 | Price: USD 80.00 | Availability: In stock',
  '[Trail Shoe Pro Waterproof] USD 120.00 USD 95.00 Sale Trail Shoe Pro Waterproof GTX membrane trail shoe.',
  '[Returns] Returns: you can return within 30 days of delivery for an exchange.',
  '[Shipping] Shipping is free on all orders.',
].join('\n\n');

const MAT_ONLY_KB = [
  '[XL Pet Cooling Mat] A$64.95 Sale XL Pet Cooling Mat for dogs.',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: {
      companyName: 'WagBreeze', businessType: 'E-commerce',
      domain: 'wagbreeze-au.myshopify.com',
    },
  } as any);
  return out.responseText as string;
}

describe('brain192 card-unit raw price dump never appended', () => {
  it('exact live probe: vest qeemat + exchange, no harness dump', async () => {
    const text = await ask(
      'vest ki qeemat batao, aur agar size ghalat ho gaya to exchange ho jayega?',
      WAG_KB);
    console.log('LIVE =>', text);
    expect(text).toContain('59.95');
    expect(text).toMatch(/30 days|30 din/);
    expect(text).not.toContain('109.95');
    expect(text).not.toContain('79.95');
    expect(text).not.toMatch(/Sale Summer/);
  });

  it('completer beside already-bound price appends no card dump', () => {
    const answer = 'Dog Cooling Vest ki listed price A$59.95 hai.';
    const c: any = compoundTwoQuestionCompletion(
      'vest ki qeemat batao, aur agar size ghalat ho gaya to exchange ho jayega?',
      WAG_KB, 'ru' as any, answer);
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    console.log('COMPLETER =>', text);
    expect(text).not.toContain('109.95');
    expect(text).not.toContain('79.95');
    expect(text).not.toMatch(/Sale Summer/);
  });

  it('generic tenant: shoe price + return, no Pro card dump', async () => {
    const text = await ask(
      'trail shoe ki price kya hai, aur return ho jayega?', SHOE_KB);
    console.log('SHOE =>', text);
    expect(text).toContain('80');
    expect(text).not.toContain('120');
    expect(text).not.toContain('95.00');
    expect(text).not.toMatch(/Sale Trail/);
  });

  it('guard: harness explicitly named still binds its price', async () => {
    const text = await ask(
      'vest harness ki qeemat batao, aur exchange ho jayega?', WAG_KB);
    console.log('HARNESS =>', text);
    expect(text).toContain('79.95');
    expect(text).not.toContain('109.95');
  });

  it('guard: card-only catalogue still quotes its single price cleanly', async () => {
    const text = await ask(
      'cooling mat ki price kya hai, aur shipping kitne din mein hogi?',
      MAT_ONLY_KB);
    console.log('MAT =>', text);
    expect(text).toContain('64.95');
    expect(text).not.toMatch(/Sale XL/);
  });

  it('EN: vest price and exchange, no dump', async () => {
    const text = await ask(
      'what is the vest price, and can I exchange it if the size is wrong?',
      WAG_KB);
    console.log('EN =>', text);
    expect(text).toContain('59.95');
    expect(text).not.toContain('109.95');
    expect(text).not.toContain('79.95');
  });
});
