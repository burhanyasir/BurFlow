import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  analyzeFreeShipping,
  freeShippingSentence,
  shippingChargeOf,
} from '../advanced-sales';

// Brain1553 (decline-eval 14:53 PKT 2026-12-26 §3): a listed
// spec/shipping fact in an untested KB shape got a facet-named
// "not listed" decline — in-scope ask, fact IS published.
// (a) Battery substance evidence only accepted
//     "battery life up to 40 hours" / "40 hours ... battery"
//     (digit+space+hour); the shapes real store KBs write —
//     "40-hour battery", "40h battery", "up to 40 hours
//     playback" (no word battery) — all declined.
// (b) Conditional shipping "Free shipping over EUR 100,
//     otherwise EUR 6.95" dropped the EUR 6.95 charge (the
//     threshold guard swallowed the otherwise clause and the
//     charge shape needed is/costs/fee beside the shipping
//     word), repeated the threshold with a stray comma
//     ("EUR 100,."), and called the charge not listed.
// Class-generic fix, EN + Roman Urdu; honest decline stays
// when the fact is truly unpublished, and a sibling record's
// battery line never answers for the named product.

const elecKb = (spec: string) => [
  '[VoltEdge] VoltEdge — electronics store. Demo store, not a real shop.',
  `[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.95\nDetails: Bluetooth 5.3, ${spec}`,
  '[Laptop] Product: Laptop\nPrice: USD 899.95\nDetails: 14 inch display, 16GB RAM.',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Free shipping on orders over USD 100.',
].join('\n\n');

const FASH_KB = [
  '[Modehaus] Modehaus — European fashion store. Demo store, not a real shop.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Shipping policy] Free shipping over EUR 100, otherwise EUR 6.95. Delivery takes 3-5 working days.',
].join('\n\n');

const ELEC: any = { companyName: 'VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const FASH: any = { companyName: 'Modehaus', businessType: 'fashion', industry: 'E-commerce' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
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
  } as any).then((out: any) => out.responseText as string);
}

const BATTERY_SHAPES = [
  '40-hour battery.',
  '40h battery.',
  'up to 40 hours playback.',
  'battery life up to 40 hours per charge.',
  'battery: 40 hours.',
  '40 hours of talk time.',
  'playback time up to 40 hours.',
];

describe('brain1553 (a): listed battery spec shapes answer, EN + RU', () => {
  for (const spec of BATTERY_SHAPES) {
    it(`EN named ask, KB "${spec}" -> 40 quoted, no decline`, async () => {
      const a = await ask('How long does the headphones battery last?', elecKb(spec), ELEC);
      expect(a).toMatch(/40/);
      expect(a).not.toMatch(/not listed|not in the listed/i);
    });
    it(`RU named ask, KB "${spec}" -> 40 quoted, no decline`, async () => {
      const a = await ask('headphones ki battery kitne ghante chalti hai?', elecKb(spec), ELEC);
      expect(a).toMatch(/40/);
      expect(a).not.toMatch(/listed nahi|not listed/i);
    });
  }

  it('EN unnamed ask, "40-hour battery" -> answered', async () => {
    const a = await ask('How long does the battery last?', elecKb('40-hour battery.'), ELEC);
    expect(a).toMatch(/40/);
    expect(a).not.toMatch(/not listed|not in the listed/i);
  });
  it('RU unnamed ask, "40h battery" -> answered', async () => {
    const a = await ask('battery kitni chalti hai?', elecKb('40h battery.'), ELEC);
    expect(a).toMatch(/40/);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('EN unnamed ask, "up to 40 hours playback" -> answered', async () => {
    const a = await ask('How long does the battery last?', elecKb('up to 40 hours playback.'), ELEC);
    expect(a).toMatch(/40/);
    expect(a).not.toMatch(/not listed|not in the listed/i);
  });

  it('sibling guard: laptop ask never borrows headphones 40-hour line (EN)', async () => {
    const a = await ask('How long does the laptop battery last?', elecKb('40-hour battery.'), ELEC);
    expect(a).toMatch(/battery[^.]{0,90}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,90}battery/i);
    expect(a).not.toMatch(/\b40\b/);
  });
  it('sibling guard: laptop ask never borrows headphones playback line (RU)', async () => {
    const a = await ask('laptop ki battery kitne ghante chalti hai?', elecKb('up to 40 hours playback.'), ELEC);
    expect(a).toMatch(/battery[^.]{0,90}listed nahi|listed nahi[^.]{0,90}battery/i);
    expect(a).not.toMatch(/\b40\b/);
  });

  it('no battery published anywhere -> honest decline stays (EN)', async () => {
    const a = await ask('How long does the headphones battery last?', elecKb('Bluetooth 5.3 over-ear design.'), ELEC);
    expect(a).toMatch(/battery[^.]{0,90}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,90}battery/i);
  });
  it('no battery published anywhere -> honest decline stays (RU)', async () => {
    const a = await ask('headphones ki battery kitne ghante chalti hai?', elecKb('Bluetooth 5.3 over-ear design.'), ELEC);
    expect(a).toMatch(/battery[^.]{0,90}listed nahi|listed nahi[^.]{0,90}battery/i);
  });
  it('delivery-hours line is not battery substance', async () => {
    const kb = elecKb('Bluetooth 5.3 over-ear design.')
      .replace('Delivery takes', 'Delivery takes')
      + '\n\n[Delivery note] Orders ship within 24 hours, battery included in the box.';
    const a = await ask('How long does the headphones battery last?', kb, ELEC);
    expect(a).toMatch(/not listed|not in the listed/i);
    expect(a).not.toMatch(/\b24\s*(hours|-hour)\b/i);
  });
});

