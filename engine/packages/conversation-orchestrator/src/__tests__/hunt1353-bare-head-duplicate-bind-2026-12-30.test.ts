import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { bindNamedCards, extractProductCards } from '../advanced-sales';

/**
 * Hunt1353 (2026-12-30): hunt1253 residual — the bare chip
 * "Cooling Vest" garbled dump, narrowed on the integrate-1253
 * base. Multi-word name binds and answers clean, but the bare
 * HEAD noun ("Vest", "vest?", "Vest please") falls through to
 * the extractive dump ("Dog Cooling Vest Dog Cooling Vest —
 * AUD 59.95 - AUD 99.95 <url>"), "vest ka link do" canned-
 * declines, and "vest order karna hai" lists the Sale
 * duplicate as a second product to choose from. Root cause:
 * bindNamedCards' head-noun fallback vetoes the bind when
 * several head bases exist at different single prices — and
 * the hunt1253 marketing-qualifier duplicate ("Sale Dog
 * Cooling Vest" A$84.95 beside the plain A$59.95 record) is
 * exactly such a second base, so the duplicate record vetoes
 * the one product it duplicates. Class rule, generic: head
 * bases that are marketing-qualifier duplicates of each
 * other collapse to the cheapest listed single before the
 * ambiguity veto (same typed rule as hunt1253). Distinct
 * same-head products (red vs blue vest) stay ambiguous, and
 * naming the qualifier ("sale vest") binds the cheapest
 * single too (currency0832 superseded the own-record guard:
 * text quoted A$84.95 beside a A$59.95 card).
 * Half-dozen and both-dogs candidates from hunt1253 were
 * verified already fixed on this base (hunt1353/1453 Dec29).
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const LIVE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
  rec('Cooling Bandana', 'AUD 24.95'),
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const DUMP = /Dog Cooling Vest Dog Cooling Vest|Sale Dog Cooling Vest/;

function ask(message: string, kb = LIVE_KB, profile: any = STORE) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('hunt1353: duplicate record must not veto the bare head noun', () => {
  it('bare head chip binds the plain record, no dump', async () => {
    for (const q of ['Vest', 'vest?', 'Vest please']) {
      const out = await ask(q);
      expect(out.responseText, q).toMatch(/59\.95/);
      expect(out.responseText, q).toMatch(/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest/);
      expect(out.responseText, q).not.toMatch(DUMP);
      expect(out.responseText, q).not.toMatch(/84\.95/);
      expect(out.responseText, q).not.toMatch(CANNED);
    }
  });
  it('head-noun link ask RU answers the link, no canned decline', async () => {
    const out = await ask('vest ka link do');
    expect(out.responseText).toMatch(/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(DUMP);
  });
  it('head-noun order ask does not list the duplicate as a choice', async () => {
    const out = await ask('vest order karna hai');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95|Sale Dog Cooling Vest/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic tenant: bare head beside sale duplicate binds plain', async () => {
    const kb = [
      rec('Premium Cotton Kurta', 'PKR 2999'),
      rec('Sale Premium Cotton Kurta', 'PKR 3999'),
      rec('Premium Cotton Kurta 2-Pack', 'PKR 5499'),
    ].join('\n\n');
    const out = await ask('Kurta', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/2999/);
    expect(out.responseText).not.toMatch(/3999|Sale Premium/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('sale duplicate cheaper: cheapest single stands for bare head', async () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
      rec('Sale Dog Cooling Vest', 'AUD 49.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('Vest', kb);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('hunt1353 guards: real ambiguity and named records stand', () => {
  it('distinct same-head products are never collapsed into one bind', () => {
    // Typed guard on the bind itself: red vs blue vest differ by a
    // distinguishing term, so the bare head must stay unbound
    // (ambiguity), never collapse to the cheaper colour. (The
    // ambiguous bare-head reply composer itself is a separate
    // residual — it still dumps the first record.)
    const kb = [
      rec('Red Cooling Vest', 'AUD 49.95'),
      rec('Blue Cooling Vest', 'AUD 69.95'),
    ].join('\n\n');
    expect(bindNamedCards(extractProductCards(kb, 12), 'Vest')).toEqual([]);
    const dup = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 84.95'),
    ].join('\n\n');
    expect(bindNamedCards(extractProductCards(dup, 12), 'Vest')
      .map((c) => c.title)).toEqual(['Dog Cooling Vest']);
  });
  it('naming the qualifier binds the cheapest single (currency0832)', async () => {
    const out = await ask('sale vest ki price kitni hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('multi-word name unchanged', async () => {
    const out = await ask('Cooling Vest');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(DUMP);
  });
});
