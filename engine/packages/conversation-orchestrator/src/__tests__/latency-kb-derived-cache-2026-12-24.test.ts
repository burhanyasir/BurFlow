import { describe, expect, it } from 'vitest';
import {
  comparisonCompletion,
  objectionTrustCompletion,
  verticalDetailCompletion,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

/**
 * Latency Team 3, 2026-12-24 (supervisor 12:32 PKT): comparison /
 * objection / vertical completions each rescanned the whole ~46k
 * tenant corpus every turn before their relevance gates. The
 * sentence-priced-items regex alone measured ~104ms per scan on a
 * 46k corpus (25% of deterministic brain CPU in the local profile,
 * zero matches on AUD-priced corpora) and ran 3x per turn. Priced
 * items + sentence lists are now memoised on variant + exact KB
 * content, bounded LRU, copy-on-return — same isolation argument
 * as extractProductCards. These tests pin: identical end-to-end
 * answers on repeat turns, no cross-corpus bleed, cache actually
 * engaged (warm round far cheaper than cold build), small-KB path
 * unchanged.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting and lethargy on warm days.';
const kbA = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Mat] Product: Dog Cooling Mat',
  'Price: AUD 64.95',
  'Variant: L / Single | Price: AUD 64.95 | Availability: In stock',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery: customer pays return postage, replacement ships free.',
].join('\n') + filler.repeat(30);
const kbB = kbA.replace(/59\.95/g, '71.50').replace(/64\.95/g, '82.50');

function ask(message: string, dump: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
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
const MSG = 'cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?';

describe('kb-derived memoisation (comparison/objection/vertical)', () => {
  it('corpora are large enough to engage the cache', () => {
    expect(kbA.length).toBeGreaterThan(1000);
    expect(kbB.length).toBeGreaterThan(1000);
  });

  it('repeated turns on the same corpus answer identically', async () => {
    const first = await ask(MSG, kbA);
    const second = await ask(MSG, kbA);
    expect(second.responseText).toBe(first.responseText);
    expect(first.responseText).toContain('59.95');
  });

  it('different tenant corpora never share priced items', async () => {
    const a = await ask(MSG, kbA);
    const b = await ask(MSG, kbB);
    expect(a.responseText).toContain('59.95');
    expect(b.responseText).toContain('71.50');
    expect(b.responseText).not.toContain('59.95');
    const a2 = await ask(MSG, kbA);
    expect(a2.responseText).toBe(a.responseText);
  });

  it('firing completion repeats identically and stays corpus-bound', () => {
    const msg = 'ye safe hai kya, trust kar sakte hain?';
    const answer = 'The Dog Cooling Vest Australia is A$59.95.';
    const o1 = objectionTrustCompletion(msg, kbA, 'en', answer);
    const o2 = objectionTrustCompletion(msg, kbA, 'en', answer);
    expect(o1).not.toBeNull();
    expect(o2).toEqual(o1);
    const oB = objectionTrustCompletion(msg, kbB, 'en', 'The Dog Cooling Vest Australia is A$71.50.');
    expect(JSON.stringify(oB)).not.toContain('59.95');
  });

  it('cache is actually engaged (warm round far cheaper than cold build)', () => {
    // Fresh corpus so the first round is a cold build (3 full scans).
    const kbCold = kbA + filler.repeat(120) + '\n[Note] Cold-build probe line.';
    const round = (kb: string) => {
      comparisonCompletion(MSG, kb, 'roman-urdu', 'The Dog Cooling Vest Australia is listed here.');
      objectionTrustCompletion(MSG, kb, 'en', 'Here is what is listed.');
      verticalDetailCompletion(MSG, kb, 'en', 'Here is what is listed.');
    };
    const t0 = performance.now();
    round(kbCold);
    const cold = performance.now() - t0;
    const t1 = performance.now();
    for (let i = 0; i < 20; i++) round(kbCold);
    const warmPerRound = (performance.now() - t1) / 20;
    // Generous bound for shared-CPU noise: warm at most half of cold.
    expect(warmPerRound).toBeLessThan(cold / 2);
  });

  it('small KBs still answer (direct build path)', async () => {
    const small = 'Product: Dog Cooling Vest\nPrice: AUD 59.95\n[Shipping policy] Shipping is free within Australia.';
    const out = await ask(MSG, small);
    const again = await ask(MSG, small);
    expect(again.responseText).toBe(out.responseText);
    expect(out.responseText).toContain('59.95');
  });
});
