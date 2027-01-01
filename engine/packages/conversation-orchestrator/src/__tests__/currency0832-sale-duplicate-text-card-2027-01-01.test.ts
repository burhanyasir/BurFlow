import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Currency0832 (2027-01-01): currency0632 residual — typed
 * "sale vest ki price" bound the duplicate Sale record
 * (A$84.95, the stale compare-at amount) in the reply TEXT
 * while the product card shows the plain cheapest single
 * (A$59.95): text/card mismatch, and the dearer stale price
 * quoted to the customer. Class rule (hunt1253/1353, generic
 * tenant-agnostic): titles differing only by marketing
 * qualifiers are one product recorded twice — the cheapest
 * listed single stands in text exactly as on the card, even
 * when the visitor names the qualifier. Naming it must not
 * resurrect the dearer duplicate. Guards: a lone sale record
 * stands at its listed price, a genuine distinct sale product
 * (distinguishing term on one side only) binds its own
 * record, pack/bundle forms keep their own prices, and a
 * cheaper sale record is the cheapest single and stands.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const LIVE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
  rec('Dog Cooling Vest Harness', 'AUD 84.95'),
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const CLARIFIER = /konsa wala|which one did you mean/i;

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

describe('currency0832: naming the qualifier never resurrects the dearer duplicate', () => {
  it('live exact RU: sale vest ki price kitni hai?', async () => {
    const out = await ask('sale vest ki price kitni hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('EN: how much is the sale cooling vest?', async () => {
    const out = await ask('how much is the sale cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('full duplicate name: sale dog cooling vest ki price?', async () => {
    const out = await ask('sale dog cooling vest ki price kitni hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('generic tenant: sale kurta beside plain kurta quotes plain', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
      rec('Sale Cotton Kurta', 'PKR 3999'),
      rec('Cotton Kurta 2-Pack', 'PKR 5499'),
    ].join('\n\n');
    const out = await ask('sale kurta ki price kitni hai?', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/2999/);
    expect(out.responseText).not.toMatch(/3999/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('order ask naming the qualifier quotes the plain single', async () => {
    const out = await ask('sale vest order karna hai');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('link ask naming the qualifier gives the plain product link', async () => {
    const out = await ask('sale vest ka link do');
    expect(out.responseText).toMatch(/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('quantity total naming the qualifier uses the plain single', async () => {
    const out = await ask('3 sale vest ka total kitna hoga?');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
  });
  it('sale record cheaper than plain: cheapest (sale) single stands', async () => {
    const kb = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 49.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('sale vest ki price kitni hai?', kb);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});

describe('currency0832 guards: lone, distinct, pack/bundle forms stand', () => {
  it('lone sale record stands at its listed price', async () => {
    const out = await ask('sale vest ki price kitni hai?',
      rec('Sale Dog Cooling Vest', 'AUD 84.95'));
    expect(out.responseText).toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('genuine distinct sale product binds its own record', async () => {
    const kb = [
      rec('Cotton Kurta', 'PKR 2999'),
      rec('Sale Premium Cotton Kurta', 'PKR 3999'),
    ].join('\n\n');
    const out = await ask('sale premium kurta ki price kitni hai?', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/3999/);
  });
  it('distinct sale sibling (harness) binds its own record', async () => {
    const kb = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest Harness', 'AUD 74.95'),
    ].join('\n\n');
    const out = await ask('sale harness ki price kitni hai?', kb);
    expect(out.responseText).toMatch(/74\.95/);
  });
  it('pack form keeps the pack price, never the single/duplicate', async () => {
    const out = await ask('sale vest 2-pack ki price kitni hai?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('bundle form keeps the bundle price', async () => {
    const kb = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 84.95'),
      rec('Cooling Vest + Cooling Bandana Bundle', 'AUD 79.95'),
      rec('Cooling Bandana', 'AUD 24.95'),
    ].join('\n\n');
    const out = await ask('cooling vest bundle ki price kitni hai?', kb);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
});
