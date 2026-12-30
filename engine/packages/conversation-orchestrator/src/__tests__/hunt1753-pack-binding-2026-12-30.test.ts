import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';

/**
 * Hunt1753 BRAIN (2026-12-30): live PR #247 pack+single still
 * fails — no combined A$159.90, and the VM visual invented a
 * vest 2-pack at A$44.95 (the bandana 2-pack's price). Local
 * sliceD tests pass because they hand the brain the whole KB
 * as both dump and retrieval. Two proven classes on base
 * 16433f47 with live-shaped split corpora:
 *
 * 1. Dump missing the vest pack (corpus/dump caps, stale dump
 *    cache) while ranked retrieval carries it: the explicit
 *    pack+single basket priced the pack segment as 2 singles
 *    (A$179.85) with a false "2-pack yahan listed nahi hai"
 *    note. That non-null substitution answer closed the
 *    targeted pack-retrieval gate (`quantityAsk &&
 *    !advancedAnswer`), so the pack record retrieval holds
 *    was never sought. The plain 3-vest ask rescued fine
 *    (requirePack null -> targeted retrieval); only the
 *    explicit pack basket substituted and blocked it.
 *    Fix: a pack-substitution answer reopens targeted pack
 *    retrieval. Phase0 (2026-12-30) supersedes the singles
 *    substitution for this explicit basket: when retrieval
 *    also finds no pack form, clarify/handoff ships instead.
 *
 * 2. Verifier price grounding is amount+role+currency only,
 *    never product binding: a composed/LLM reply binding the
 *    bandana 2-pack amount to the vest 2-pack passed because
 *    A$44.95 is a current price somewhere in the KB.
 *    Fix: a named "<product> N-pack <amount>" claim must be
 *    grounded by a KB unit carrying that pack size, that
 *    amount, and every distinctive product term of the claim.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
const SALE = '[Christmas Sale] Christmas Sale ends 22 Dec. Cooling Vest was A$84.95 now A$59.95. 2-Pack was A$139.95 now A$99.95.';
const FULL_KB = [
  rec('Shop the Cooling Vest', 'AUD 59.95'),
  rec('Shop the Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
  rec('Cooling Bandana', 'AUD 24.95'),
  rec('Cooling Bandana 2-Pack', 'AUD 44.95'),
  SALE, SHIP,
].join('\n\n');
// Dump as the brain sees it when the pack record fell out of
// the dump/corpus caps: single + duplicate + sibling pack.
const DUMP_NO_PACK = [
  rec('Shop the Cooling Vest', 'AUD 59.95'),
  rec('Shop the Cooling Vest', 'AUD 84.95'),
  rec('Cooling Bandana', 'AUD 24.95'),
  rec('Cooling Bandana 2-Pack', 'AUD 44.95'),
  SALE, SHIP,
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};

function ask(message: string, dump: string, relevant: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: STORE,
  } as any) as Promise<any>;
}

describe('hunt1753: pack basket seeks the pack record before substituting singles', () => {
  it('pack+single: pack in retrieval, missing from dump -> combined total', async () => {
    const out = await ask(
      '2 vest pack aur 1 single vest ka total kitna hoga?', DUMP_NO_PACK, FULL_KB);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85|listed nahi hai/);
  });
  it('pack+single EN: same split corpora -> combined total', async () => {
    const out = await ask(
      'one 2-pack and one single vest, total please', DUMP_NO_PACK, FULL_KB);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85|not listed/);
  });
  it('guard: no pack anywhere -> phase0 clarify/handoff, no singles substitution', async () => {
    // Phase0 fail-closed (2026-12-30 delegation) supersedes the
    // honest-singles substitution for an explicit pack+single
    // basket: the asked pack form is unlisted everywhere
    // reachable, so clarify/handoff wording ships instead of a
    // substituted singles total.
    const out = await ask(
      '2 vest pack aur 1 single vest ka total kitna hoga?', DUMP_NO_PACK, DUMP_NO_PACK);
    expect(out.responseText).not.toMatch(/179\.85/);
    expect(out.responseText).toMatch(/exact total confirm/);
    expect(out.responseText).not.toMatch(/159\.90|44\.95/);
  });
  it('guard: full KB both corpora -> combined total unchanged', async () => {
    const out = await ask(
      '2 vest pack aur 1 single vest ka total kitna hoga?', FULL_KB, FULL_KB);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('guard: 3-vest split corpora still totals via pack rescue', async () => {
    const out = await ask('3 vest ka total kitna hoga?', DUMP_NO_PACK, FULL_KB);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
});

describe('hunt1753: verifier binds a named pack price to its own product', () => {
  it('vest 2-pack at the bandana pack price is rejected', () => {
    const reply = 'Cooling Vest 2-pack A$44.95 hai aur ek single A$59.95, '
      + 'dono ka total A$104.90 hoga.';
    expect(replaceUngroundedPlatformSpeech(reply, FULL_KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('vest 2-pack at the single compare-at price is rejected', () => {
    const reply = 'The Dog Cooling Vest 2-Pack is A$84.95.';
    expect(replaceUngroundedPlatformSpeech(reply, FULL_KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('guard: correct vest pack price passes', () => {
    const reply = 'Dog Cooling Vest 2-Pack ki price A$99.95 hai.';
    expect(replaceUngroundedPlatformSpeech(reply, FULL_KB)).toContain('99.95');
  });
  it('guard: correct bandana pack price passes', () => {
    const reply = 'Cooling Bandana 2-Pack ki price A$44.95 hai.';
    expect(replaceUngroundedPlatformSpeech(reply, FULL_KB)).toContain('44.95');
  });
  it('bare pack price beside a single is rejected when packs differ', () => {
    // Live visual shape: no product named for the pack amount,
    // so amount-only grounding bound the bandana pack price to
    // the vest ask. Two listed 2-packs at different prices make
    // a bare pack amount an invented binding.
    for (const reply of [
      '2-pack sirf A$44.95 mein milega, single A$59.95 hai.',
      'Pack wala A$44.95 ka hai, alag single A$59.95 ka.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, FULL_KB), reply)
        .toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });
  it('guard: bare pack price passes when only one pack price is listed', () => {
    const kb = [
      rec('Shop the Cooling Vest', 'AUD 59.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
      SHIP,
    ].join('\n\n');
    expect(replaceUngroundedPlatformSpeech(
      '2-pack A$99.95 hai aur single A$59.95 hai.', kb)).toContain('99.95');
  });
  it('guard: pack saving claim is not a pack price claim', () => {
    const reply = 'Dog Cooling Vest 2-Pack par A$19.95 ki bachat hai.';
    expect(replaceUngroundedPlatformSpeech(reply, FULL_KB)).toContain('19.95');
  });
  it('generic tenant: socks pack at gloves pack price rejected, own price passes', () => {
    const kb = [
      rec('Cotton Socks', 'USD 8.00'),
      rec('Cotton Socks 3-Pack', 'USD 20.00'),
      rec('Wool Gloves 3-Pack', 'USD 15.00'),
    ].join('\n\n');
    expect(replaceUngroundedPlatformSpeech(
      'The Cotton Socks 3-Pack is US$15.00.', kb)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'The Cotton Socks 3-Pack is US$20.00.', kb)).toContain('20.00');
  });
});

