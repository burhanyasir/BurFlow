import { describe, expect, it } from 'vitest';
import {
  replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';

/**
 * Hunt1653 (2026-12-30): decline/verifier asymmetry for
 * fulfilment-method promises, the unseen siblings of the
 * same-day/next-day delivery promises the verifier already
 * grounds. The ask side declines international/worldwide
 * delivery when unlisted ("Bahar/international delivery yahan
 * listed nahi hai"), binds express tiers and pickup only to
 * listed lines, but a composed/LLM reply ASSERTING the method
 * passed replaceUngroundedPlatformSpeech untouched: "express
 * shipping available", "overnight shipping", "click and
 * collect", "pick up in store today", "we ship worldwide" all
 * served as fact on a tenant whose knowledge states none of
 * them — an Australia-wide-only store sold as worldwide, a
 * dispatch-in-1-3-days store sold as express/overnight, plus
 * cross-vertical chips ("Express shipping?") surviving the
 * chip filter that shares this verifier. Class rule, generic:
 * an asserted fulfilment method needs that method stated
 * non-negated in the tenant's own knowledge; the honest
 * "X is not listed here" decline survives, and a neighbouring
 * fact (American Express payment, Australia-wide free
 * shipping) never grounds a different method.
 */
const KB = [
  '[Dog Cooling Vest] Price: A$59.95. Sizes S M L XL. Free shipping Australia-wide.',
  'Dispatch within 1-3 business days, delivery 7-17 days after dispatch.',
  '30-day wrong-size exchange, customer pays return postage.',
  'Wet wring wear, re-wet as it dries. Gentle wash.',
].join('\n');

describe('hunt1653: ungrounded fulfilment-method claims are replaced', () => {
  it.each([
    // express / overnight / priority tiers
    'Express shipping is available at checkout.',
    'Express delivery available Australia-wide.',
    'Overnight shipping is available.',
    'Priority shipping on all orders.',
    // click-and-collect / store pickup
    'Click and collect is available from our store.',
    'Pick up in store today.',
    'In-store pickup is available.',
    'Store pickup option at checkout.',
    // worldwide / international scope
    'We ship worldwide.',
    'International shipping is available.',
    'We deliver internationally.',
    'Worldwide delivery on every order.',
    'We ship overseas to most countries.',
  ])('replaces: %s', (claim) => {
    expect(replaceUngroundedPlatformSpeech(claim, KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('cross-vertical chip with no evidence is filtered by the same verifier', () => {
    expect(replaceUngroundedPlatformSpeech('Express shipping?', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('International shipping?', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Click and collect?', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('a neighbouring fact never grounds a different method', () => {
    // American Express payment is not express shipping.
    expect(replaceUngroundedPlatformSpeech(
      'Express shipping is available at checkout.',
      `${KB}\nWe accept American Express and Visa.`,
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
    // Australia-wide free shipping is not worldwide shipping.
    expect(replaceUngroundedPlatformSpeech(
      'We ship worldwide with free shipping.',
      KB,
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
    // A listed dispatch window is not an express tier.
    expect(replaceUngroundedPlatformSpeech(
      'Overnight delivery is available.',
      KB,
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('honest not-listed declines survive verification', () => {
    for (const decline of [
      'Express shipping is not listed here, so I will not guess.',
      'International shipping is not listed here, so I cannot promise it.',
      'Click and collect is not listed here, so I cannot promise it.',
      'Bahar/international delivery yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
      'We do not ship internationally.',
      'Pickup is not available here.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(decline, KB), decline).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('listed method grounds the claim; negated KB statement does not', () => {
    expect(replaceUngroundedPlatformSpeech(
      'Express shipping is available at checkout.',
      `${KB}\nExpress shipping available for A$14.95 at checkout.`,
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'Express shipping is available at checkout.',
      `${KB}\nExpress shipping is not available.`,
    )).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'We ship worldwide.',
      `${KB}\nWe ship worldwide from our warehouse.`,
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'Click and collect is available.',
      `${KB}\nClick and collect available from the Sydney store.`,
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'Overnight shipping is available.',
      `${KB}\nOvernight shipping on orders before 2pm.`,
    )).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});
