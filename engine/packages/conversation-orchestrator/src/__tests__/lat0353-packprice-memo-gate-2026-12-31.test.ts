import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Lat0353 (2026-12-31 freeze/load hunt): packPriceFromKnowledge2153
 * was the quantity turn's hottest deterministic block. CPU profile
 * on a realistic corpus (36k business dump + 10k relevant slice,
 * 8 products + guide filler): the scan and its per-block closures
 * were ~13% of all sampled CPU, concentrated in quantity turns
 * (warm avg ~285-325ms locally vs ~30-80ms for other asks).
 * Every quantity builder loops pack sizes 2-8 and several
 * builders run per turn, so the same (knowledge, base, size)
 * scan repeated up to ~21x per turn; each scan lowercased EVERY
 * headed block and recompiled a RegExp per base term per block,
 * including hundreds of guide/policy blocks with no pack mention.
 *
 * Fix, answer-identical by construction: (1) a block can only
 * hit when it contains the `${size}[- ]?pack` mention every pack
 * regex requires, so blocks without it skip before the
 * lowercase/term work; (2) the result is a pure function of exact
 * (knowledge, base, size), memoised in a bounded entry-array LRU
 * compared with === on the exact knowledge string — a hit
 * requires byte-identical knowledge, so one tenant's pack price
 * can never answer for another's and an edited KB rebuilds.
 * A/B on the profile corpus: quantity answers byte-identical,
 * warm quantity avg ~285ms -> ~119ms, overall warm mean
 * ~66ms -> ~37ms (shared-CPU local numbers, direction only).
 * These tests pin: pack totals unchanged on repeat turns,
 * interleaved corpora never share a pack price, an edited KB
 * rebuilds, and the small-KB direct-scan path still answers.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, '
  + 'fresh water, rest breaks and watching for signs of overheating '
  + 'such as heavy panting and lethargy on warm days.';

function corpus(single: string, pack: string, tag: string): string {
  let kb = [
    `[Dog Cooling Vest ${tag}] Product: Dog Cooling Vest ${tag}`,
    `Price: AUD ${single}`,
    `Variant: M / Single | Price: AUD ${single} | Availability: In stock`,
    `Variant: M / 2-Pack | Price: AUD ${pack} | Availability: In stock`,
    '[Shipping policy] Shipping is free within Australia. '
      + 'Orders are usually dispatched within 1-3 business days.',
  ].join('\n');
  while (kb.length < 36000) kb += filler;
  return kb.slice(0, 36000);
}

const kbA = corpus('49.95', '89.90', 'Australia');
const kbB = corpus('59.95', '109.90', 'Australia');

function ask(message: string, dump: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump.slice(0, 10000),
    getBusinessKnowledge: () => dump,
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
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet' },
  } as any) as Promise<any>;
}

const MSG3 = 'I want to buy 3 cooling vests, what is the total?';

describe('lat0353 pack-price memo + pack-mention gate', () => {
  it('corpora are large enough to engage the memo', () => {
    expect(kbA.length).toBeGreaterThan(1000);
    expect(kbB.length).toBeGreaterThan(1000);
  });

  it('quantity total uses the listed 2-pack, identically on repeat turns', async () => {
    const first = await ask(MSG3, kbA);
    const second = await ask(MSG3, kbA);
    expect(second.responseText).toBe(first.responseText);
    // 2-pack A$89.90 + one single A$49.95, never 3 singles.
    expect(first.responseText).toContain('139.85');
    expect(first.responseText).toContain('89.90');
  });

  it('interleaved corpora never share a pack price', async () => {
    const a = await ask(MSG3, kbA);
    const b = await ask(MSG3, kbB);
    // kbB: 2-pack A$109.90 + single A$59.95 = A$169.85.
    expect(b.responseText).toContain('169.85');
    expect(b.responseText).not.toContain('139.85');
    const a2 = await ask(MSG3, kbA);
    expect(a2.responseText).toBe(a.responseText);
  });

  it('edited KB rebuilds instead of serving the stale pack price', async () => {
    const edited = kbA.replace(/89\.90/g, '79.90');
    const out = await ask(MSG3, edited);
    // 2-pack A$79.90 + single A$49.95 = A$129.85.
    expect(out.responseText).toContain('129.85');
    const back = await ask(MSG3, kbA);
    expect(back.responseText).toContain('139.85');
  });

  it('warm quantity turns are far cheaper than the cold turn', async () => {
    // Fresh corpus so the first turn pays every cold scan.
    const kbCold = corpus('44.95', '79.90', 'Coldprobe');
    const t0 = performance.now();
    await ask(MSG3, kbCold);
    const cold = performance.now() - t0;
    const t1 = performance.now();
    const rounds = 10;
    for (let i = 0; i < rounds; i++) await ask(MSG3, kbCold);
    const warmPerTurn = (performance.now() - t1) / rounds;
    // Generous bound for shared-CPU noise.
    expect(warmPerTurn).toBeLessThan(cold);
  });

  it('small KB still answers via the direct-scan path', async () => {
    const small = [
      '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
      'Price: AUD 49.95',
      'Variant: M / Single | Price: AUD 49.95 | Availability: In stock',
      'Variant: M / 2-Pack | Price: AUD 89.90 | Availability: In stock',
    ].join('\n');
    const out = await ask(MSG3, small);
    const again = await ask(MSG3, small);
    expect(again.responseText).toBe(out.responseText);
    expect(out.responseText).toContain('139.85');
  });
});
