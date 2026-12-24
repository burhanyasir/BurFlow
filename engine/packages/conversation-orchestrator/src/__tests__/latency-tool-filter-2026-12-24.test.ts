import { describe, expect, it } from 'vitest';
import { filterToolPageKnowledge, queryAsksAboutTool } from '../tool-chunks';
import { processConversationBrain } from '../conversation-brain';

/**
 * Latency Team 3, 2026-12-24 18:32 PKT: measured on a 37,357-char
 * corpus over 60 warm deterministic turns (6 typed-style messages,
 * mock KB provider, LLM keys unset), filterToolPageKnowledge ran
 * 7.50x/turn — the only remaining big split('\n') receiver
 * (268,675 chars/turn; 0.683ms/call micro-bench, ~5.1ms/turn) —
 * because ~29 completer/grounding call sites each re-filtered the
 * identical corpus. The filtered text is a pure function of exact
 * KB content (message only gates the asks-about-a-tool no-op), so
 * it is memoised in tool-chunks on exact content, bounded LRU.
 * Same slot: windowText/block first-line via indexOf+slice instead
 * of split('\n')[0] (one pack window split the same window 3x),
 * and the packLine candidate scan hoisted from two corpus
 * indexOf scans to one (variant-line indexOf 3.00 -> 0.50/turn).
 * These tests pin: identical filtering, asks-about-tool bypass
 * never poisoned by the cache, no stale/cross-tenant text, cache
 * actually engaged (zero warm corpus splits, same reference),
 * small-KB path, end-to-end repeat identity.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const kbA = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95. Is it washable? Yes, hand wash only!',
  '[Free FAQ Generator] Our faq generator crawls your website.',
  'The generator combines them into answers generated in your browser.',
  '[Shipping policy] Shipping is free within Australia. Orders dispatch in 1-3 business days.',
  'SaaS demo: Business includes 25 seats; additional seats bill monthly at $12 each.',
  'Unlabelled leaked revenue is calculated here.',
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

describe('filterToolPageKnowledge memoisation (7.50x/turn -> cache hit)', () => {
  it('corpus engages the cache', () => {
    expect(kbA.length).toBeGreaterThan(1000);
  });

  it('filtering identical on cold and warm calls', () => {
    for (let i = 0; i < 3; i++) {
      const out = filterToolPageKnowledge(kbA, 'cooling vest price?');
      expect(out).toContain('Dog Cooling Vest Australia');
      expect(out).toContain('59.95');
      expect(out).toContain('Shipping is free');
      expect(out).not.toContain('faq generator');
      expect(out).not.toContain('generator combines');
      expect(out).not.toContain('25 seats');
      expect(out).not.toContain('leaked revenue');
    }
  });

  it('asks-about-a-tool bypass is never poisoned by the cache', () => {
    expect(queryAsksAboutTool('how does your faq generator work?')).toBe(true);
    // Warm the filtered cache first, then ask about the tool:
    // the original knowledge must come back untouched.
    filterToolPageKnowledge(kbA, 'price?');
    expect(filterToolPageKnowledge(kbA, 'how does your faq generator work?')).toBe(kbA);
    // And a normal ask afterwards still gets the filtered text.
    expect(filterToolPageKnowledge(kbA, 'price?')).not.toContain('faq generator');
  });

  it('different tenant corpora never share text; edited KB never stale', () => {
    expect(filterToolPageKnowledge(kbA, 'price?')).toContain('59.95');
    expect(filterToolPageKnowledge(kbB, 'price?')).toContain('71.50');
    expect(filterToolPageKnowledge(kbB, 'price?')).not.toContain('59.95');
    expect(filterToolPageKnowledge(kbA, 'price?')).toContain('59.95');
    expect(filterToolPageKnowledge(kbA, 'price?')).not.toContain('71.50');
  });

  it('cache engaged: warm calls perform zero corpus splits, same reference', () => {
    const kbCold = kbA + filler.repeat(10) + '\n[Note] Cold probe.';
    const first = filterToolPageKnowledge(kbCold, 'price?');
    const orig = String.prototype.split;
    let bigSplits = 0;
    // @ts-ignore test instrumentation
    String.prototype.split = function (this: string, ...args: any[]) {
      if (this && this.length > 1000) bigSplits++;
      return (orig as any).apply(this, args);
    };
    try {
      for (let i = 0; i < 20; i++) {
        expect(filterToolPageKnowledge(kbCold, 'shipping?')).toBe(first);
      }
    } finally {
      String.prototype.split = orig;
    }
    expect(bigSplits).toBe(0);
  });

  it('small and empty knowledge filter directly, unchanged semantics', () => {
    const small = '[Vest] Price: AUD 59.95.\n[Free FAQ Generator] faq generator here.';
    expect(filterToolPageKnowledge(small, 'price?')).toBe('[Vest] Price: AUD 59.95.');
    expect(filterToolPageKnowledge(small, 'faq generator?')).toBe(small);
    expect(filterToolPageKnowledge('', 'price?')).toBe('');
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
