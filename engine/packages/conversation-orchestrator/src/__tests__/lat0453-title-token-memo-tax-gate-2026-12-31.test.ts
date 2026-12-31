import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  cardTitleTokens, cleanDisplayTitle, taxExclusiveTotalCompletion,
  titleTokenInText,
} from '../advanced-sales';

/**
 * Lat0453 (2026-12-31 freeze hunt, next blocker after lat0432):
 * the lat0432 profile put cleanDisplayTitle + decodeHtmlEntities
 * at ~14.7% of sampled CPU via taxExclusiveTotalCompletion's
 * namedIn. Root cause class: repeated title normalisation on
 * the chat turn — four completers (minimum-order, tax-exclusive,
 * spend-threshold, eligibility) each re-derived a card's title
 * tokens (7 entity regex replaces + clean + lowercase + strip +
 * split + filter + de-pluralise) and compiled a fresh RegExp
 * per token, per card, per KB sentence; taxExclusive additionally
 * paid that sentences x cards binding plus two fresh RegExp
 * constructions on EVERY sentence, tax line or not. Measured on
 * a 36k corpus (8 products, 233 sentences, warm): taxExclusive
 * 5.81ms/call (twice per quantity turn), eligibility 5.25ms/call,
 * cleanDisplayTitle 1.45us/call.
 *
 * Fix, answer-identical by construction: cleanDisplayTitle and
 * cardTitleTokens are memoised on the exact (short) title in
 * bounded Maps, the per-token word-boundary regex is compiled
 * once per token, and taxExclusive only computes product binding
 * beside a plus-tax/tax-included line and only scans for a rate
 * in a sentence carrying a tax word (both rate patterns require
 * one), with the asked-card set resolved once per call. After:
 * taxExclusive 0.28-0.43ms/call, eligibility 1.19-1.42ms/call,
 * cleanDisplayTitle 0.31-0.35us/call, brain quantity asks
 * ~57.5 -> ~26ms/turn, answer lengths identical on 10 asks
 * (shared-CPU local numbers, direction only).
 * These tests pin the cache-hit identity (no wall-clock), exact
 * token/clean semantics, and tax binding: store-wide plus-tax
 * derives, a sibling's plus-tax line never leaks, a tax-included
 * line for the asked item wins, and a tax-free corpus is null.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, '
  + 'fresh water, rest breaks and watching for signs of overheating '
  + 'such as heavy panting and lethargy on warm days.';

function corpus(extra: string): string {
  let kb = [
    '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
    'Price: AUD 49.95',
    'Variant: M / Single | Price: AUD 49.95 | Availability: In stock',
    'Variant: M / 2-Pack | Price: AUD 89.90 | Availability: In stock',
    '[Pet Water Fountain] Product: Pet Water Fountain',
    'Price: AUD 79.95',
    'Variant: Standard | Price: AUD 79.95 | Availability: In stock',
    extra,
  ].join('\n');
  while (kb.length < 36000) kb += filler;
  return kb.slice(0, 36000);
}

const answer = 'The total is A$100.00 for the cooling vest.';
const ask = 'What is the total including GST?';
// Full title named, so the vest card is the asked card and
// product binding (not its absence) decides the sibling cases.
const fullAnswer = 'The total is A$100.00 for the Dog Cooling Vest Australia.';

describe('lat0453 title-token memo + tax sentence gating', () => {
  it('cardTitleTokens is a cache hit on repeat: same frozen array', () => {
    const title = 'Dog Cooling Vests &amp; Mats | WagBreeze Australia';
    const first = cardTitleTokens(title);
    expect(first).toEqual(['dog', 'cooling', 'vest', 'mat']);
    // Identity, not just equality: the second call derived
    // nothing — no clean, no split, no de-pluralise.
    expect(cardTitleTokens(title)).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    // A different title never shares the neighbour's tokens.
    expect(cardTitleTokens('Pet Water Fountain'))
      .toEqual(['pet', 'water', 'fountain']);
    expect(cardTitleTokens('Pet Water Fountain')).not.toBe(first);
  });

  it('cleanDisplayTitle semantics unchanged, incl. long-input bypass', () => {
    expect(cleanDisplayTitle('Dog Car Hammock &amp; Seat Cover | WagBreeze'))
      .toBe('Dog Car Hammock & Seat Cover');
    expect(cleanDisplayTitle('Dog Car Hammock &amp; Seat Cover | WagBreeze'))
      .toBe('Dog Car Hammock & Seat Cover');
    expect(cleanDisplayTitle('')).toBe('');
    const long = `${'Cooling Vest '.repeat(60)}| Shop`;
    expect(cleanDisplayTitle(long)).toBe('Cooling Vest '.repeat(60).trim());
    expect(cleanDisplayTitle(long)).toBe(cleanDisplayTitle(long));
  });

  it('titleTokenInText keeps word-boundary + plural semantics', () => {
    expect(titleTokenInText('vest', 'cooling vests are listed')).toBe(true);
    expect(titleTokenInText('vest', 'investment advice')).toBe(false);
    expect(titleTokenInText('vest', 'cooling vests are listed')).toBe(true);
  });

  it('store-wide plus-tax buried in filler still derives the total', () => {
    const kb = corpus('All prices exclude GST. GST is 10%.');
    const first = taxExclusiveTotalCompletion(ask, kb, 'en', answer);
    expect(first?.append).toBe(
      'Note: the listed price is plus GST (10%), so including GST '
      + 'the total is A$100.00 + A$10.00 GST = A$110.00.');
    // Repeat on the warm caches: byte-identical result.
    expect(taxExclusiveTotalCompletion(ask, kb, 'en', answer)).toEqual(first);
  });

  it("a sibling product's plus-tax line never leaks onto the asked item", () => {
    const kb = corpus('Pet Water Fountain prices exclude GST. GST is 10%.');
    expect(taxExclusiveTotalCompletion(ask, kb, 'en', fullAnswer)).toBeNull();
  });

  it('tax-included line for the asked item wins over store-wide plus-tax', () => {
    const kb = corpus(
      'All prices exclude GST. GST is 10%. '
      + 'Dog Cooling Vest Australia price includes GST.');
    expect(taxExclusiveTotalCompletion(ask, kb, 'en', fullAnswer)).toBeNull();
  });

  it('tax-free corpus stays null (gated path, no binding work read)', () => {
    const kb = corpus('Shipping is free within Australia.');
    expect(taxExclusiveTotalCompletion(ask, kb, 'en', answer)).toBeNull();
    expect(taxExclusiveTotalCompletion(ask, kb, 'en', answer)).toBeNull();
  });

  it('brain quantity total identical on repeats', async () => {
    const kb = corpus('Shipping is free within Australia.');
    const run = () => {
      const provider: any = {
        hasOwnKnowledge: () => true,
        getRelevantKnowledge: async () => kb.slice(0, 10000),
        getBusinessKnowledge: () => kb,
        getAvailableTopics: () => [],
        getTopicResponse: () => null,
        resolveTopic: () => null,
      };
      const memory: any = {
        turns: [], persona: 'unknown', funnelStage: 'greeting',
        buyingIntentDetected: false, objections: [],
        qualificationState: { questionsAskedCount: 0, completed: false },
        repeatedPhraseCount: 0, topics: [],
      };
      return processConversationBrain({
        message: 'I want to buy 3 cooling vests, what is the total?',
        responseText: '', legacyMemory: memory, tenantId: 't',
        knowledgeBaseProvider: provider,
        businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet' },
      } as any) as Promise<any>;
    };
    const first = await run();
    const second = await run();
    expect(second.responseText).toBe(first.responseText);
    // 2-pack A$89.90 + one single A$49.95, never 3 singles.
    expect(first.responseText).toContain('139.85');
  });
});
