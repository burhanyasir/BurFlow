import { describe, it, expect } from 'vitest';
import {
  replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
  sanitizeSuggestedOptions,
  normalizeSpelledNumbers,
} from '../tenant-grounding';
import { detectVisitorLanguage } from '../advanced-sales';

const KB = `[Cooling Vest]
Cooling Vest A$59.95. Dispatch usually 1-3 business days. Wrong-size exchange within 30 days, customer pays return postage. Free shipping Australia-wide.
[Cooling Mat]
Cooling Mat A$39.95.`;
const KB_NO_FREE = `[Cooling Vest]
Cooling Vest A$59.95. Shipping calculated at checkout. Exchange within 30 days, customer pays return postage.`;
const KB_5_OFF = `[Cooling Vest]
Cooling Vest A$59.95. Get 5% off the Cooling Vest with code SAVE5.`;

const declines = (reply: string, kb = KB) =>
  expect(replaceUngroundedPlatformSpeech(reply, kb)).toBe(OUT_OF_KNOWLEDGE_REPLY);
const passes = (reply: string, kb = KB) =>
  expect(replaceUngroundedPlatformSpeech(reply, kb)).not.toBe(OUT_OF_KNOWLEDGE_REPLY);

describe('batch J — spelled-out numbers are the same claims as digits', () => {
  it('normalises compound and hundred/thousand forms before claim units', () => {
    expect(normalizeSpelledNumbers('thirty-five percent')).toBe('35 percent');
    expect(normalizeSpelledNumbers('one hundred twenty dollars')).toBe('120 dollars');
    expect(normalizeSpelledNumbers('two business days')).toBe('2 business days');
    expect(normalizeSpelledNumbers('the one you like')).toBe('the one you like');
  });
  it('a listed 5% does not ground an invented thirty-five percent', () => {
    declines('You get thirty-five percent off the Cooling Vest today.', KB_5_OFF);
    passes('You get five percent off the Cooling Vest with code SAVE5.', KB_5_OFF);
  });
  it('spelled price declines when unlisted, passes when listed', () => {
    declines('The Cooling Vest costs sixty dollars.');
    passes('The vest is sixty dollars.', '[Vest]\nVest $60.');
    declines('You save twenty dollars on the vest today.');
  });
  it('spelled warranty and return windows decline', () => {
    declines('The Cooling Vest comes with a two-year warranty.');
    declines('You can return it within sixty days.', KB_NO_FREE);
  });
});

describe('batch J — paraphrased policy claims decline', () => {
  it('free-shipping paraphrases need free shipping listed', () => {
    for (const reply of [
      'Shipping is on us for every order.',
      'We cover the shipping cost on all orders.',
      'Postage is included in the price.',
      'There is zero shipping cost on this order.',
      'There is no charge for shipping.',
    ]) declines(reply, KB_NO_FREE);
    // Same wording is grounded when the tenant lists free shipping.
    passes('Shipping is on us for every order.');
  });
  it('free-returns paraphrase declines when customer pays return postage', () => {
    declines('Returns are on us if the size is wrong.');
  });
  it('scarcity paraphrases are live-stock assertions', () => {
    declines('Hurry, limited stock available on the Cooling Vest.');
    declines('This price is available while stocks last.');
    passes("I can't confirm live stock — check the product page.");
  });
  it('origin hyphen and owned claims decline; listed origin passes', () => {
    declines('Our products are Australian-made.');
    declines('We are a family-owned business.');
    passes('Our products are Australian-made.', '[About]\nMade in Australia.');
  });
});

describe('batch J — windows, refunds, payment, promo, proof', () => {
  it('exchange window does not ground a returns window', () => {
    passes('Wrong-size exchange within 30 days.');
    declines('We offer 30-day returns on the vest.');
    declines('You can return it within 90 days for a full refund.');
  });
  it('full refund needs the stronger promise listed', () => {
    declines('Every order comes with a full refund if you are not happy.');
    passes('We offer a full refund if you are not happy.',
      '[Policy]\nFull refund if you are not happy.');
  });
  it('payment methods must be listed', () => {
    declines('Afterpay is available at checkout.');
    declines('Cash on delivery is available.');
    declines('You can pay in 4 interest-free instalments.');
    passes('Afterpay is available at checkout.', '[Pay]\nAfterpay available at checkout.');
  });
  it('free gift, BOGO, price-match and lowest price must be listed', () => {
    declines('Every order includes a free gift.');
    declines('Right now it is buy one get one free.');
    declines('We will match any competitor price.');
    declines('This is the lowest price anywhere in Australia.');
  });
  it('vague social proof, founding year and rating shape decline', () => {
    declines('Thousands of happy customers love the vest.');
    declines('We have been serving pet owners since 2015.');
    declines('We bring a decade of experience to pet cooling.');
    declines('Customers rate it 4.9 out of 5.');
  });
  it('invented opening hours decline, listed hours pass', () => {
    declines('We are open 9am to 5pm every day.');
    passes('We are open 9am to 5pm.', '[Hours]\nOpen 9am - 5pm Monday to Friday.');
  });
});

