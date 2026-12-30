import { describe, expect, it } from 'vitest';
import {
  replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';

/**
 * Hunt1553 (2026-12-30): decline/verifier asymmetry for attribute
 * claims. The ask side declines every one of these when the
 * tenant's knowledge never states it (halal, gluten-free, health
 * fund, SOC 2/GDPR, gift wrapping, waterproof, free trial,
 * cancel-anytime all verified declining through the full brain),
 * but a composed/LLM reply ASSERTING the same attribute passed
 * replaceUngroundedPlatformSpeech untouched — the verifier
 * grounded prices, discounts, stock, origin, free shipping and
 * payment methods, never attribute/certification claims. A
 * restaurant tenant with no halal evidence could be sold as
 * "halal certified", a SaaS tenant as "SOC 2 certified, free
 * 14-day trial, cancel anytime", a pet store as "vet approved,
 * waterproof, gift wrapping free" — invented facts on the exact
 * facets visitors ask about, plus cross-vertical chips ("Free
 * trial?") surviving the chip filter that shares this verifier.
 * Class rule, generic: an asserted attribute needs the same
 * attribute stated non-negated in the tenant's own knowledge;
 * the honest "X is not listed here" decline survives.
 */
const KB = [
  '[Dog Cooling Vest] Price: A$59.95. Sizes S M L XL. Free shipping Australia-wide.',
  'Dispatch within 1-3 business days, delivery 7-17 days after dispatch.',
  '30-day wrong-size exchange, customer pays return postage.',
  'Wet wring wear, re-wet as it dries. Gentle wash.',
].join('\n');

describe('hunt1553: ungrounded attribute claims are replaced', () => {
  it.each([
    // dietary / certification attributes
    'All our food is halal certified.',
    'Kosher certified kitchen.',
    'Gluten-free options are available.',
    'Our menu has vegan and vegetarian options.',
    // material / safety attributes
    'Fully waterproof and machine washable.',
    'BPA-free organic materials only.',
    'Cruelty-free and hypoallergenic.',
    'Non-toxic materials, safe for puppies.',
    'Vet approved and clinically proven.',
    'Dermatologist recommended for sensitive skin.',
    // compliance attributes
    'We are SOC 2 certified and GDPR compliant.',
    'HIPAA compliant and ISO 27001 certified.',
    // service promises
    'Gift wrapping is free on all orders.',
    'Gift cards are available in store.',
    'Start your free 14-day trial, cancel anytime.',
    'No lock-in contract.',
    'We accept all health funds.',
    'We accept all major insurance.',
    'Walk-ins are welcome.',
    'Your first consultation is free.',
  ])('replaces: %s', (claim) => {
    expect(replaceUngroundedPlatformSpeech(claim, KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('cross-vertical chip with no evidence is filtered by the same verifier', () => {
    expect(replaceUngroundedPlatformSpeech('Free trial?', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Halal options?', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('honest not-listed declines survive verification', () => {
    for (const decline of [
      'halal options is not listed here, so I will not guess.',
      'gluten-free options is not listed here, so I will not guess.',
      'SOC2 / ISO 27001 / GDPR certification or compliance is not listed here, so I cannot invent a claim or promise about it.',
      'Gift wrapping is not listed here, so I cannot promise it — neither free nor paid is listed.',
      'A gift card is not listed here, so I cannot promise one.',
      'Whether the Dog Cooling Vest is waterproof is not listed here, so I will not guess.',
      'Cancelling (cancel-anytime terms) is not listed here, so I cannot promise or guess it.',
      'health fund / insurance claiming is not listed here, so I will not guess.',
      'A trial is not listed here, so I will not guess.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(decline, KB), decline).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('listed attribute grounds the claim; negated KB statement does not', () => {
    expect(replaceUngroundedPlatformSpeech(
      'All food is halal certified.',
      'Spice House. All food is halal certified. Butter Chicken $22.',
    )).toBe('All food is halal certified.');
    expect(replaceUngroundedPlatformSpeech(
      'All food is halal certified.',
      'Spice House. Food is not halal certified. Butter Chicken $22.',
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'The vest is waterproof.',
      `${KB}\nThe vest is waterproof.`,
    )).toBe('The vest is waterproof.');
    expect(replaceUngroundedPlatformSpeech(
      'Start your free 14-day trial today.',
      'Acme. Starter $29/month. 14-day free trial on all plans.',
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'You can cancel anytime.',
      'Acme. Starter $29/month. Cancel anytime, no lock-in contract.',
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('a positive claim beside an unrelated not-listed tail still declines', () => {
    expect(replaceUngroundedPlatformSpeech(
      'We are halal certified and the exact price is not listed here.',
      KB,
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});
