import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
// @ts-ignore - direct source import, same module the brain uses
import { detectCurrencyFromKnowledge } from '../../../core-types/src/tenant-currency';

/**
 * Lat0432 (2026-12-31 freeze hunt, next blocker after lat0353):
 * CPU profile on a realistic corpus (36k dump + 10k relevant,
 * 8 products + guide filler, 10 mixed asks x30 warm rounds) put
 * detectCurrencyFromKnowledge at 17.1% of sampled CPU — the
 * single hottest function — despite a 6033/6039 cache-hit rate.
 * Root cause class: ~128 completion sites in the brain each
 * rebuilt `${grounding}\n${capability}\n${dump}` as a FRESH
 * 46k-164k string per call (~55 detect calls/turn), and the
 * currency cache was a Map keyed by that giant string, so every
 * hit paid four giant-key hash/equality passes
 * (has/get/delete/set refresh) plus the join allocation itself.
 *
 * Fix, answer-identical by construction: (1) the brain memoises
 * the join on component identity (===) — unchanged grounding/
 * capability/dump return the SAME string object, a reassigned
 * grounding or refreshed dump rebuilds; (2) the currency cache
 * is a bounded entry-array LRU with a length pre-check and at
 * most one === compare per call. A hit still requires
 * byte-identical knowledge, so one tenant's currency can never
 * denominate another's prices and an edited KB rebuilds.
 * Profile after: detect gone from the top ranks, same 300-turn
 * profile 9465ms -> 7474ms sampled CPU; bench mean 31.1 ->
 * 25.0ms/turn, all answer lengths identical (shared-CPU local
 * numbers, direction only). Next hotspot for a later slice:
 * cleanDisplayTitle/decodeHtmlEntities via taxExclusive namedIn.
 * These tests pin: interleaved corpora never share a currency,
 * majority rule unchanged, edited KB rebuilds, small-KB direct
 * scan, and brain quantity answers keep A$ totals on repeats.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, '
  + 'fresh water, rest breaks and watching for signs of overheating '
  + 'such as heavy panting and lethargy on warm days.';

function corpus(code: string, single: string, pack: string): string {
  let kb = [
    '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
    `Price: ${code} ${single}`,
    `Variant: M / Single | Price: ${code} ${single} | Availability: In stock`,
    `Variant: M / 2-Pack | Price: ${code} ${pack} | Availability: In stock`,
    '[Shipping policy] Shipping is free within Australia. '
      + 'Orders are usually dispatched within 1-3 business days.',
  ].join('\n');
  while (kb.length < 36000) kb += filler;
  return kb.slice(0, 36000);
}

const kbAud = corpus('AUD', '49.95', '89.90');
const kbEur = corpus('EUR', '49.95', '89.90');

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

describe('lat0432 joined-kb identity memo + currency entry-array cache', () => {
  it('interleaved corpora never share a detected currency', () => {
    expect(kbAud.length).toBe(kbEur.length);
    expect(detectCurrencyFromKnowledge(kbAud)).toBe('AUD');
    expect(detectCurrencyFromKnowledge(kbEur)).toBe('EUR');
    expect(detectCurrencyFromKnowledge(kbAud)).toBe('AUD');
    // Freshly-joined equal content (new string object) still hits
    // correctly rather than serving the neighbour's currency.
    expect(detectCurrencyFromKnowledge(`${kbEur}`)).toBe('EUR');
    expect(detectCurrencyFromKnowledge(`${kbAud}`)).toBe('AUD');
  });

  it('majority rule unchanged: stray mention does not re-denominate', () => {
    const stray = `${kbAud}\nGift cards available in US$ denominations.`;
    expect(detectCurrencyFromKnowledge(stray)).toBe('AUD');
    const mixed = 'Prices: AUD 10, EUR 10, AUD 20, EUR 20. '.repeat(40);
    expect(detectCurrencyFromKnowledge(mixed)).toBeNull();
  });

  it('edited KB rebuilds instead of serving the stale currency', () => {
    const edited = kbAud.replace(/AUD/g, 'GBP');
    expect(detectCurrencyFromKnowledge(edited)).toBe('GBP');
    expect(detectCurrencyFromKnowledge(kbAud)).toBe('AUD');
  });

  it('small KB still answers via the direct-scan path', () => {
    expect(detectCurrencyFromKnowledge('Price: AUD 49.95')).toBe('AUD');
    expect(detectCurrencyFromKnowledge('Price: 49.95')).toBeNull();
    expect(detectCurrencyFromKnowledge('')).toBeNull();
  });

  it('brain quantity total keeps A$ pack maths, identical on repeats', async () => {
    const msg = 'I want to buy 3 cooling vests, what is the total?';
    const first = await ask(msg, kbAud);
    const second = await ask(msg, kbAud);
    expect(second.responseText).toBe(first.responseText);
    // 2-pack A$89.90 + one single A$49.95, never 3 singles.
    expect(first.responseText).toContain('139.85');
    expect(first.responseText).toContain('A$');
    expect(first.responseText).not.toContain('€');
  });
});
