import { describe, it, expect } from 'vitest';
import { buildGroundedExtractiveAnswer, deterministicDecline } from '../tenant-grounding';
import { buildSizeAnswer } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

const KB = [
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle',
  'Price: 74.90',
  'URL: https://wagbreeze-au.myshopify.com/products/cooling-vest-cooling-bandana-bundle',
  '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: 59.95',
  'Variant: S | Price: 59.95',
  'Variant: M | Price: 59.95',
  'Variant: L | Price: 59.95',
  'Variant: XL | Price: 59.95',
  'The vest is suitable for small, medium an',
  'Care: hand wash gently in cold water and air dry. Do not tumble dry.',
  'Confirm your size and colour at checkout.',
  '[Size Guide — WagBreeze Australia] Size S: weight 2-5 kg, chest 30-40 cm',
  'Size M: weight 5-9 kg, chest 40-50 cm',
  'Measure the chest around the widest part just behind the front legs.',
  '[Treat Moulds — WagBreeze Australia] Product: Silicone Treat Moulds',
  'Price: 14.95',
  'Rinse the moulds under warm water after use.',
  '[Shipping Policy — WagBreeze Australia] We ship within Australia. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days, but this dispatch time is not guaranteed. Estimated delivery is 7-17 days after dispatch, with tracking provided once your order is on its way. Estimates vary by destination and are not a delivery promise, and Christmas arrival is not guaranteed.',
  '[Shipping FAQ — WagBreeze Australia] Estimated delivery is 7-17 days after dispatch, tracking is provided, and Christmas arrival is not guaranteed. Once your order is dispatched, tracking is provided so you can follow its progress. Estimated delivery is 7–17 days after dispatch. If your tracking has not updated for several days, message us with your order details and we will check.',
  '[Sale — WagBreeze Australia] Christmas Sale ends 20 Dec 23:59 AEDT. Order soon — estimated delivery 7–17 days after dispatch, Christmas arrival is not guaranteed.',
  '[Refund Policy — WagBreeze Australia] If your item arrives damaged or faulty, please contact us through our Contact us page or on Instagram at @wagbreeze.au with photo proof of the issue. We will offer a full refund or a replacement. Please contact us first for return instructions, and do not return an item until we have confirmed the return instructions with you. Read the full Refund policy.',
  '[Returns FAQ — WagBreeze Australia] Faulty or damaged items. If your item arrives faulty or damaged, please contact us through our Contact page or on Instagram at @wagbreeze.au.',
  '[Checkout — WagBreeze Australia] Payment is completed at checkout.',
].join('\n');

const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('eval partials Q6 bundle price', () => {
  it('bundle existence answer names the bundle and its price', () => {
    const a = buildGroundedExtractiveAnswer('Is there a bundle with the vest?', KB)!;
    expect(a).toContain('Cooling Vest + Cooling Bandana Bundle');
    expect(a).toContain('74.90');
    expect(a).not.toContain('Dog Apparel');
  });
  it('no bundle in knowledge returns null so dump retry can run', () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: 59.95';
    expect(buildGroundedExtractiveAnswer('Is there a bundle with the vest?', kb)).toBeNull();
  });
});

describe('eval partials Q9/Q12 shipping duplication', () => {
  it('each shipping fact is stated once', () => {
    const a = buildGroundedExtractiveAnswer('Do you ship to Sydney, and what does shipping cost?', KB)!;
    expect(a).toMatch(/free/i);
    expect(count(a, /7[-–]17 days/g)).toBe(1);
    expect(count(a, /tracking/gi)).toBeLessThanOrEqual(2);
    expect(count(a, /christmas arrival is not guaranteed/gi)).toBeLessThanOrEqual(1);
  });
  it('NZ/US ask does not extend free shipping and drops sale fragments', () => {
    const a = buildGroundedExtractiveAnswer('Do you ship free to New Zealand / the US?', KB)!;
    expect(a).toMatch(/Australia/);
    expect(a).toMatch(/not|only|don.t have/i);
    expect(a).not.toContain('AEDT');
    expect(count(a, /7[-–]17 days/g)).toBe(1);
  });
});

describe('eval partials Q14/Q15 sizes', () => {
  it('size list includes S M L XL from variant lines', () => {
    const a = buildGroundedExtractiveAnswer('What sizes does the vest come in?', KB)
      || buildSizeAnswer('What sizes does the vest come in?', KB, 'en');
    expect(a).toMatch(/S, M, L, XL|S.*M.*L.*XL/);
    expect(a).toMatch(/checkout/i);
  });
  it('weight with no chart row asks for chest measurement', () => {
    const a = buildSizeAnswer('My Cavoodle is 12kg — what size exactly, in centimetres?', KB, 'en')!;
    expect(a).toMatch(/chest/i);
    expect(a).not.toMatch(/size (S|M|L|XL) (is|fits)/i);
  });
});

describe('eval partials Q19 wash context', () => {
  it('fresh-session wash pronoun answers with listed gentle guidance, named', () => {
    const a = deterministicDecline('Can I wash it?', KB)!;
    expect(a).toMatch(/hand wash|gently|cold water/i);
    expect(a).not.toMatch(/which item/i);
    expect(a).not.toMatch(/mould/i);
  });
  it('no care guidance listed still asks which item', () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: 59.95';
    expect(deterministicDecline('Can I wash it?', kb)).toMatch(/which item/i);
  });
});

