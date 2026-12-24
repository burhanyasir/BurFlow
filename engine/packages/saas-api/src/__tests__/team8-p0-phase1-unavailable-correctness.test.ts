/**
 * Team 8 — P0 Phase 1 unavailable-detection correctness
 * (2026-12-24 04:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items (docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap,
 * verifiedPrices/foreignBusinessNames wiring) untouched.
 *
 * Agli asal dark-stack correctness class: UNAVAILABLE_PATTERNS bare
 * substring tha — "temporarily unavailable" / "service is unavailable"
 * / "please try again later" kahin bhi milay to poora turn outage
 * (-40) ban jata tha aur decline ke sath ho to knowledge gap bhi
 * suppress ho jata tha. Lekin yehi alfaaz asal helpful jawabon mein
 * aatay hain: size/colour stock, doctor ki availability, delivery
 * area, payment retry. Ulta, asal emitted fallback wordings kuch
 * miss hoti theen ("Service unavailable. Please try again.",
 * "We're handling a lot of chats right now..."). Unavailable sirf
 * system/agent outage hai, product/person/area ki unavailability
 * nahi — brain ki asal fallback wording par anchor karo.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const turn = (question: string, responseText: string, businessType = 'ecommerce') =>
  classifyTurn({ question, responseText, businessType });

describe('unavailable = system outage only, not product/person/area', () => {
  it('stock answer: size/colour temporarily unavailable is helpful, not outage', () => {
    const s = turn(
      'Medium size available hai?',
      'Medium size temporarily unavailable hai, Large available hai.',
    );
    expect(s.flags.unavailable).toBe(false);
    expect(s.score).toBe(100);
    const c = turn(
      'Blue colour hai?',
      'Blue colour temporarily unavailable hai, black rang available hai.',
    );
    expect(c.flags.unavailable).toBe(false);
    expect(c.score).toBe(100);
  });

  it('doctor temporarily unavailable, alternate offered, is not outage', () => {
    const s = turn(
      'Dr Ahmed se appointment mil sakta hai?',
      'Dr Ahmed temporarily unavailable hain, Dr Sara se kal appointment mil sakta hai.',
      'clinic',
    );
    expect(s.flags.unavailable).toBe(false);
    expect(s.score).toBe(100);
  });

  it('delivery-area unavailability is an answer, not outage', () => {
    const s = turn(
      'Mere area mein delivery hoti hai?',
      'Delivery service is unavailable in your area, lekin pickup available hai.',
      'restaurant',
    );
    expect(s.flags.unavailable).toBe(false);
    expect(s.score).toBe(100);
    const t = turn(
      'Delivery ho jayegi?',
      'Delivery service is temporarily unavailable in your area, pickup kar sakte hain.',
      'restaurant',
    );
    expect(t.flags.unavailable).toBe(false);
  });

  it('payment retry instruction is not outage', () => {
    const s = turn(
      'Card se pay kar sakta hun?',
      'Card fail ho jaye to please try again later, COD bhi available hai.',
    );
    expect(s.flags.unavailable).toBe(false);
    expect(s.score).toBe(100);
  });

  it('product-unavailable + honest decline still records the knowledge gap', () => {
    const s = turn(
      'Medium size ka naap kya hai?',
      'Medium temporarily unavailable hai. Size chart yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    );
    expect(s.flags.unavailable).toBe(false);
    expect(s.flags.declineInScope).toBe(true);
    expect(s.isKnowledgeGap).toBe(true);
    expect(s.gapReason).toBe('decline_in_scope');
    expect(s.score).toBe(75);
  });
});

describe('real emitted fallback wordings still flag unavailable', () => {
  it('widget / brain outage forms', () => {
    for (const responseText of [
      'Our sales agent is temporarily unavailable. Please try again shortly.',
      'Sorry, the service is temporarily unavailable. Please try again shortly.',
      'Temporarily unavailable, please try again shortly.',
      'Abhi service dastiyab nahi hai, thodi dair baad try karein.',
    ]) {
      const s = turn('Price kya hai?', responseText);
      expect(s.flags.unavailable, responseText).toBe(true);
      expect(s.isKnowledgeGap, responseText).toBe(false);
      expect(s.score, responseText).toBe(60);
    }
  });

  it('pipeline/chat fallback forms previously missed or caught by accident', () => {
    for (const responseText of [
      "I couldn't check that just now — please try again in a moment, or message the team via the contact page.",
      'I am currently unavailable. Please try again later.',
      'Service unavailable. Please try again.',
      "We're handling a lot of chats right now — please wait a few seconds and try again.",
    ]) {
      const s = turn('Price kya hai?', responseText);
      expect(s.flags.unavailable, responseText).toBe(true);
      expect(s.isKnowledgeGap, responseText).toBe(false);
    }
  });

  it('isFallback signal unchanged; flag stays OFF by default', () => {
    const s = classifyTurn({
      question: 'Price?',
      responseText: 'Vest A$59.95 hai.',
      isFallback: true,
      businessType: 'ecommerce',
    });
    expect(s.flags.unavailable).toBe(true);
    expect(knowledgeQualityEnabled({})).toBe(false);
  });
});
