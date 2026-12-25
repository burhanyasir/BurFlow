import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion, parseRequestedQuantity } from '../advanced-sales';

// Live probe 2026-12-25 (PR #228 6e901b7), capacity-vs-quantity
// + trade-in class:
// (a) FURN "sofa kitne logon ke baithne ke liye hai, 3 seater
//     hai ya 2?" -> "Teen Fabric Sofa ka total £2397.00 hoga
//     (3 × £799.00)" — capacity parsed as purchase quantity.
// (b) FURN "dining table kitne logon ke liye hai aur price
//     kya hai?" -> generic decline (capacity facet + price).
// (c) FURN "kya purana sofa exchange ho sakta hai naye ke
//     saath?" -> garbled honest + unasked £799 (trade-in ask
//     bound to wrong-size exchange / named price).
// Neighbour keep: REST "table booking ke liye kitne log
// maximum aa sakte hain ek table par?" -> honest not-listed.
// Typed class, core/generic: capacity/seats is an attribute
// facet — answer from the listed capacity record (variant /
// seats / serves line) if present, else facet-named honest;
// capacity numbers NEVER quantity maths. Trade-in/old-item
// exchange is its own facet — honest not-listed unless a
// trade-in record is listed, no garble, no unasked price.

const FURNITURE = [
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00',
  '[CasaLiving Delivery] Furniture delivery costs GBP 29 and takes 7-10 days. Assembly service is available for GBP 49 per item.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n');
const FURNITURE_CAPACITY_LISTED = FURNITURE.replace(
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nDetails: Seats 6 people comfortably.');
const FURNITURE_TRADEIN_LISTED = FURNITURE
  + '\n[Trade-in] We accept your old sofa as trade-in and give GBP 100 credit towards a new one.';
const FURNITURE_NO_VARIANT = FURNITURE.replace(
  '\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock', '');
const RESTAURANT = [
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Booking policy] Table bookings can be requested through this chat. Please give 24 hours notice to cancel.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Minimum order for delivery is EUR 15.',
].join('\n\n');
const RESTAURANT_CAPACITY_LISTED = RESTAURANT.replace(
  'Table bookings can be requested through this chat.',
  'Each table seats up to 8 people. Table bookings can be requested through this chat.');
