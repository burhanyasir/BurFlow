import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1032 Team1 (2026-12-26 10:32 PKT supervisor): probe-0953
 * FAIL #7 vest-vs-harness compare collapse + #6 fountain->bundle
 * bind. Exact labelled-record shapes already pass on base
 * 355fc49b (brain0953 guards). Uncovered class found by probing:
 * scanned-chunk KB where several products sit in ONE chunk with
 * inline prices ("Dog Cooling Vest — Wet, Wring & Wear A$59.95.
 * Dog Cooling Vest Harness — Reflective A$79.95.") — no
 * Product:/Price: lines. parseProductCards only synthesised
 * "X is $Y" prose or bracket-label+URL cards, so compare
 * collapsed to the harness alone, a single vest ask was priced
 * A$79.95 (harness) / A$99.95 (2-pack), and a bundle-only chunk
 * answered "Fountains ki price A$109.95" (bundle price presented
 * as the single fountain's, chunk heading as title).
 * Class-generic: inline priced mentions are records; compare of
 * two named products prices both, never single-binds; a
 * single-product ask never binds a bundle/pack-only record as
 * if it were the single.
 */
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion', industry: 'Fashion store' };
function ask(message: string, kb: string, profile: any = WAG) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const text = (o: any) => String(o?.responseText ?? o ?? '');

// One scanned chunk, both flagship products, inline prices.
const CHUNK = [
  '[Cooling range] Dog Cooling Vest — Wet, Wring & Wear A$59.95. Dog Cooling Vest Harness — Reflective Quick-Release A$79.95. Free shipping Australia-wide.',
  '[Fountains] Cat Water Fountain + Cat Litter Trapping Mat Bundle A$109.95. Cat Water Fountain A$79.95.',
].join('\n\n');
const CHUNK_REV = '[Cooling range] Dog Cooling Vest Harness — Reflective Quick-Release A$79.95. Dog Cooling Vest — Wet, Wring & Wear A$59.95. Free shipping Australia-wide.';
const CHUNK_BUNDLE_ONLY = '[Fountains] Cat Water Fountain + Cat Litter Trapping Mat Bundle A$109.95. Free shipping Australia-wide.';
const CHUNK_VEST_PACK = '[Cooling] Dog Cooling Vest — Wet, Wring & Wear A$59.95. Dog Cooling Vest 2-Pack A$99.95.';
const FASH_CHUNK = '[Shirts] Linen Shirt €39.95. Cotton T-Shirt €19.95. Denim Jacket €79.95. Shipping is free on orders over €75.';

describe('sup1032 #7 chunk compare never collapses / wrong-prices', () => {
  it('exact probe ask on chunk KB: vest A$59.95 vs harness A$79.95, farq, sasta', async () => {
    const out = text(await ask('cooling vest aur cooling vest harness ki price mein kitna farq hai, konsa sasta hai?', CHUNK));
    expect(out).toContain('59.95');
    expect(out).toContain('79.95');
    expect(out).toMatch(/20(\.00)?/);
    expect(out).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('reversed chunk order: both prices still', async () => {
    const out = text(await ask('cooling vest aur cooling vest harness ki price mein kitna farq hai, konsa sasta hai?', CHUNK_REV));
    expect(out).toContain('59.95');
    expect(out).toContain('79.95');
    expect(out).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('EN compare on chunk KB: both prices', async () => {
    const out = text(await ask('what is the price difference between the cooling vest and the cooling vest harness, which is cheaper?', CHUNK));
    expect(out).toContain('59.95');
    expect(out).toContain('79.95');
  });
  it('generic vertical chunk compare: linen vs cotton shirt', async () => {
    const out = text(await ask('linen shirt aur cotton t-shirt ki price mein kitna farq hai, konsa sasta hai?', FASH_CHUNK, FASH));
    expect(out).toContain('39.95');
    expect(out).toContain('19.95');
    expect(out).not.toContain('79.95');
  });
});

describe('sup1032 chunk single ask binds own record, never sibling/pack/bundle', () => {
  it('single vest ask on both-products chunk: vest A$59.95, harness price never presented as vest price', async () => {
    // Descriptor-stripped vest base is a subset of the harness
    // base, so the family-ambiguity list (both prices correctly
    // labelled, ask which) is honest here — brain173 fountain/
    // filter and cake/slice ambiguity must not be broken to
    // force a silent single. Wrong would be vest priced 79.95.
    const out = text(await ask('cooling vest ki price kya hai?', CHUNK));
    expect(out).toContain('59.95');
    expect(out).not.toMatch(/Cooling Vest(?! Harness)[^.;]*79\.95/);
    if (out.includes('79.95')) expect(out).toMatch(/Harness[^.;]*79\.95/);
  });
  it('single harness ask on chunk: A$79.95', async () => {
    const out = text(await ask('cooling vest harness ki price kya hai?', CHUNK));
    expect(out).toContain('79.95');
    expect(out).not.toContain('59.95');
  });
  it('single vest ask beside 2-pack chunk: A$59.95 not A$99.95', async () => {
    const out = text(await ask('cooling vest ki price kya hai?', CHUNK_VEST_PACK));
    expect(out).toContain('59.95');
    expect(out).not.toContain('99.95');
  });
  it('#6 negation fountain on chunk: single A$79.95, bundle not sole answer', async () => {
    const out = text(await ask('mujhe cooling mat nahi chahiye, cat water fountain ki price batao?', CHUNK));
    expect(out).toContain('79.95');
    expect(out).not.toContain('109.95');
  });
  it('bundle-only chunk, single fountain ask: bundle named as bundle, never presented as single price', async () => {
    const out = text(await ask('cat water fountain ki price batao?', CHUNK_BUNDLE_ONLY));
    expect(out.toLowerCase()).toContain('bundle');
    expect(out).not.toMatch(/Fountains ki price/);
    if (out.includes('109.95')) expect(out.toLowerCase()).toMatch(/bundle[^.]*109\.95|109\.95[^.]*bundle/);
  });
  it('guard bundle ask on chunk still binds bundle A$109.95', async () => {
    const out = text(await ask('cat water fountain bundle ki price kya hai?', CHUNK));
    expect(out).toContain('109.95');
  });
  it('guard free-shipping threshold in chunk never becomes a product price', async () => {
    const out = text(await ask('denim jacket ki price kya hai?', FASH_CHUNK, FASH));
    expect(out).toContain('79.95');
    expect(out).not.toMatch(/orders over|free on orders/i);
  });
});
