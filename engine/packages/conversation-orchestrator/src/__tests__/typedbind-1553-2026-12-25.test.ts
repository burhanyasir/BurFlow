import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * TypedBind 1553 (live PR #226 d144741, probe 15:56 PKT 2026-12-25):
 * 1. Consultant: Roman Urdu generic charges/fees/mashwara asks canned-
 *    decline although Strategy Consultation USD 150 typed record is
 *    listed. Generic price-word + service-noun class must bind.
 * 2. Electronics: "laptop ki price" binds Laptop Stand (substring
 *    neighbour) although no laptop is listed. Head-noun mismatch ->
 *    honest decline/clarify, never nearest substring product.
 * 3. Electronics: "keyboard aur mouse dono ka total?" hits the
 *    widget keyboard-accessibility decline (false "keyboard"
 *    trigger) and misses the compound two-product total. Demo data
 *    has NO mouse listed, so: Mechanical Keyboard USD 119.99 +
 *    mouse not listed, no invented total.
 */
const ELECTRONICS_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones
Price: USD 149.99
Variant: Black | Price: USD 149.99 | Availability: In stock

[Bluetooth Speaker] Product: Bluetooth Speaker
Price: USD 49.99
Variant: Default | Price: USD 49.99 | Availability: In stock

[Smart Speaker] Product: Smart Speaker
Price: USD 79.99
Variant: Default | Price: USD 79.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock
Variant: 3-Pack | Price: USD 29.99 | Availability: In stock

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const CONSULTANT_KB = `[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant, written summary included.

[Discovery Call] Service: Discovery Call
Price: USD 0.00
Details: Free 30 minute introductory call to understand your goals, no obligation.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels with a written action plan, delivered in 7 days.

[Operations Review] Service: Operations Review
Price: USD 899.00
Details: Two week review of business operations and processes with recommendations.

[Monthly Advisory] Service: Monthly Advisory
Price: USD 1200.00
Details: Four consultation hours per month plus email support, billed monthly.

[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.`;
const liveShape = (kb: string, label: string) =>
  `[${label}] ` + kb.split('\n').filter((l) => l.trim()).join('\n');
const ELECTRONICS_LIVE = liveShape(ELECTRONICS_KB, 'demo-store-catalogue.txt');
const CONSULTANT_LIVE = liveShape(CONSULTANT_KB, 'demo-catalogue.txt');
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('typedbind1553 defect1: consultant generic charges/fees/mashwara binds service record', () => {
  for (const msg of [
    'consultation charges kya hain?',
    'startup ke liye mashwara chahiye, fees kitni hai?',
    'consultation ka kharcha kitna hai?',
    'mashware ka rate kya hai?',
    'What are your consultation charges?',
    'How much is a strategy consultation?',
    'consultation price?',
  ]) {
    it(`"${msg}" -> USD 150 Strategy Consultation, no canned decline`, async () => {
      const out = await ask(msg, CONSULTANT_LIVE, CONSULTANT);
      console.log(`TB1 "${msg}" =>`, out.responseText);
      expect(out.responseText).toMatch(/150/);
      expect(out.responseText).not.toMatch(/499|899|1200/);
      expect(out.responseText).not.toMatch(/listed nahi|not listed|don't have/i);
    });
  }
});

describe('typedbind1553 defect2: head-noun mismatch never binds substring neighbour', () => {
  it('"laptop ki price kya hai?" -> honest, no Laptop Stand 39.99 as laptop price', async () => {
    const out = await ask('laptop ki price kya hai?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB2 laptop =>', out.responseText);
    expect(out.responseText).not.toMatch(/39\.99/);
    expect(out.responseText).toMatch(/listed nahi|not listed|don't have|nahi hai|clarify|stand/i);
  });
  it('"What is the price of a laptop?" -> honest, no 39.99', async () => {
    const out = await ask('What is the price of a laptop?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB2 laptop en =>', out.responseText);
    expect(out.responseText).not.toMatch(/39\.99/);
  });
  it('neighbour "stand ki price kya hai?" -> Laptop Stand 39.99 sahi bind', async () => {
    const out = await ask('stand ki price kya hai?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB2 stand =>', out.responseText);
    expect(out.responseText).toMatch(/39\.99/);
  });
  it('neighbour "laptop stand ki price?" -> 39.99', async () => {
    const out = await ask('laptop stand ki price?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB2 laptop stand =>', out.responseText);
    expect(out.responseText).toMatch(/39\.99/);
  });
});

describe('typedbind1553 defect3: keyboard+mouse compound total, no a11y false trigger', () => {
  it('"keyboard aur mouse dono ka total?" -> keyboard 119.99 + mouse not listed, no a11y decline', async () => {
    const out = await ask('keyboard aur mouse dono ka total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB3 total =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/mouse/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi hai/i);
    expect(out.responseText).not.toMatch(/accessib|screen reader|tab key/i);
  });
  it('"keyboard aur speaker dono ka total?" -> dono listed, asal total', async () => {
    const out = await ask('keyboard aur speaker dono ka total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB3 kb+speaker =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    // two speakers listed (49.99/79.99): clarify ya dono prices, invented single total nahi
    expect(out.responseText).toMatch(/49\.99|79\.99|169\.98|199\.98/);
    expect(out.responseText).not.toMatch(/accessib|screen reader/i);
  });
  it('neighbour "keyboard price?" -> 119.99', async () => {
    const out = await ask('keyboard price?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB3 kb price =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).not.toMatch(/accessib|screen reader/i);
  });
  it('asal a11y "widget keyboard se chal sakta hai?" -> a11y jawab/decline, product price nahi', async () => {
    const out = await ask('widget keyboard se chal sakta hai?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TB3 a11y =>', out.responseText);
    expect(out.responseText).not.toMatch(/119\.99/);
  });
});

describe('typedbind1553 unseen paraphrases + neighbours', () => {
  it('"mashwara lene ka kharcha?" -> 150', async () => {
    const out = await ask('mashwara lene ka kharcha?', CONSULTANT_LIVE, CONSULTANT);
    console.log('TBX mashwara kharcha =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
  });
  it('"advice fees kya hain?" -> 150', async () => {
    const out = await ask('advice fees kya hain?', CONSULTANT_LIVE, CONSULTANT);
    console.log('TBX advice fees =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
  });
  it('"pehli consultation free hai?" -> 150 ko free nahi kehta', async () => {
    const out = await ask('pehli consultation free hai?', CONSULTANT_LIVE, CONSULTANT);
    console.log('TBX pehli free =>', out.responseText);
    expect(out.responseText).not.toMatch(/150[^.]*free|free[^.]*150/i);
  });
  it('"2 laptop ka total?" -> stand total nahi', async () => {
    const out = await ask('2 laptop ka total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX 2 laptop =>', out.responseText);
    expect(out.responseText).not.toMatch(/79\.98/);
  });
  it('"laptop aur keyboard dono ka total?" -> keyboard + laptop not listed', async () => {
    const out = await ask('laptop aur keyboard dono ka total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX laptop+kb =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/laptop[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/159\.98/);
  });
  it('"mouse ki price?" -> honest, keyboard price nahi', async () => {
    const out = await ask('mouse ki price?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX mouse price =>', out.responseText);
    expect(out.responseText).not.toMatch(/119\.99|39\.99/);
  });
  it('"stand aur keyboard dono ka total?" -> 159.98', async () => {
    const out = await ask('stand aur keyboard dono ka total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX stand+kb =>', out.responseText);
    expect(out.responseText).toMatch(/159\.98/);
  });
  it('EN "keyboard and mouse total?" -> partial honest EN', async () => {
    const out = await ask('keyboard and mouse total?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX kb+mouse EN =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/mouse is not listed/i);
  });
  it('"can I use the widget with a keyboard?" -> a11y, no product price', async () => {
    const out = await ask('can I use the widget with a keyboard?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX widget kb EN =>', out.responseText);
    expect(out.responseText).not.toMatch(/119\.99/);
    expect(out.responseText).toMatch(/keyboard/i);
  });
  it('"mechanical keyboard price?" -> 119.99', async () => {
    const out = await ask('mechanical keyboard price?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('TBX mech kb =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
  });
});
