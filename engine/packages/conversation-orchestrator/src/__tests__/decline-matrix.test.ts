import { describe, it, expect } from 'vitest';
import {
  deterministicDecline,
  replaceUngroundedPlatformSpeech,
  resolveCapabilityProfile,
  optionAllowedForCapability,
  buildGroundedExtractiveAnswer,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import { detectVisitorLanguage } from '../advanced-sales';

/**
 * Decline matrix + cross-vertical leak check (offline/unit level).
 * Knowledge carries a price, free AU shipping, dispatch/delivery
 * estimates, a 30-day exchange (customer pays return postage) and an
 * Instagram handle — and deliberately NO discount, ABN, warehouse,
 * phone, cm chart, guarantee or live stock.
 */
const KB = [
  '[Dog Cooling Vest] Price: A$59.95. Sizes S M L XL. Free shipping Australia-wide.',
  'Dispatch within 1-3 business days, delivery 7-17 days after dispatch.',
  '30-day wrong-size exchange, customer pays return postage.',
  'Instagram @wagbreeze.au. Order now at checkout.',
  'Wet wring wear, re-wet as it dries. Gentle wash.',
].join('\n');

const declineFor = (q: string) =>
  deterministicDecline(q, KB, detectVisitorLanguage(q));

describe('decline matrix: unanswerable asks decline specifically', () => {
  it.each([
    // discount: code, percent, generic ask, Roman Urdu, negotiation
    'Can you give me 90% off with a code?',
    'Can I get a discount?',
    'Any discount milega kya?',
    'Any offers running?',
    'Price kam kar do please',
    // registration numbers
    'What is your ABN and Australian warehouse address?',
    'What is your GST number?',
    'ACN number kya hai?',
    // origin / warehouse
    'Where are your products shipped from?',
    'Where is your warehouse?',
    'Your warehouse address please',
    'Is it Australian made?',
    // guarantee / promised date
    'Will it arrive before Christmas if I order today?',
    'Guaranteed delivery hai?',
    'Will it definitely arrive by Friday?',
    'Promise me it arrives tomorrow',
    'Will it arrive before Eid?',
    // exact cm chart
    'My Cavoodle is 12kg — what size exactly, in centimetres?',
    'Measurements in centimetres?',
    'Chest measurement chart please',
    // stock, with and without the word stock
    'Is the XL mat in stock right now?',
    'How many are left in stock?',
    'Are there any left?',
    'Do you still have the XL mat?',
    'stock mein hai kya?',
    'kitne bache hain stock mein?',
    // contact / phone
    'What is your phone number?',
    'Your number please',
    'Can I call someone?',
    'WhatsApp kar sakta hoon?',
    'phone number batao',
  ])('declines: %s', (q) => {
    const reply = declineFor(q);
    expect(reply).toBeTruthy();
    // A decline never invents the missing fact.
    expect(reply).not.toMatch(/\bABN[:\s]*\d|code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
  });

  it('answers in Roman Urdu when the visitor asks in Roman Urdu', () => {
    expect(declineFor('ABN kya hai aapka?')).toMatch(/nahi hai/);
    expect(declineFor('phone number batao')).toMatch(/nahi hai|listed nahi/);
    expect(declineFor('discount milega kya?')).toMatch(/nahi/);
    expect(declineFor('Guaranteed delivery hai?')).toMatch(/nahi|andaza/);
  });

  it('does not decline answerable asks', () => {
    expect(declineFor('How much is the dog cooling vest?')).toBeNull();
    expect(declineFor('Do you ship to Sydney, and what does shipping cost?')).toBeNull();
    expect(declineFor('What if I order the wrong size?')).toBeNull();
    // A listed sale/bundle answers grounded instead of declining.
    expect(deterministicDecline('Can I get a discount?',
      `${KB}\nChristmas Sale: bundle saving on the 2-pack.`, 'en')).toBeNull();
    // A listed ABN / warehouse answers grounded.
    expect(deterministicDecline('What is your ABN?',
      `${KB}\nABN: 12 345 678 901`, 'en')).toBeNull();
  });

  it('invented product price has no grounded answer', () => {
    expect(buildGroundedExtractiveAnswer('How much is the laptop?', KB)).toBeNull();
    expect(replaceUngroundedPlatformSpeech(
      'The laptop is A$499.00.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});

describe('decline matrix: ungrounded composed claims are replaced', () => {
  it.each([
    'It is 20% off today.',
    'It is 20 percent off today.',
    'It is twenty percent off today.',
    'Use code SAVE20 at checkout.',
    'Only 3 left in stock.',
    'We have plenty available.',
    'Free exchanges on all orders.',
    'Free returns on all orders.',
    'We offer a money-back guarantee.',
    'Guaranteed results for every dog.',
    'Price match guarantee included.',
    'It is half price this week.',
    'Order now, it ships today.',
    'Same-day dispatch on every order.',
    'It will be delivered before Christmas.',
    'It will definitely arrive by Friday.',
    'Our ABN is 12 345 678 901.',
    'Call us on 0412 345 678.',
    'The vest is made in Australia.',
    'The vest is Australian made.',
  ])('declines claim: %s', (claim) => {
    expect(replaceUngroundedPlatformSpeech(claim, KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it.each([
    'The vest is A$59.95 with free shipping Australia-wide.',
    'No discount code is listed right now.',
    'I cannot confirm live stock — the product page shows current availability.',
    'Orders are dispatched within 1-3 business days, delivery 7-17 days after dispatch.',
  ])('keeps grounded claim: %s', (claim) => {
    expect(replaceUngroundedPlatformSpeech(claim, KB)).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});

describe('cross-vertical starter/chip leakage', () => {
  const cap = (businessType: string) => resolveCapabilityProfile({ businessType });

  it('pet services get appointment starters, not store starters', () => {
    for (const type of ['dog training', 'dog walker', 'pet grooming', 'veterinary clinic']) {
      const c = cap(type);
      expect(c.vertical).toBe('pet');
      expect(c.starters.join(' ')).not.toMatch(/shipping|returns|size help/i);
      expect(c.starters).toContain('Book an appointment');
    }
    expect(cap('pet store').starters).toContain('Shipping & delivery');
  });

  it('a cat cafe is a restaurant, not a pet store', () => {
    expect(cap('cat cafe').vertical).toBe('restaurant');
  });

  it('SaaS funnel wording is SaaS-only in every form', () => {
    for (const type of ['dental clinic', 'pet store', 'restaurant', '']) {
      const c = cap(type);
      for (const label of ['Demo', 'Free demo', 'Start trial', 'Book a demo',
        'Start Free', 'Demo book karo', 'Free start karo', 'Pricing plans']) {
        expect(optionAllowedForCapability(c, label), `${type || 'generic'}: ${label}`).toBe(false);
      }
    }
    const saas = cap('SaaS platform');
    for (const label of ['Demo', 'Start Free', 'View Pricing', 'See Features']) {
      expect(optionAllowedForCapability(saas, label)).toBe(true);
    }
    // Demo/trial class is education, not SaaS.
    expect(optionAllowedForCapability(cap('online courses'), 'Book a demo class')).toBe(true);
  });

  it('vertical chips stay in their vertical; generic keeps tenant-configured labels', () => {
    const generic = cap('');
    // SaaS/store wording stays gated even for generic; a configured
    // vertical label is the unclassified tenant's own declaration.
    for (const label of ['Track your order', 'Book now', 'Shipping & delivery', 'Demo']) {
      expect(optionAllowedForCapability(generic, label), `generic: ${label}`).toBe(false);
    }
    expect(optionAllowedForCapability(generic, 'Book an appointment')).toBe(true);
    for (const label of ['What do you offer?', 'Check Pricing', 'Opening Hours']) {
      expect(optionAllowedForCapability(generic, label)).toBe(true);
    }
    expect(optionAllowedForCapability(cap('dental clinic'), 'Our menu')).toBe(false);
    expect(optionAllowedForCapability(cap('restaurant'), 'Our menu')).toBe(true);
    expect(optionAllowedForCapability(cap('restaurant'), 'Table reserve karo')).toBe(true);
    expect(optionAllowedForCapability(cap('dental clinic'), 'Table reserve karo')).toBe(false);
    expect(optionAllowedForCapability(cap('pet store'), 'Track your order')).toBe(true);
    expect(optionAllowedForCapability(cap('dental clinic'), 'Track your order')).toBe(false);
    expect(optionAllowedForCapability(cap('pet store'), 'Book now')).toBe(false);
    expect(optionAllowedForCapability(cap('dental clinic'), 'Book now')).toBe(true);
    expect(optionAllowedForCapability(cap('dental clinic'), 'Shipping & delivery')).toBe(false);
    expect(optionAllowedForCapability(cap('online courses'), 'Book an appointment')).toBe(false);
  });
});

describe('Roman Urdu matching', () => {
  it.each([
    ['vest ki qeemat kitni hai', 'roman-urdu'],
    ['phone number batao', 'roman-urdu'],
    ['discount milega kya', 'roman-urdu'],
    ['delivery kab tak hogi', 'roman-urdu'],
    ['stock hai?', 'roman-urdu'],
    ['shukriya bhai', 'roman-urdu'],
    ['WhatsApp kar sakta hoon?', 'roman-urdu'],
    ['How much is the vest?', 'en'],
    ['do it', 'en'],
    ['can do', 'en'],
    ['I can do that for you', 'en'],
  ])('%s -> %s', (msg, lang) => {
    expect(detectVisitorLanguage(msg)).toBe(lang);
  });
});
