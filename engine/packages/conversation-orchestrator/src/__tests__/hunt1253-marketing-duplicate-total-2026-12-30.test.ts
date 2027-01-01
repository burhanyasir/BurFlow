import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1253 (2026-12-30): live PR #246 typed "3 vest ka total"
 * answered the correct A$159.90 beside a second option
 * A$184.90 plus a clarifier, because the KB carries a duplicate
 * record of the same product under a marketing qualifier
 * ("Sale Dog Cooling Vest" A$84.95 — the compare-at amount)
 * next to the plain record (single A$59.95, 2-pack A$99.95).
 * Hunt1853 dropped a lone stale duplicate only when the
 * canonical price repeated across records; the live pool holds
 * one plain record, so the stale duplicate survived as a
 * "second product" in every ambiguity composer (quantity
 * options, price list, basket ambiguity note — pack+single
 * appended a Sale total of A$254.85 beside A$159.90).
 * Class rule: titles differing only by marketing qualifiers
 * (sale/shop/new/...) are one product recorded twice, never
 * two options — the cheapest listed single stands. A
 * distinguishing term (Premium, with Filter, Harness) or a
 * species swap (Cat vs Dog fountain) stays a real ambiguity,
 * and naming the qualifier ("sale vest") binds the cheapest
 * single too (currency0832 superseded the own-record guard:
 * text quoted A$84.95 beside a A$59.95 card).
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const LIVE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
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

describe('hunt1253: marketing-qualifier duplicate is one product', () => {
  it('live exact RU: 3 vest ka total kitna hoga?', async () => {
    const out = await ask('3 vest ka total kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('EN: how much for 3 cooling vests in total?', async () => {
    const out = await ask('how much for 3 cooling vests in total?');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('2 vest: identical pack total is not an options list', async () => {
    const out = await ask('2 vest ka total kitna hoga?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('5 vest total uses the plain single only', async () => {
    const out = await ask('5 vest ka total?');
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).not.toMatch(/284\.85|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('price ask RU+EN quotes the plain single, no list', async () => {
    for (const q of ['vest ki price kitni hai?', 'how much is the cooling vest?']) {
      const out = await ask(q);
      expect(out.responseText, q).toMatch(/59\.95/);
      expect(out.responseText, q).not.toMatch(/84\.95/);
      expect(out.responseText, q).not.toMatch(CLARIFIER);
    }
  });
  it('pack+single basket carries no duplicate-record note total', async () => {
    const out = await ask('aik 2-pack aur aik vest ka total kitna hoga?');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/254\.85|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('shop-title plain record beside sale duplicate resolves the same', async () => {
    const kb = [
      rec('Shop the Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 84.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('3 vest ka total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('new-qualifier duplicate resolves the same', async () => {
    const kb = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('New Dog Cooling Vest', 'AUD 84.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('3 vest ka total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('generic tenant: sale duplicate kurta never totals beside plain', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
      rec('Sale Cotton Kurta', 'PKR 3999'),
      rec('Cotton Kurta 2-Pack', 'PKR 5499'),
    ].join('\n\n');
    const out = await ask('3 cotton kurta ka total kitna hoga?', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/8498/);
    expect(out.responseText).not.toMatch(/11997|3999/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('stale duplicate with its own dearer pack variant still totals plain', async () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95',
      '[Sale Dog Cooling Vest] Product: Sale Dog Cooling Vest\nPrice: AUD 84.95 - AUD 119.90\nVariant: M / Single | Price: AUD 84.95\nVariant: M / 2-Pack | Price: AUD 119.90',
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('3 vest ka total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|204\.85|84\.95|119\.90/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('three duplicate records collapse to the one offer', async () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95',
      rec('Shop the Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 84.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('3 vest ka total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/184\.90|84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
  it('sale record cheaper than plain: cheapest single stands', async () => {
    const kb = [
      rec('Dog Cooling Vest', 'AUD 59.95'),
      rec('Sale Dog Cooling Vest', 'AUD 49.95'),
      rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
    ].join('\n\n');
    const out = await ask('3 vest ka total kitna hoga?', kb);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/149\.85/);
    expect(out.responseText).not.toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
});

describe('hunt1253 guards: real ambiguity and named records stand', () => {
  it('premium variant stays an options list', async () => {
    const kb = [rec('Cotton Kurta', 'PKR 2999'), rec('Premium Cotton Kurta', 'PKR 3999')]
      .join('\n\n');
    const out = await ask('kurta ki price kitni hai?', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/2999/);
    expect(out.responseText).toMatch(/3999/);
    expect(out.responseText).toMatch(CLARIFIER);
  });
  it('species swap stays an options list', async () => {
    const kb = [rec('Cat Water Fountain', 'AUD 49.95'), rec('Dog Water Fountain', 'AUD 59.95')]
      .join('\n\n');
    const out = await ask('fountain ki price kitni hai?', kb);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(CLARIFIER);
  });
  it('distinct head products stay an options list', async () => {
    const kb = [rec('Cat Window Hammock', 'AUD 44.95'), rec('Dog Car Hammock', 'AUD 79.95')]
      .join('\n\n');
    const out = await ask('hammock kitne ka hai?', kb);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(CLARIFIER);
  });
  it('naming the qualifier binds the cheapest single (currency0832)', async () => {
    const out = await ask('sale vest ki price kitni hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('lone sale record stands at its listed price', async () => {
    const out = await ask('vest ki price kitni hai?', rec('Sale Dog Cooling Vest', 'AUD 84.95'));
    expect(out.responseText).toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(CLARIFIER);
  });
});