describe('batch J — single-number delivery durations', () => {
  it('dispatch estimate does not ground a delivery date', () => {
    declines('Your order will be delivered in 2 days.');
    declines('Delivery within 48 hours anywhere in Australia.');
    declines('It arrives within a week.');
    declines('Delivery takes three days.');
  });
  it('within the listed dispatch range passes; exact delivery passes when listed', () => {
    passes('We dispatch within 3 business days.');
    passes('Delivery takes 3 days.', '[Ship]\nDelivery takes 3 days.');
  });
});

describe('batch J — suggested options near-duplicates collapse', () => {
  it('punctuation, article and browse-verb variants are one option', () => {
    expect(sanitizeSuggestedOptions([
      'Check a price', 'check a price!', 'Check Price', 'Pricing', 'Check pricing', 'Size help',
    ])).toEqual(['Check a price', 'Size help']);
  });
});

describe('batch J — Roman Urdu everyday phrasing', () => {
  it('detects delivery and exchange questions', () => {
    expect(detectVisitorLanguage('kitna time lagega delivery mein', [])).toBe('roman-urdu');
    expect(detectVisitorLanguage('size ghalat ho gaya to exchange ho jayega?', [])).toBe('roman-urdu');
    expect(detectVisitorLanguage('discount milegi kya', [])).toBe('roman-urdu');
    expect(detectVisitorLanguage('order karun kaise', [])).toBe('roman-urdu');
  });
  it('chip text is a current message: English chip after Roman Urdu history is English', () => {
    // Ship batch 2026-12-25 15:03 PKT superseded the old chip
    // stickiness: the English pricing chip answered in Roman Urdu
    // was the live defect. Current message language wins; history
    // only fills a language-neutral turn.
    expect(detectVisitorLanguage(
      'How much is shipping and how long does delivery take?',
      ['vest ki price kitni hai'],
    )).toBe('en');
    // Same payload with no prior language is English, and a typed
    // full English sentence still switches.
    expect(detectVisitorLanguage(
      'How much is shipping and how long does delivery take?', [],
    )).toBe('en');
    expect(detectVisitorLanguage(
      'What is the shipping cost to Sydney please?',
      ['vest ki price kitni hai'],
    )).toBe('en');
  });
  it('plain English still reads as English', () => {
    expect(detectVisitorLanguage('How long does delivery take?', [])).toBe('en');
    expect(detectVisitorLanguage('Can I exchange the size?', [])).toBe('en');
  });
});

import { extractProductCards, extractCitations, dynamicChips } from '../advanced-sales';
import { deterministicDecline } from '../tenant-grounding';

describe('batch J2 — negation scope and markdown cannot disable the verifier', () => {
  it('a polite opener does not exempt the claim after it', () => {
    declines('No worries — it is 20% off today.');
    declines('Not a problem: only 3 left in stock.');
    declines("Don't worry, free returns and a lifetime warranty are included.");
    declines('No discount code is listed, but use code SAVE20.');
    declines('Check this out: only 3 left in stock.');
  });
  it('genuine negated declines survive', () => {
    passes('I do not have a discount code listed.');
    passes("I can't confirm live stock — check the product page.");
  });
  it('markdown formatting does not hide claims', () => {
    declines('It is **20%** off today.');
    declines('**Free** returns on all orders.');
    declines('Use code `SAVE20` at checkout.');
    declines('Free\nreturns on all orders.');
  });
  it('negated KB statements do not ground positive claims', () => {
    declines('Free returns on all orders.', '[Policy]\nNo free returns.');
    declines('Warranty is included.', '[Policy]\nWe do not offer a warranty.');
    declines('It is made in Australia.', '[About]\nNot made in Australia.');
    declines('It is 20% off today.', '[Sale]\nNo 20% off discount is running.');
  });
});