const WAG = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95\nVariant: Single | Price: A$59.95\nVariant: 2-Pack | Price: A$99.95',
  '[Shipping policy] Free shipping Australia-wide. Wrong-size exchange within 30 days.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company = 'CasaLiving', type = 'furniture') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType: type, industry: 'E-commerce', domain: 'example.com' },
  } as any);
  return out.responseText as string;
}
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('capacity 1953 (a): seats attribute, never quantity maths', () => {
  it('exact live FURN: 3-seater answered, no £2397 total', async () => {
    const a = await ask('sofa kitne logon ke baithne ke liye hai, 3 seater hai ya 2?', FURNITURE);
    expect(a).toMatch(/3[- ]seater|3 log|teen log/i);
    expect(a).not.toContain('2397');
    expect(a).not.toMatch(/total/i);
  });
  it('EN capacity: how many people does the sofa seat', async () => {
    const a = await ask('How many people does the sofa seat, is it a 3 seater or 2?', FURNITURE);
    expect(a).toMatch(/3[- ]seater/i);
    expect(a).not.toContain('2397');
    expect(a).not.toMatch(/total/i);
  });
  it('capacity numbers never parse as purchase quantity (unit)', () => {
    expect(parseRequestedQuantity('sofa kitne logon ke baithne ke liye hai, 3 seater hai ya 2?')).toBeNull();
    expect(parseRequestedQuantity('is the sofa a 3 seater or 2 seater?')).toBeNull();
    expect(parseRequestedQuantity('dining table kitne logon ke liye hai?')).toBeNull();
    expect(parseRequestedQuantity('table booking ke liye kitne log maximum aa sakte hain ek table par?')).toBeNull();
    expect(parseRequestedQuantity('how many people can sit at one table?')).toBeNull();
  });
  it('no capacity record: facet-named honest, no total, no invented seats', async () => {
    const a = await ask('sofa kitne logon ke baithne ke liye hai?', FURNITURE_NO_VARIANT);
    expect(a).toMatch(/capacity|seater|baithne|logon/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/total/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('completion unit: quantity-total answer replaced by capacity record', () => {
    const c = compoundTwoQuestionCompletion(
      'sofa kitne logon ke baithne ke liye hai, 3 seater hai ya 2?', FURNITURE,
      'roman-urdu', 'Teen Fabric Sofa ka total £2397.00 hoga (3 × £799.00).');
    expect(seg(c)).toMatch(/3[- ]seater/i);
    expect(c?.replace || '').not.toContain('2397');
  });
});

describe('capacity 1953 (b): capacity + price compound', () => {
  it('exact earlier FURN: dining capacity honest AND price £349', async () => {
    const a = await ask('dining table kitne logon ke liye hai aur price kya hai?', FURNITURE);
    expect(a).toContain('349');
    expect(a).toMatch(/capacity|logon|seats?/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('listed dining capacity: seats 6 + price, no honest contradiction', async () => {
    const a = await ask('dining table kitne logon ke liye hai aur price kya hai?', FURNITURE_CAPACITY_LISTED);
    expect(a).toMatch(/\b6\b/);
    expect(a).toContain('349');
    expect(a).not.toMatch(/capacity[^.]{0,60}listed nahi|listed nahi[^.]{0,60}capacity/i);
  });
  it('EN compound: dining seats honest + price', async () => {
    const a = await ask('How many people does the dining table seat and what is the price?', FURNITURE);
    expect(a).toContain('349');
    expect(a).toMatch(/capacity|seats?/i);
    expect(a).toMatch(/not listed|not in the listed/i);
  });
  it('sofa capacity + price compound: 3-seater and £799, no total', async () => {
    const a = await ask('sofa kitne logon ke liye hai aur price kya hai?', FURNITURE);
    expect(a).toMatch(/3[- ]seater|3 log/i);
    expect(a).toContain('799');
    expect(a).not.toContain('2397');
  });
});

describe('trade-in 1953 (c): old-item exchange facet', () => {
  it('exact live FURN: trade-in honest, no garble, no unasked £799', async () => {
    const a = await ask('kya purana sofa exchange ho sakta hai naye ke saath?', FURNITURE);
    expect(a).toMatch(/trade[- ]?in|purana/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toContain('799');
    expect(a).not.toMatch(/naye shamil|naye alag se/i);
  });
  it('EN trade-in: honest not listed, no price', async () => {
    const a = await ask('Can I trade in my old sofa for a new one?', FURNITURE);
    expect(a).toMatch(/trade[- ]?in/i);
    expect(a).toMatch(/not listed|not in the listed/i);
    expect(a).not.toContain('799');
  });
  it('listed trade-in record quoted, no honest contradiction', async () => {
    const a = await ask('kya purana sofa exchange ho sakta hai naye ke saath?', FURNITURE_TRADEIN_LISTED);
    expect(a).toContain('100');
    expect(a).toMatch(/trade[- ]?in/i);
    expect(a).not.toMatch(/trade[- ]?in[^.]{0,60}listed nahi|listed nahi[^.]{0,60}trade[- ]?in/i);
  });
  it('generic old-item exchange on another tenant: honest, no price', async () => {
    const a = await ask('kya purana vest exchange ho sakta hai naye ke saath?', WAG, 'WagBreeze', 'pet');
    expect(a).toMatch(/trade[- ]?in|purana/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toContain('59.95');
  });
  it('completion unit: garbled exchange answer replaced by trade-in honest', () => {
    const c = compoundTwoQuestionCompletion(
      'kya purana sofa exchange ho sakta hai naye ke saath?', FURNITURE,
      'roman-urdu', 'Naye shamil hai ya nahi, naye alag se listed nahi hai. Fabric Sofa £799.00 hai.');
    expect(seg(c)).toMatch(/trade[- ]?in|purana/i);
    expect(c?.replace || '').not.toContain('799');
  });
  it('neighbour wrong-size exchange untouched: 30 days, no trade-in honest', async () => {
    const a = await ask('size exchange kitne din mein ho jata hai?', FURNITURE);
    expect(a).toContain('30');
    expect(a).not.toMatch(/trade[- ]?in/i);
  });
});

describe('capacity 1953 neighbours', () => {
  it('REST neighbour keep: table max people honest not-listed', async () => {
    const a = await ask('table booking ke liye kitne log maximum aa sakte hain ek table par?',
      RESTAURANT, 'Bella', 'restaurant');
    expect(a).toMatch(/capacity|log|table/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/total/i);
  });
  it('REST listed table capacity quoted: seats up to 8', async () => {
    const a = await ask('table booking ke liye kitne log maximum aa sakte hain ek table par?',
      RESTAURANT_CAPACITY_LISTED, 'Bella', 'restaurant');
    expect(a).toMatch(/\b8\b/);
    expect(a).not.toMatch(/capacity[^.]{0,60}listed nahi|listed nahi[^.]{0,60}capacity/i);
  });
  it('genuine quantity total untouched: 3 sofa ka total', async () => {
    const a = await ask('3 sofa ka total kitna hoga?', FURNITURE);
    expect(a).toContain('2397');
  });
  it('genuine pack neighbour untouched: vest 2-pack price', async () => {
    const a = await ask('vest 2-pack ki price kya hai?', WAG, 'WagBreeze', 'pet');
    expect(a).toContain('99.95');
  });
  it('plain sofa price untouched, no capacity lecture', async () => {
    const a = await ask('sofa ki price kya hai?', FURNITURE);
    expect(a).toContain('799');
    expect(a).not.toMatch(/capacity/i);
  });
  it('already-covered capacity answer: no duplicate segment', () => {
    const c = compoundTwoQuestionCompletion(
      'sofa kitne logon ke baithne ke liye hai, 3 seater hai ya 2?', FURNITURE,
      'roman-urdu', 'Fabric Sofa 3-seater listed hai, yani 3 logon ke baithne ke liye hai.');
    expect(seg(c)).not.toMatch(/3[- ]seater/i);
  });
});
