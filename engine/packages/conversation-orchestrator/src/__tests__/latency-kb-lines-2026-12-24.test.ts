import { describe, expect, it } from 'vitest';
import {
  kbBlocks, kbBlocksHeaded, kbBlocksHeadedProduct, kbBlocksTight,
  kbLines, kbLinesCrLf, kbLinesExact, kbSentencesCrLf,
  kbSentencesLines, kbSentencesLinesNoQ, kbUnitsBullet, kbUnitsSemi,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

/**
 * Latency Team 3, 2026-12-24 (supervisor 16:32 PKT): measured on a
 * 42,127-char corpus over 60 warm deterministic turns (6 typed-style
 * messages, mock KB provider, LLM keys unset), line splits repeated
 * per turn: /\n+/ 13.17x/turn (990,702 chars scanned/turn),
 * '\n' 7.50x/turn (359,398 chars), /\r?\n/ 2.00x/turn (140,581
 * chars), /\n\s*\n|\n(?=\[)/ 0.33x/turn, /(?<=[.!])\s+|\n+/
 * 0.50x/turn. The kbLines/kbBlocks family memoises every pure
 * line/block/unit split variant on exact KB content with
 * copy-on-return. Remaining '\n' splits are per-turn windowText
 * slices and tool-chunks (import cycle), deliberately untouched.
 * These tests pin: byte-identical results vs the raw split for
 * every variant, mutation isolation, no cross-corpus bleed, no
 * stale lines after a KB edit, cache actually engaged (zero warm
 * splits), small-KB path, end-to-end repeat identity.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const kbA = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95. Is it washable? Yes, hand wash only!',
  '',
  '[Shipping policy] Shipping is free within Australia. Orders dispatch in 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage.',
  'Features: breathable mesh • adjustable straps; quick release buckle',
].join('\n') + filler.repeat(30);
const kbB = kbA.replace(/59\.95/g, '71.50');

const VARIANTS: [string, (kb: string) => string[], (kb: string) => string[]][] = [
  ['kbLines', kbLines, (kb) => kb.split(/\n+/)],
  ['kbLinesExact', kbLinesExact, (kb) => kb.split('\n')],
  ['kbLinesCrLf', kbLinesCrLf, (kb) => kb.split(/\r?\n/)],
  ['kbBlocks', kbBlocks, (kb) => kb.split(/\n\s*\n/)],
  ['kbBlocksTight', kbBlocksTight, (kb) => kb.split(/\n\n+/)],
  ['kbBlocksHeaded', kbBlocksHeaded, (kb) => kb.split(/\n\s*\n|\n(?=\[)/)],
  ['kbBlocksHeadedProduct', kbBlocksHeadedProduct, (kb) => kb.split(/\n\s*\n|\n(?=\[)|\n(?=Product:)/)],
  ['kbUnitsBullet', kbUnitsBullet, (kb) => kb.split(/\n|•|;/)],
  ['kbUnitsSemi', kbUnitsSemi, (kb) => kb.split(/\n|(?<=[.!])\s+|;\s+/)],
  ['kbSentencesCrLf', kbSentencesCrLf, (kb) => kb.split(/\r?\n|(?<=[.!?])\s+/)],
  ['kbSentencesLines', kbSentencesLines, (kb) => kb.split(/(?<=[.!?])\s+|\n+/)],
  ['kbSentencesLinesNoQ', kbSentencesLinesNoQ, (kb) => kb.split(/(?<=[.!])\s+|\n+/)],
];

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

describe('kbLines family memoisation (line splits/turn -> 0 warm)', () => {
  it('corpus engages the cache', () => {
    expect(kbA.length).toBeGreaterThan(1000);
  });

  it('identical to the raw split, every variant, repeat calls', () => {
    for (const [, fn, raw] of VARIANTS) {
      expect(fn(kbA)).toEqual(raw(kbA));
      expect(fn(kbA)).toEqual(raw(kbA));
    }
    // Variants really differ: exact keeps the blank line, lines drops it.
    expect(kbLinesExact(kbA)).toContain('');
    expect(kbLines(kbA)).not.toContain('');
    expect(kbUnitsBullet(kbA).some((s) => s.includes('adjustable straps'))).toBe(true);
  });

  it('caller mutation cannot poison the cache (copy-on-return)', () => {
    for (const [, fn, raw] of VARIANTS) {
      const first = fn(kbA);
      const len = first.length;
      first.push('POISON');
      first[0] = 'POISON';
      first.sort();
      const again = fn(kbA);
      expect(again.length).toBe(len);
      expect(again).not.toContain('POISON');
      expect(again).toEqual(raw(kbA));
    }
  });

  it('different tenant corpora never share lines; edited KB never stale', () => {
    for (const [, fn] of VARIANTS) {
      expect(fn(kbA).join(' ')).toContain('59.95');
      expect(fn(kbB).join(' ')).toContain('71.50');
      expect(fn(kbB).join(' ')).not.toContain('59.95');
      // Back to the original content: exact-content hit, still correct.
      expect(fn(kbA).join(' ')).toContain('59.95');
      expect(fn(kbA).join(' ')).not.toContain('71.50');
    }
  });

  it('cache engaged: warm calls perform zero corpus splits', () => {
    const kbCold = kbA + filler.repeat(10) + '\n[Note] Cold probe.';
    for (const [, fn] of VARIANTS) fn(kbCold); // cold builds
    const orig = String.prototype.split;
    let bigSplits = 0;
    // @ts-ignore test instrumentation
    String.prototype.split = function (this: string, ...args: any[]) {
      if (this && this.length > 1000) bigSplits++;
      return (orig as any).apply(this, args);
    };
    try {
      for (let i = 0; i < 20; i++) for (const [, fn] of VARIANTS) fn(kbCold);
    } finally {
      String.prototype.split = orig;
    }
    expect(bigSplits).toBe(0);
  });

  it('small and empty KBs match raw split (direct build)', () => {
    for (const [, fn, raw] of VARIANTS) {
      expect(fn('One.\n\nTwo? Three!')).toEqual(raw('One.\n\nTwo? Three!'));
      expect(fn('')).toEqual(raw(''));
    }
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
