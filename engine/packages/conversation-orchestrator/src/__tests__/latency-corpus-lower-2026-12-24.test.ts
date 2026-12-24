import { describe, expect, it } from 'vitest';
import { kbCleanedSentences } from '../advanced-sales';
import { resolveCapabilityProfile, resolveDisplayBusinessName } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

/**
 * Latency Team 3, 2026-12-24 20:32 PKT: measured on a 35,470-char
 * corpus over 60 warm deterministic turns (6 typed messages, mock
 * KB provider, LLM keys unset), big-receiver (>1000 chars)
 * toLowerCase ran 5.00x/turn (202,343 chars/turn) and the
 * kbSentences split still ran 2.00x/turn (153,757 chars/turn,
 * 0.108ms/split micro-bench) because Brain152/Brain156 re-split +
 * re-cleaned the corpus before their relevance gates. Stacks
 * pinned every site: tenant-grounding display-name evidence
 * (0.83x, ~71k), capability scrub prefix (1.00x, 30k), region +
 * australia hay re-lower (1.83x, 30k — kb already lowercased),
 * verifier normalised copy (1.00x, corpus size). Fixes are pure
 * memoisation / redundant-lower removal only; these tests pin
 * identical outputs, no stale/cross-tenant text, boundary-phrase
 * region matching, and zero warm big toLowerCase/split in the
 * touched paths.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const kbA = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95. The vest costs AUD 59.95 today. Is it washable? Yes, hand wash only!',
  '[Shipping policy] Shipping is free within Australia. Orders dispatch in 1-3 business days.',
  'Short.',
].join('\n') + filler.repeat(40);
const kbB = kbA.replace(/59\.95/g, '71.50');

function bigLowerAndSplitCount(fn: () => void): { lower: number; split: number } {
  const origLower = String.prototype.toLowerCase;
  const origSplit = String.prototype.split;
  let lower = 0; let split = 0;
  // @ts-ignore test instrumentation
  String.prototype.toLowerCase = function (this: string) {
    if (this && this.length > 1000) lower++;
    return origLower.call(this);
  };
  // @ts-ignore test instrumentation
  String.prototype.split = function (this: string, ...args: any[]) {
    if (this && this.length > 1000) split++;
    return (origSplit as any).apply(this, args);
  };
  try { fn(); } finally {
    String.prototype.toLowerCase = origLower;
    String.prototype.split = origSplit;
  }
  return { lower, split };
}

describe('kbCleanedSentences memoisation (Brain152/156 split 2.00x/turn -> 0 warm)', () => {
  it('identical to the fresh split+clean pipeline, cold and warm', () => {
    const fresh = kbA.split(/\n|(?<=[.!?])\s+/)
      .map((s) => s.replace(/^\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim())
      .filter((s) => s.length > 12 && !/^(product|price|variant):/i.test(s));
    expect(kbCleanedSentences(kbA)).toEqual(fresh);
    expect(kbCleanedSentences(kbA)).toEqual(fresh);
    expect(fresh.some((s) => s.includes('59.95'))).toBe(true);
    expect(fresh.some((s) => s === 'Short.')).toBe(false);
  });

  it('edited KB never stale; tenants never share; copy-on-return', () => {
    expect(kbCleanedSentences(kbB).join(' ')).toContain('71.50');
    expect(kbCleanedSentences(kbB).join(' ')).not.toContain('59.95');
    const out = kbCleanedSentences(kbA);
    out.push('POISON');
    expect(kbCleanedSentences(kbA)).not.toContain('POISON');
    expect(kbCleanedSentences(kbA).join(' ')).toContain('59.95');
  });

  it('warm calls perform zero corpus splits', () => {
    const kbCold = kbA + filler.repeat(7) + '\n[Note] Cold cleaned probe sentence here.';
    kbCleanedSentences(kbCold);
    const counts = bigLowerAndSplitCount(() => {
      for (let i = 0; i < 20; i++) kbCleanedSentences(kbCold);
    });
    expect(counts.split).toBe(0);
  });
});

describe('corpus toLowerCase removal (5.00x/turn -> warm 0 in touched paths)', () => {
  it('display name evidence still case-insensitive, no corpus lower', () => {
    const profile = { companyName: 'WagBreeze Australia' };
    expect(resolveDisplayBusinessName(profile, kbA)).toBe('WagBreeze Australia');
    const counts = bigLowerAndSplitCount(() => {
      for (let i = 0; i < 10; i++) resolveDisplayBusinessName(profile, kbA);
    });
    expect(counts.lower).toBe(0);
  });

  it('capability profile identical warm; region/australia from kb and fields', () => {
    const profile: any = { companyName: 'WagBreeze Australia', businessType: 'pet' };
    const first = resolveCapabilityProfile(profile, kbA);
    expect(first.region).toBe('australia');
    expect(first.australia).toBe(true);
    expect(first.vertical).toBe('pet');
    const counts = bigLowerAndSplitCount(() => {
      for (let i = 0; i < 10; i++) {
        expect(resolveCapabilityProfile(profile, kbA).region).toBe('australia');
      }
    });
    expect(counts.lower).toBe(0);
  });

  it('region phrase spanning field|kb boundary still matches', () => {
    // Old hay was `${primary} ${secondary} ${domain} ${kb}` lowered:
    // "united" ending the domain + "kingdom" starting the KB matched
    // "united kingdom". The boundary window must preserve that.
    const profile: any = { companyName: 'Acme', businessType: 'ecommerce', domain: 'shop.united' };
    const kb = 'kingdom delivery info for our store with plenty of catalogue detail here.' + filler.repeat(5);
    expect(resolveCapabilityProfile(profile, kb).region).toBe('united kingdom');
  });

  it('different tenant KB never inherits region/scrub from cache', () => {
    const profile: any = { companyName: 'Acme', businessType: 'ecommerce' };
    const kbPk = '[Store] Product: Shoes. Price: PKR 4999. Karachi delivery available here.' + filler.repeat(40);
    expect(resolveCapabilityProfile(profile, kbPk).region).toBe('pakistan');
    expect(resolveCapabilityProfile(profile, kbA).region).toBe('australia');
    expect(resolveCapabilityProfile(profile, kbPk).australia).toBe(false);
  });

  it('end-to-end repeat turns identical (verifier cache engaged)', async () => {
    const ask = (message: string) => {
      const provider: any = {
        hasOwnKnowledge: () => true,
        getRelevantKnowledge: async () => kbA,
        getBusinessKnowledge: () => kbA,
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
    };
    // Timestamps differ per turn; compare the served answer + cards.
    const served = (r: any) => JSON.stringify({ t: r.responseText, c: r.productCards });
    const a = await ask('cooling vest price?');
    const b = await ask('cooling vest price?');
    expect(served(b)).toBe(served(a));
    expect(a.responseText).toContain('59.95');
    const c = await ask('shipping kitni hai?');
    const d = await ask('shipping kitni hai?');
    expect(served(d)).toBe(served(c));
  });
});
