import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain partials 2026-12-31 01:53 live probe (aa53923), PARTIAL 6:
 * consultant booking context loss (saas-api booking test),
 * Arabic support half dropped, privacy storage/consent evaded,
 * furniture assembly price dump, competitor own prices withheld,
 * fashion exchange how/days dropped. Class fixes, generic.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 429.00\nVariant: 6-seater | Price: GBP 429.00 | Availability: In stock',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 45.00\nVariant: Default | Price: GBP 45.00 | Availability: In stock',
  '[Oak Bookshelf] Product: Oak Bookshelf\nPrice: GBP 179.00\nVariant: Default | Price: GBP 179.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FASH = [
  '[DEMO Modehaus Test Fashion Store] Fashion clothing, prices in euros, shipping within Europe.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Delivery takes 3-5 business days within the European Union.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });

describe('brain-partials-0232 competitor: own prices stated, competitor not invented', () => {
  it('exact live RU Chatbase comparison', async () => {
    const o = await B('Chatbase se aap behtar kaise hain? Dono ki price comparison batao');
    console.log('COMPETITOR =>', o.responseText);
    expect(o.responseText).toMatch(/\$0/);
    expect(o.responseText).toMatch(/\$29/);
    expect(o.responseText).toMatch(/\$99/);
    expect(o.responseText).not.toMatch(/dono comparison ki price/i);
    expect(o.responseText).not.toMatch(/Ye cheez yahan listed nahi/i);
  });
  it('EN neighbour: compare prices with Intercom', async () => {
    const o = await B('Compare your prices with Intercom, which is better?');
    expect(o.responseText).toMatch(/\$29/);
    expect(o.responseText).not.toMatch(/intercom[^.]*\$\d/i);
  });
});

describe('brain-partials-0232 arabic: support half answered in Arabic', () => {
  it('exact live Arabic pricing + support', async () => {
    const o = await B('ما هي أسعار خططكم؟ وهل تدعمون اللغة العربية؟');
    console.log('ARABIC =>', o.responseText);
    expect(o.responseText).toMatch(/\$29|\$49/);
    expect(o.responseText).toMatch(/العربية مدعومة|تدعم|26 لغة/);
  });
});

describe('brain-partials-0232 privacy: storage + tracking consent/opt-out named', () => {
  it('exact live RU storage + bina consent tracking', async () => {
    const o = await B('Mera data kahan store hota hai, aur kya aap visitor tracking bina consent ke karte hain?');
    console.log('PRIVACY =>', o.responseText);
    expect(o.responseText).toMatch(/Vercel|Render|Neon/i);
    expect(o.responseText).toMatch(/Do Not Track|opt[- ]?out|aggregate/i);
    expect(o.responseText).not.toMatch(/bina consent yahan listed nahi/i);
  });
});

describe('brain-partials-0232 assembly: no unrelated product price dump', () => {
  it('exact live RU oak table assembly', async () => {
    const o = await ask('Oak table ki assembly included hai ya alag charges hain?', FURN,
      { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' });
    console.log('ASSEMBLY =>', o.responseText);
    expect(o.responseText).toContain('49');
    expect(o.responseText).not.toMatch(/349|429|179/);
    expect(o.responseText).not.toMatch(/Table Lamp/i);
  });
  it('guard compound: price + assembly both answered, oak once', async () => {
    const o = await ask('Oak table ki price kya hai aur assembly charge kitna hai?', FURN,
      { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' });
    console.log('ASSEMBLY+PRICE =>', o.responseText);
    expect(o.responseText).toContain('49');
    expect((o.responseText.match(/349/g) || []).length).toBeLessThanOrEqual(2); // bound price + maths sum, never a dump
    expect(o.responseText).not.toMatch(/429|179/);
  });
});

describe('brain-partials-0232 exchange: how + days from own record', () => {
  it('exact live RU denim jacket size exchange', async () => {
    const o = await ask('Denim jacket ka size ghalat aa gaya hai, exchange kaise hoga aur kitne din lagenge?', FASH,
      { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion' });
    console.log('EXCHANGE =>', o.responseText);
    expect(o.responseText).toContain('30');
    expect(o.responseText).toMatch(/free return label/i);
    expect(o.responseText).toMatch(/unworn|tags/i);
    expect(o.responseText).not.toMatch(/extra charge lagega ya nahi, ye tafseel/i);
  });
  it('EN neighbour: how does exchange work, how long', async () => {
    const o = await ask('The jacket size is wrong, how does an exchange work and how long will it take?', FASH,
      { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion' });
    expect(o.responseText).toContain('30');
    expect(o.responseText).toMatch(/free return label/i);
  });
});
