import { describe, expect, it } from 'vitest';
import { kbSentences, kbSentencesNoQ } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

/**
 * Latency Team 3, 2026-12-24 (supervisor 14:32 PKT): measured on a
 * 46,402-char corpus over 60 warm deterministic turns,
 * kb.split(/\n|(?<=[.!?])\s+/) executed 61.0x per turn (8.0M chars
 * scanned/turn, ~28.7ms/turn micro-bench) — ~60 completers each
 * re-split the identical corpus. kbSentences/kbSentencesNoQ memoise
 * both split variants on exact KB content with copy-on-return.
 * These tests pin: byte-identical results vs the raw split,
 * mutation isolation, no cross-corpus bleed, cache actually engaged
 * (zero repeat splits), small-KB path, end-to-end repeat identity.
 * termInText/stemWord measured NOT hot on this shape (no split of a
 * >1000-char receiver), so they are deliberately untouched.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const kbA = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95. Is it washable? Yes, hand wash only!',
  '[Shipping policy] Shipping is free within Australia. Orders dispatch in 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage.',
].join('\n') + filler.repeat(30);
const kbB = kbA.replace(/59\.95/g, '71.50');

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

describe('kbSentences memoisation (61 splits/turn -> 0 warm)', () => {
  it('corpus engages the cache', () => {
    expect(kbA.length).toBeGreaterThan(1000);
  });

  it('identical to the raw split, both variants, repeat calls', () => {
    expect(kbSentences(kbA)).toEqual(kbA.split(/\n|(?<=[.!?])\s+/));
    expect(kbSentences(kbA)).toEqual(kbA.split(/\n|(?<=[.!?])\s+/));
    expect(kbSentencesNoQ(kbA)).toEqual(kbA.split(/\n|(?<=[.!])\s+/));
    expect(kbSentencesNoQ(kbA)).toEqual(kbA.split(/\n|(?<=[.!])\s+/));
    // The ? variant really does split after "washable?" and NoQ does not.
    expect(kbSentences(kbA).some((s) => s.endsWith('washable?'))).toBe(true);
    expect(kbSentencesNoQ(kbA).some((s) => s.endsWith('washable?'))).toBe(false);
  });

  it('caller mutation cannot poison the cache (copy-on-return)', () => {
    const first = kbSentences(kbA);
    const len = first.length;
    first.push('POISON');
    first[0] = 'POISON';
    first.sort();
    const again = kbSentences(kbA);
    expect(again.length).toBe(len);
    expect(again).not.toContain('POISON');
    expect(again).toEqual(kbA.split(/\n|(?<=[.!?])\s+/));
  });

  it('different tenant corpora never share sentences', () => {
    expect(kbSentences(kbA).join(' ')).toContain('59.95');
    expect(kbSentences(kbB).join(' ')).toContain('71.50');
    expect(kbSentences(kbB).join(' ')).not.toContain('59.95');
    expect(kbSentences(kbA).join(' ')).toContain('59.95');
  });

  it('cache engaged: warm calls perform zero corpus splits', () => {
    const kbCold = kbA + filler.repeat(10) + '\n[Note] Cold probe.';
    kbSentences(kbCold); // cold build
    const orig = String.prototype.split;
    let bigSplits = 0;
    // @ts-ignore test instrumentation
    String.prototype.split = function (this: string, ...args: any[]) {
      if (this && this.length > 1000) bigSplits++;
      return (orig as any).apply(this, args);
    };
    try {
      for (let i = 0; i < 61; i++) kbSentences(kbCold);
    } finally {
      String.prototype.split = orig;
    }
    expect(bigSplits).toBe(0);
  });

  it('small and empty KBs match raw split (direct build)', () => {
    expect(kbSentences('One. Two? Three!')).toEqual('One. Two? Three!'.split(/\n|(?<=[.!?])\s+/));
    expect(kbSentencesNoQ('One. Two? Three!')).toEqual('One. Two? Three!'.split(/\n|(?<=[.!])\s+/));
    expect(kbSentences('')).toEqual(['']);
    expect(kbSentencesNoQ('')).toEqual(['']);
  });

  it('end-to-end repeated turns answer identically, corpus-bound', async () => {
    const msg = 'cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?';
    const a1 = await ask(msg, kbA);
    const a2 = await ask(msg, kbA);
    const b = await ask(msg, kbB);
    expect(a2.responseText).toBe(a1.responseText);
    expect(a1.responseText).toContain('59.95');
    expect(b.responseText).not.toContain('59.95');
  });
});