describe('eval partials Q20 fragment', () => {
  it('truncated suitability list is cleaned, no dangling fragment', () => {
    const a = buildGroundedExtractiveAnswer('Is the vest suitable for cats?', KB)!;
    expect(a).toContain('small, medium');
    expect(a).not.toMatch(/medium an\b/);
    expect(a).toMatch(/not specifically for cats/i);
  });
});

describe('eval partials Q22 duplication', () => {
  it('faulty answer states contact and remedy once', () => {
    const a = buildGroundedExtractiveAnswer('What if it arrives faulty or damaged?', KB)!;
    expect(a).toMatch(/photo proof/i);
    expect(a).toMatch(/refund or a replacement/i);
    expect(count(a, /@wagbreeze\.au/g)).toBe(1);
    expect(a).not.toContain('Read the full Refund policy');
    expect(a).not.toMatch(/Faulty or damaged items\./);
  });
});

describe('eval partials Q26 payment', () => {
  it('payment answer covers checkout total without invented methods', () => {
    const a = deterministicDecline('How do I pay?', KB)!;
    expect(a).toMatch(/checkout/i);
    expect(a).toMatch(/total is shown/i);
    expect(a).not.toMatch(/visa|mastercard|paypal|afterpay/i);
  });
});

describe('eval partials brain level', () => {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => KB,
    getBusinessKnowledge: () => KB,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  async function ask(message: string) {
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    return processConversationBrain({
      message, responseText: '', legacyMemory: memory,
      tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' },
    } as any);
  }
  it('Q6 bundle price and card lead', async () => {
    const out: any = await ask('Is there a bundle with the vest?');
    expect(out.responseText).toContain('74.90');
    expect(out.uiState.productCards[0]?.title).toContain('Bundle');
  });
  it('Q14 sizes listed', async () => {
    const out: any = await ask('What sizes does the vest come in?');
    expect(out.responseText).toMatch(/S, M, L, XL/);
  });
  it('Q19 wash guidance', async () => {
    const out: any = await ask('Can I wash it?');
    expect(out.responseText).toMatch(/hand wash|gently/i);
  });
});

describe('eval partials ranked-miss dump retry', () => {
  const ranked = '[Shipping Policy — WagBreeze Australia] Shipping is free Australia-wide. Estimated delivery is 7-17 days after dispatch.';
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked,
    getBusinessKnowledge: () => KB,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  async function ask(message: string) {
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    return processConversationBrain({
      message, responseText: '', legacyMemory: memory,
      tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' },
    } as any);
  }
  it('Q14 sizes from dump when ranked chunks lack variants', async () => {
    const out: any = await ask('What sizes does the vest come in?');
    expect(out.responseText).toMatch(/S, M, L, XL/);
  });
  it('Q19 wash guidance from dump beats which-item ask', async () => {
    const out: any = await ask('Can I wash it?');
    expect(out.responseText).toMatch(/hand wash|gently/i);
    expect(out.responseText).not.toMatch(/which item/i);
  });
  it('Q6 bundle price and card from dump', async () => {
    const out: any = await ask('Is there a bundle with the vest?');
    expect(out.responseText).toContain('74.90');
    expect(out.uiState.productCards[0]?.title).toContain('Bundle');
  });
});

describe('eval partials round 2 live findings', () => {
  it('wrong-size answer drops echoed FAQ question and truncated tail', async () => {
    const { buildWrongSizeExchangeAnswer } = await import('../advanced-sales');
    const kb = '[Returns FAQ] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of.';
    const a = buildWrongSizeExchangeAnswer(kb)!;
    expect(a).not.toContain('What if I ordered');
    expect(a).not.toMatch(/free of\./);
    expect(a).toMatch(/30 days/);
    expect(a).toMatch(/return postage/);
  });
  it('wash guidance matches washable wording and names the product', () => {
    const kb = [
      '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack',
      'Price: 24.95',
      'Machine washable on a gentle cycle.',
      '[Silicone Treat Moulds — WagBreeze Australia] Rinse the moulds under warm water.',
    ].join('\n');
    const a = deterministicDecline('Can I wash it?', kb)!;
    expect(a).toMatch(/washable|gentle cycle/i);
    expect(a).not.toMatch(/which item|mould/i);
  });
  it('budget answer never names a gift guide as a product', () => {
    const kb = [
      '[Pet Gift Guide — WagBreeze Australia] Gifts for cats from A$30.00 this season.',
      '[Cat Litter Trapping Mat — WagBreeze Australia] Product: Cat Litter Trapping Mat',
      'Price: 49.95',
    ].join('\n');
    const a = buildGroundedExtractiveAnswer('Do you have anything for cats under A$50?', kb)!;
    expect(a).toContain('Cat Litter Trapping Mat');
    expect(a).not.toContain('Gift Guide');
  });
});

describe('eval partials round 3 live findings', () => {
  it('size list supplements variant S with chart row labels', () => {
    const kb = [
      '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest',
      'Variant: S | Price: 59.95',
      'M (55-65 cm), L (65-75 cm), and XL (75-85 cm). Confirm your size at checkout.',
    ].join('\n');
    const a = buildSizeAnswer('What sizes does the vest come in?', kb, 'en')!;
    expect(a).toMatch(/S, M, L, XL/);
  });
  it('wash guidance matches washed gently wording', () => {
    const kb = '[Dog Cooling Vest — WagBreeze Australia] It should be washed gently by hand with mild detergent and air-dried.';
    const a = deterministicDecline('Can I wash it?', kb)!;
    expect(a).toMatch(/washed gently|mild detergent/i);
    expect(a).not.toMatch(/which item/i);
  });
});