describe('brain1553 (b): conditional shipping charge shapes (unit)', () => {
  it('"Free shipping over EUR 100, otherwise EUR 6.95" -> charge 6.95', () => {
    expect(shippingChargeOf('Free shipping over EUR 100, otherwise EUR 6.95.')?.charge)
      .toMatch(/6\.95/);
    const fact = analyzeFreeShipping('Free shipping over EUR 100, otherwise EUR 6.95.');
    expect(fact.kind).toBe('conditional');
    expect(fact.charge).toMatch(/6\.95/);
    expect(fact.threshold).toBe('EUR 100');
  });
  it('"Free shipping over EUR 100, else EUR 6.95" -> charge 6.95', () => {
    expect(shippingChargeOf('Free shipping over EUR 100, else EUR 6.95.')?.charge)
      .toMatch(/6\.95/);
  });
  it('"EUR 6.95 for orders under EUR 100, free shipping over EUR 100" -> charge 6.95', () => {
    const kb = 'Shipping EUR 6.95 for orders under EUR 100, free shipping over EUR 100.';
    expect(shippingChargeOf(kb)?.charge).toMatch(/6\.95/);
    const fact = analyzeFreeShipping(kb);
    expect(fact.kind).toBe('conditional');
    expect(fact.charge).toMatch(/6\.95/);
    expect(fact.threshold).toMatch(/100/);
  });
  it('"orders below EUR 100 pay EUR 6.95 shipping" -> charge 6.95', () => {
    const kb = 'Free shipping over EUR 100; orders below EUR 100 pay EUR 6.95 shipping.';
    expect(shippingChargeOf(kb)?.charge).toMatch(/6\.95/);
  });
  it('charge-first control still works', () => {
    expect(shippingChargeOf('Shipping EUR 6.95, free over EUR 100.')?.charge).toMatch(/6\.95/);
  });
  it('threshold-only KB: no invented charge', () => {
    const fact = analyzeFreeShipping('Free shipping over EUR 100.');
    expect(fact.kind).toBe('conditional');
    expect(fact.charge).toBeUndefined();
    expect(fact.threshold).toBe('EUR 100');
    expect(freeShippingSentence(fact, 'en')).not.toMatch(/6\.95/);
  });
  it('threshold carries no stray comma in the composed sentence', () => {
    const fact = analyzeFreeShipping('Free shipping over EUR 100, otherwise EUR 6.95.');
    const en = freeShippingSentence(fact, 'en') || '';
    expect(en).toMatch(/6\.95/);
    expect(en).toMatch(/EUR 100/);
    expect(en).not.toMatch(/100,\./);
    const ru = freeShippingSentence(fact, 'roman-urdu') || '';
    expect(ru).toMatch(/6\.95/);
    expect(ru).not.toMatch(/100,\./);
  });
  it('product price beside free-shipping perk still not a charge (brain186 guard)', () => {
    expect(shippingChargeOf('Free shipping on the jacket, price is EUR 79.95.')).toBeUndefined();
    expect(shippingChargeOf('Denim Jacket EUR 79.95 Free shipping — no shipping charge.'))
      .toBeUndefined();
  });
});

describe('brain1553 (b): conditional shipping answers, EN + RU', () => {
  it('EN "What are the delivery charges?" -> EUR 6.95 + EUR 100 threshold, no stray comma, no not-listed', async () => {
    const a = await ask('What are the delivery charges?', FASH_KB, FASH);
    expect(a).toMatch(/6\.95/);
    expect(a).toMatch(/100/);
    expect(a).not.toMatch(/100,\./);
    expect(a).not.toMatch(/charge amount is not listed|not listed here/i);
  });
  it('RU "delivery charges kitne hain?" -> EUR 6.95 + EUR 100, no stray comma', async () => {
    const a = await ask('delivery charges kitne hain?', FASH_KB, FASH);
    expect(a).toMatch(/6\.95/);
    expect(a).toMatch(/100/);
    expect(a).not.toMatch(/100,\./);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('EN "how much is shipping?" -> EUR 6.95 + threshold', async () => {
    const a = await ask('how much is shipping?', FASH_KB, FASH);
    expect(a).toMatch(/6\.95/);
    expect(a).toMatch(/100/);
    expect(a).not.toMatch(/100,\./);
  });
  it('threshold-only KB charge ask stays honest (EN)', async () => {
    const kb = FASH_KB.replace(
      'Free shipping over EUR 100, otherwise EUR 6.95.',
      'Free shipping over EUR 100.',
    );
    const a = await ask('What are the delivery charges?', kb, FASH);
    expect(a).toMatch(/100/);
    expect(a).not.toMatch(/6\.95/);
    expect(a).not.toMatch(/100,\./);
  });
});
