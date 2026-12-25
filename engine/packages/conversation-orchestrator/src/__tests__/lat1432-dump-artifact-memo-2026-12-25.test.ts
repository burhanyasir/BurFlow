import { describe, expect, it } from 'vitest';
import { termInText } from '../advanced-sales';
import { buildGroundedExtractiveAnswer, priceMentions } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

/**
 * Lat1432 (Team 3, 2026-12-25 14:32 PKT): live fc89968, HOME/WAG
 * turns still 5-16s in the 13:53 probe. The 12:32 chip fast path is
 * queued, not live, and only covers first-turn canonical shapes;
 * mid-conversation and non-canonical typed turns still run the full
 * chain. Local profile on fc89968 (45KB KB, 15 turns, counters):
 * termInText 211,449 calls (14k/turn, 7.6M receiver chars, only
 * 1,790 distinct receivers) re-tokenising + re-stemming the same
 * sentences/lines; priceMentions 19,740 calls (211 distinct texts)
 * re-running its regex passes; knowledgeUnits 42 calls over 3
 * distinct corpora. All three are pure functions of exact text, so
 * their derived artifacts are memoised on exact content in bounded
 * caches (same isolation argument as memoisedKbDerived: a hit
 * requires byte-identical text, copy-on-return where callers could
 * mutate). Answers must not change.
 */
const FILLER = Array.from({ length: 90 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Our range includes cooling accessories for dogs and cats of many breeds. ` +
  `Read the size guide before ordering and measure your pet carefully for the best fit. ` +
  `Materials are chosen to be gentle on fur and easy to clean after a day at the beach or park. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`,
).join('\n\n');
const BIG_KB = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes listed are XS, S, M, L, XL.\n\n${FILLER}`;

describe('lat1432 memoised dump artifacts: repeated scans are cheap', () => {
  it('termInText over a big corpus: 2000 distinct-term checks, one tokenisation', () => {
    expect(termInText('cooling', BIG_KB)).toBe(true); // warm / build
    const t0 = Date.now();
    let hits = 0;
    for (let i = 0; i < 2000; i++) if (termInText(`zebra${i}`, BIG_KB)) hits++;
    expect(hits).toBe(0);
    // Pre-fix measured ~1780ms locally (full re-tokenise per call).
    expect(Date.now() - t0).toBeLessThan(400);
  });

  it('priceMentions over a big corpus: 1000 repeats, one parse', () => {
    expect(priceMentions(BIG_KB).some((m) => m.amount === '59.95')).toBe(true);
    const t0 = Date.now();
    let n = 0;
    for (let i = 0; i < 1000; i++) n += priceMentions(BIG_KB).length;
    expect(n).toBeGreaterThan(0);
    // Pre-fix measured ~1000ms locally (regex passes per call).
    expect(Date.now() - t0).toBeLessThan(300);
  });
});

describe('lat1432 guards: semantics and isolation unchanged', () => {
  it('stemming still meets shipping/ship and sizes/size, never substring', () => {
    expect(termInText('ship', 'Free shipping Australia-wide')).toBe(true);
    expect(termInText('shipping', 'We ship to Sydney')).toBe(true);
    expect(termInText('size', 'Sizes listed are XS, S, M')).toBe(true);
    expect(termInText('vest', 'A sound investment plan')).toBe(false);
    expect(termInText('mat', 'Material matters here')).toBe(false);
    expect(termInText('', 'anything at all')).toBe(false);
    expect(termInText('vest', '')).toBe(false);
  });

  it('a term present in one corpus never hits in another', () => {
    const a = 'The cooling vest is listed here for dogs';
    const b = 'The cooling mat is listed here for dogs';
    expect(termInText('vest', a)).toBe(true);
    expect(termInText('vest', b)).toBe(false);
    expect(termInText('mat', b)).toBe(true);
    expect(termInText('mat', a)).toBe(false);
  });

  it('priceMentions copy-on-return: caller mutation cannot poison the cache', () => {
    const text = 'The vest is A$59.95 and the mat is A$64.95 today.';
    const first = priceMentions(text);
    expect(first.map((m) => m.amount)).toEqual(['59.95', '64.95']);
    first[0].amount = '1.00';
    first.length = 0;
    const second = priceMentions(text);
    expect(second.map((m) => m.amount)).toEqual(['59.95', '64.95']);
  });

  it('extractive answer identical on repeat, different corpus different price', () => {
    const kbA = '[Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nThe Dog Cooling Vest is A$59.95.';
    const kbB = '[Vest] Product: Dog Cooling Vest\nPrice: AUD 71.50\nThe Dog Cooling Vest is A$71.50.';
    const a1 = buildGroundedExtractiveAnswer('cooling vest price', kbA, 'en');
    const a2 = buildGroundedExtractiveAnswer('cooling vest price', kbA, 'en');
    const b = buildGroundedExtractiveAnswer('cooling vest price', kbB, 'en');
    expect(a1).toMatch(/59\.95/);
    expect(a2).toBe(a1);
    expect(b).toMatch(/71\.50/);
    expect(b).not.toMatch(/59\.95/);
  });

  it('mid-conversation and compound turns still answer from the big corpus', async () => {
    const kb = [
      '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
      '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nSizes listed are XS, S, M, L, XL. Confirm the size at checkout.',
      '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
      '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days, estimated delivery 7-17 days after dispatch.',
      FILLER,
    ].join('\n\n');
    const ask = async (message: string, turns: any[] = []) => {
      const provider: any = {
        hasOwnKnowledge: () => true,
        getRelevantKnowledge: async () => kb,
        getBusinessKnowledge: () => kb,
        getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
      };
      const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
      const out: any = await processConversationBrain({
        message, responseText: '', legacyMemory: memory, tenantId: 't',
        knowledgeBaseProvider: provider,
        businessProfile: { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' },
      } as any);
      return out.responseText as string;
    };
    const size = await ask('What size for my dog?',
      [{ message: 'Tell me about the XL Pet Cooling Mat', response: 'The XL Pet Cooling Mat is A$64.95.' }]);
    expect(size).toMatch(/XS/);
    const compound = await ask('cooling vest ki price kya hai aur shipping free hai ya nahi?');
    expect(compound).toMatch(/59\.95/);
    expect(compound).toMatch(/free/i);
    const ship = await ask('shiping charges kitne hain?');
    expect(ship).toMatch(/free/i);
    expect(ship).not.toMatch(/34\.95/);
  }, 60000);
});
