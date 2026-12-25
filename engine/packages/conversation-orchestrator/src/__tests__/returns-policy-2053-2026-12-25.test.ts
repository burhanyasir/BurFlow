import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Live probe 2026-12-25 20:53 PKT (PR #228 6e901b7), returns/
// faulty policy completeness class:
// (1) ELEC "product kharab nikle to return ya replacement
//     kaise hoga?" -> blanket "refund ya replacement ki
//     tafseel listed nahi hai" although KB lists 30-day
//     returns for a full refund + 2-year warranty. Only
//     replacement specifically is absent.
// (2) FASH "dress pasand na aaye to return policy kya hai,
//     kitne din mein wapas kar sakta hoon?" -> wrong-size
//     exchange sentence only; free return label (EU) +
//     unworn/tags condition facets dropped, return-vs-
//     exchange distinction not addressed.
// Typed returns-policy record quoted whole (window, refund/
// exchange/replacement, label, conditions); absent
// sub-facet honest; never invent a window/policy.

const ELEC = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const FASH = `[DEMO Modehaus Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Summer Dress] Product: Summer Dress
Price: EUR 59.95
Variant: M | Price: EUR 59.95 | Availability: In stock

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
// No returns/faulty/warranty policy at all.
const NOPOLICY = `[DEMO Plain Test Store] DEMO test store. Prices in US dollars.

[Desk Lamp] Product: Desk Lamp
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Shipping policy] Shipping costs USD 4.99 flat per order. Delivery takes 3-5 business days.`;
// Warranty only, no return/refund/replacement window.
const WARONLY = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.`;

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, profile: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb), businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const E = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const F = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
const P = { companyName: 'DEMO Plain', businessType: 'electronics', industry: 'E-commerce' };

describe('returns 2053 (1): faulty ask, listed return/refund + warranty', () => {
  it('exact live ELEC Roman Urdu: 30-day refund + warranty, replacement honest only', async () => {
    const a = await ask('product kharab nikle to return ya replacement kaise hoga?', ELEC, E);
    expect(a).toContain('30');
    expect(a).toMatch(/refund/i);
    expect(a).toMatch(/2-year|2 saal|warranty/i);
    expect(a).toMatch(/replacement[^.]{0,80}listed nahi|listed nahi[^.]{0,80}replacement/i);
    expect(a).not.toMatch(/refund ya replacement ki tafseel[^.]{0,40}listed nahi/i);
  });
  it('EN faulty: listed return/refund + warranty, replacement not listed', async () => {
    const a = await ask('If the product turns out faulty, how does return or replacement work?', ELEC, E);
    expect(a).toContain('30');
    expect(a).toMatch(/refund/i);
    expect(a).toMatch(/replacement[^.]{0,80}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,80}replacement/i);
  });
  it('Roman Urdu defective paraphrase: refund window given, no blanket decline', async () => {
    const a = await ask('headphones kharab nikle to paisay wapis milenge ya naya milega?', ELEC, E);
    expect(a).toContain('30');
    expect(a).toMatch(/refund|paisay wapis/i);
    expect(a).not.toMatch(/tafseel yahan listed nahi/i);
  });
  it('EN return window ask: 30 days full refund quoted', async () => {
    const a = await ask('How many days do I have to return an item for a refund?', ELEC, E);
    expect(a).toContain('30');
    expect(a).toMatch(/refund/i);
    expect(a).not.toMatch(/not listed/i);
  });
});

describe('returns 2053 (2): fashion return ask, whole exchange record', () => {
  it('exact live FASH Roman Urdu: exchange + label + condition + return/refund honest', async () => {
    const a = await ask('dress pasand na aaye to return policy kya hai, kitne din mein wapas kar sakta hoon?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/exchange/i);
    expect(a).toMatch(/return label/i);
    expect(a).toMatch(/unworn|tags/i);
    expect(a).toMatch(/(return|refund)[^.]{0,100}listed nahi|listed nahi[^.]{0,100}(return|refund)/i);
  });
  it('EN fashion return policy: whole record + refund not listed', async () => {
    const a = await ask('What is your return policy if I do not like the dress, how many days do I have?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/return label/i);
    expect(a).toMatch(/unworn|tags/i);
    expect(a).toMatch(/(return|refund)[^.]{0,100}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,100}(return|refund)/i);
  });
  it('exchange-only neighbour: whole record, no refund honest needed', async () => {
    const a = await ask('size exchange kitne din mein ho jata hai, label milega?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/return label/i);
  });
});

describe('returns 2053 honest tenants: nothing invented', () => {
  it('no-policy tenant Roman Urdu faulty: honest, zero invented window', async () => {
    const a = await ask('product kharab nikle to return ya replacement kaise hoga?', NOPOLICY, P);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/\b(7|14|30|60|90)\s*(din|days)/i);
    expect(a).not.toMatch(/full refund|refund mil/i);
  });
  it('no-policy tenant EN return: honest, zero invented window', async () => {
    const a = await ask('What is your return policy, how many days do I have to return it?', NOPOLICY, P);
    expect(a).toMatch(/not listed|listed nahi/i);
    expect(a).not.toMatch(/\b(7|14|30|60|90)\s*(din|days)/i);
  });
  it('warranty-only tenant faulty: warranty given, return/replacement honest, no window', async () => {
    const a = await ask('product kharab nikle to return ya replacement kaise hoga?', WARONLY, E);
    expect(a).toMatch(/2-year|2 saal|warranty/i);
    expect(a).toMatch(/(return|replacement|refund)[^.]{0,100}listed nahi|listed nahi[^.]{0,100}(return|replacement|refund)/i);
    expect(a).not.toMatch(/\b30\s*(din|days)/i);
  });
  it('EN faulty invents no photo/order-number process', async () => {
    const a = await ask('If the product turns out faulty, how does return or replacement work?', ELEC, E);
    expect(a).not.toMatch(/photo|order number/i);
  });
  it('chip parity: Can I exchange a size? whole record', async () => {
    const a = await ask('Can I exchange a size?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/return label/i);
    expect(a).toMatch(/unworn|tags/i);
  });
  it('neighbour WagBreeze faulty route unchanged: photo refund/replacement', async () => {
    const wag = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95',
      '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
    ].join('\n\n');
    const a = await ask('vest kharab nikle to refund ya replacement milega?', wag,
      { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' });
    expect(a).toMatch(/photo/i);
    expect(a).toMatch(/refund ya replacement|refund or replacement/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('neighbour warranty ask ELEC still plain warranty', async () => {
    const a = await ask('laptop par warranty kitni milti hai aur kya cover hota hai?', ELEC, E);
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).toMatch(/manufacturing|defect/i);
  });
});