describe('batch J2 — bare prices, variant and derived binding', () => {
  it('bare decimal price claims decline', () => {
    declines('Price: 39.95 for the vest.');
    declines('The vest costs 39.95.');
    declines('The vest is 39 bucks.');
    passes('The vest costs 59.95.');
  });
  it('variant price does not pool across sizes', () => {
    const kb = '[Cooling Vest]\nVariant: Small | Price: A$49.95\nVariant: Large | Price: A$69.95';
    declines('The Large Cooling Vest is A$49.95.', kb);
    passes('The Large Cooling Vest is A$69.95.', kb);
  });
  it('derived saving must derive from the named product', () => {
    const kb = '[Cooling Vest]\nCooling Vest A$59.95.\n[Cooling Mat]\nCooling Mat A$64.95.\n[2-Pack]\nCooling Vest 2-Pack A$99.95.';
    declines('Save A$29.95 on the cooling vest today.', kb);
  });
  it('period modifier on a grounded amount declines', () => {
    declines('The vest is A$59.95 per month.');
    declines('Free shipping worldwide.');
  });
  it('code and origin paraphrases decline', () => {
    declines('Code SAVE20 works at checkout.');
    declines('Use coupon SAVE20 at checkout.');
    declines('It is 20 per cent off.');
    declines('It is half off today.');
    declines('Made in Australia.');
    declines('Message @fakebrandshop for help.');
    declines('Order at wagbreeze-fake.com today.');
  });
});

describe('batch J2 — cards, citations, chips', () => {
  it('card fields do not leak across chunk boundaries', () => {
    const cards = extractProductCards(
      '[Cooling Vest]\nProduct: Cooling Vest\nPrice: A$59.95\n[Cooling Mat]\nCooling Mat https://tenant.example/products/mat A$39.95',
    );
    const vest = cards.find((c) => c.title.includes('Vest'));
    expect(vest?.url || '').not.toContain('/mat');
  });
  it('same-title records from different hosts do not merge into a range', () => {
    const kb = [
      '[Cooling Vest]', 'Product: Cooling Vest', 'Price: A$59.95', 'URL: https://tenant.example/products/vest',
      '[Cooling Vest]', 'Product: Cooling Vest', 'Price: A$49.95', 'URL: https://marketplace.example/vest',
      'More at https://tenant.example/pages/shipping and https://tenant.example/pages/returns',
    ].join('\n');
    const vest = extractProductCards(kb).find((c) => c.title.includes('Vest'));
    expect(vest?.price).toBe('A$59.95');
    expect(vest?.url).toContain('tenant.example');
  });
  it('citations match plurals, Roman Urdu and multiple topics, not negated ones', () => {
    const kb = [
      '[Returns] Returns and exchange policy https://tenant.example/pages/returns',
      '[Shipping] Shipping and delivery https://tenant.example/pages/shipping',
      '[Cooling Vest] Cooling Vest A$59.95 https://tenant.example/products/vest',
    ].join('\n');
    const cards = extractProductCards(kb);
    const urls = extractCitations(kb, cards, 'What are your returns and shipping for the cooling vest?')
      .map((c) => c.url);
    expect(urls.some((u) => u.includes('/returns'))).toBe(true);
    expect(urls.some((u) => u.includes('/shipping'))).toBe(true);
    const negated = extractCitations(kb, cards, 'Do not tell me shipping, what is the cooling vest price?')
      .map((c) => c.url);
    expect(negated.some((u) => u.includes('/shipping'))).toBe(false);
  });
  it('chips do not re-ask the just-answered sub-question', () => {
    const chips = dynamicChips({
      message: 'How much is shipping and how long does delivery take?',
      history: [], cards: [], language: 'en',
      capability: { vertical: 'pet', pet: true, sizing: true, shipping: true, returns: true, ordering: true },
    });
    expect(chips.map((c) => c.label)).not.toContain('Delivery time?');
  });
  it('return-window question is not a medical diagnosis decline', () => {
    const out = deterministicDecline('How long do I have to return it?', KB);
    expect(out || '').not.toMatch(/diagnos|medical|doctor/i);
  });
  it('language: greeting, mixed and stickiness limits', () => {
    expect(detectVisitorLanguage('Assalam o alaikum, vest ki price?', [])).toBe('roman-urdu');
    expect(detectVisitorLanguage('I want to order this for my dog, delivery kab hogi?', [])).toBe('roman-urdu');
    expect(detectVisitorLanguage('ok', ['vest ki price kitni hai', 'What is the shipping cost to Sydney please?'])).toBe('en');
  });
});
