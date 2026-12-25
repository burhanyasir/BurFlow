import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { analyzeFreeShipping, freeShippingSentence } from '../advanced-sales';

/**
 * Brain180 (demo stores live test 2026-12-25, report
 * demo-stores-2026-12-25.md): conditional free shipping ko
 * unconditional keh diya gaya.
 * - Fashion EUR 4.95 / free over EUR 75 par chip+typed jawab
 *   "Free shipping is listed in Europe" (ghalat policy claim).
 * - Electronics USD 6.99 / free over USD 100 par "Free shipping
 *   is listed in US".
 * - Furniture GBP 29, 7-10 working days par delivery chip
 *   "Delivery days are not listed" (retrieval miss), London
 *   honest decline halanke London UK mein hai.
 * WagBreeze par shipping asal free hai, wahan "free" sahi rahe.
 * Class fix core-generic: shipping jawab hamesha asal charge +
 * free threshold dono bataye; charge ho to kabhi unconditional
 * free na kahe; threshold na ho aur charge ho to sirf charge;
 * asal free ho to free. Delivery sawal shipping policy se
 * charge+time dono de.
 */
const FASHION_KB = [
  '[Modehaus] Modehaus — European fashion store. Demo store, not a real shop.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95',
  '[Shipping policy] We ship within Europe. Shipping is EUR 4.95. Free shipping on orders over EUR 75. Delivery takes 3-5 working days. Size exchange within 30 days.',
].join('\n\n');
// Same policy, compact phrasing (charge + threshold in one line).
const FASHION_KB2 = [
  '[Modehaus] Modehaus — European fashion store.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Shipping policy] Europe shipping EUR 4.95, free over EUR 75.',
].join('\n\n');
const ELECTRONICS_KB = [
  '[VoltEdge] VoltEdge — electronics store. Demo store, not a real shop.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
  '[Shipping policy] We ship within the US. Shipping is USD 6.99 flat. Free shipping on orders over USD 100. 2-year warranty included.',
].join('\n\n');
const ELECTRONICS_KB2 = [
  '[VoltEdge] VoltEdge — electronics store.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99',
  '[Shipping policy] US shipping: USD 6.99 flat rate, free shipping over USD 100.',
].join('\n\n');
const FURNITURE_KB = [
  '[CasaLiving] CasaLiving — furniture store. Demo store, not a real shop.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349\nVariant: Default | Price: GBP 349',
  '[Delivery policy] UK delivery is GBP 29. Delivery takes 7-10 working days. Assembly is GBP 49.',
].join('\n\n');
const FURNITURE_KB2 = [
  '[CasaLiving] CasaLiving — furniture store.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349',
  '[Delivery policy] Delivery across the UK costs GBP 29 and takes 7-10 working days.',
].join('\n\n');
const WAGBREEZE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const SAAS_KB = [
  '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed monthly.',
  '[Features] Verified answers from your own website knowledge. Embeddable chat widget.',
].join('\n\n');
const FASHION: any = { companyName: 'Modehaus', business_type: 'fashion', businessType: 'fashion', industry: 'E-commerce', description: 'European fashion store.' };
const ELECTRONICS: any = { companyName: 'VoltEdge', business_type: 'electronics', businessType: 'electronics', industry: 'E-commerce', description: 'Electronics store.' };
const FURNITURE: any = { companyName: 'CasaLiving', business_type: 'furniture', businessType: 'furniture', industry: 'E-commerce', description: 'Furniture store.' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
/** No sentence may claim free shipping without its condition. */
function expectNoUnconditionalFree(text: string) {
  for (const sentence of text.split(/(?<=[.!])\s+/)) {
    if (/free (shipping|delivery|postage)|shipping is free|delivery is free/i.test(sentence)) {
      expect(sentence, `unconditional free claim: "${sentence}"`)
        .toMatch(/over|above|orders? of|minimum|eligible|qualifying/i);
    }
  }
}

describe('brain180 unit: threshold + charge extraction (currency codes)', () => {
  it('EUR charge + threshold', () => {
    const fact = analyzeFreeShipping(FASHION_KB);
    expect(fact.kind).toBe('conditional');
    expect(fact.threshold).toMatch(/75/);
    expect(fact.charge).toMatch(/4\.95/);
    const sentence = freeShippingSentence(fact) || '';
    expect(sentence).toMatch(/4\.95/);
    expect(sentence).toMatch(/75/);
    expectNoUnconditionalFree(sentence);
  });
  it('USD flat charge + threshold, compact phrasing', () => {
    const fact = analyzeFreeShipping(ELECTRONICS_KB2);
    expect(fact.kind).toBe('conditional');
    expect(fact.threshold).toMatch(/100/);
    expect(fact.charge).toMatch(/6\.99/);
  });
  it('GBP charge only, no free threshold -> charged, never free', () => {
    const fact = analyzeFreeShipping(FURNITURE_KB);
    expect(fact.kind).toBe('charged');
    expect(fact.charge).toMatch(/29/);
    const sentence = freeShippingSentence(fact) || '';
    expect(sentence).toMatch(/29/);
    expect(sentence).not.toMatch(/\bfree\b/i);
  });
  it('A$ threshold still conditional', () => {
    const fact = analyzeFreeShipping('[Shipping] Shipping is A$9.95. Free shipping over A$100 Australia-wide.');
    expect(fact.kind).toBe('conditional');
    expect(fact.threshold).toMatch(/100/);
    expect(fact.charge).toMatch(/9\.95/);
  });
  it('symbol threshold still conditional (€75 / £50)', () => {
    expect(analyzeFreeShipping('Shipping is €4.95, free shipping over €75.').kind).toBe('conditional');
    const gbp = analyzeFreeShipping('Delivery is £29, free delivery on orders above £250.');
    expect(gbp.kind).toBe('conditional');
    expect(gbp.threshold).toMatch(/250/);
    expect(gbp.charge).toMatch(/29/);
  });
  it('WagBreeze asal free stays unconditional, no invented charge', () => {
    const fact = analyzeFreeShipping(WAGBREEZE_KB);
    expect(fact.kind).toBe('unconditional');
    expect(fact.charge).toBeUndefined();
    expect(freeShippingSentence(fact)).toMatch(/free/i);
  });
  it('SaaS no shipping -> none', () => {
    expect(analyzeFreeShipping(SAAS_KB).kind).toBe('none');
    expect(freeShippingSentence(analyzeFreeShipping(SAAS_KB))).toBeNull();
  });
});

describe('brain180 fashion EUR: charge + threshold, chip and typed', () => {
  for (const [kbName, kb] of [['split lines', FASHION_KB], ['compact line', FASHION_KB2]] as const) {
    for (const msg of ['Do you ship to Europe?', 'How much is shipping?', 'Is shipping free?', 'shipping cost?']) {
      it(`${kbName}: "${msg}" -> EUR 4.95 + free over EUR 75`, async () => {
        const out = await ask(msg, kb, FASHION);
        console.log(`FASHION ${kbName} "${msg}" =>`, out.responseText);
        expect(out.responseText).toMatch(/4\.95/);
        expect(out.responseText).toMatch(/75/);
        expect(out.responseText).not.toMatch(/free shipping is listed in europe/i);
        expectNoUnconditionalFree(out.responseText);
      });
    }
  }
});

describe('brain180 electronics USD: charge + threshold, chip and typed', () => {
  for (const [kbName, kb] of [['split lines', ELECTRONICS_KB], ['compact line', ELECTRONICS_KB2]] as const) {
    for (const msg of ['Do you ship to the US?', 'How much is shipping?', 'Is shipping free?', 'shipping cost?']) {
      it(`${kbName}: "${msg}" -> USD 6.99 + free over USD 100`, async () => {
        const out = await ask(msg, kb, ELECTRONICS);
        console.log(`ELEC ${kbName} "${msg}" =>`, out.responseText);
        expect(out.responseText).toMatch(/6\.99/);
        expect(out.responseText).toMatch(/100/);
        expect(out.responseText).not.toMatch(/free shipping is listed in (the )?us/i);
        expectNoUnconditionalFree(out.responseText);
      });
    }
  }
});

describe('brain180 furniture GBP: delivery charge + time, London scope', () => {
  for (const [kbName, kb] of [['split lines', FURNITURE_KB], ['compact line', FURNITURE_KB2]] as const) {
    for (const msg of ['How long does delivery take?', 'How much is delivery?', 'Delivery time?', 'delivery cost?']) {
      it(`${kbName}: "${msg}" -> GBP 29 + 7-10 working days`, async () => {
        const out = await ask(msg, kb, FURNITURE);
        console.log(`FURN ${kbName} "${msg}" =>`, out.responseText);
        expect(out.responseText).toMatch(/29/);
        expect(out.responseText).toMatch(/7\s*-\s*10/);
        expect(out.responseText).not.toMatch(/not listed/i);
        expect(out.responseText).not.toMatch(/\bfree\b/i);
      });
    }
    it(`${kbName}: "Do you deliver to London?" -> yes + GBP 29 + 7-10`, async () => {
      const out = await ask('Do you deliver to London?', kb, FURNITURE);
      console.log(`FURN ${kbName} London =>`, out.responseText);
      expect(out.responseText).toMatch(/london/i);
      expect(out.responseText).toMatch(/29/);
      expect(out.responseText).toMatch(/7\s*-\s*10/);
      expect(out.responseText).not.toMatch(/don't have delivery to london|not listed/i);
    });
  }
});

describe('brain180 WagBreeze asal free + SaaS honest', () => {
  for (const msg of ['Do you ship to Australia?', 'How much is shipping?', 'Is shipping free?']) {
    it(`wagbreeze "${msg}" -> free, no charge`, async () => {
      const out = await ask(msg, WAGBREEZE_KB, STORE);
      console.log(`WAG "${msg}" =>`, out.responseText);
      expect(out.responseText).toMatch(/free/i);
      expect(out.responseText).not.toMatch(/4\.95|6\.99|GBP 29/);
    });
  }
  for (const msg of ['Do you ship to Europe?', 'How much is shipping?']) {
    it(`saas "${msg}" -> honest, no invented shipping`, async () => {
      const out = await ask(msg, SAAS_KB, SAAS);
      console.log(`SAAS "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(/free shipping|shipping is free/i);
      expect(out.responseText).not.toMatch(/EUR|USD 6\.99|GBP/);
    });
  }
});
