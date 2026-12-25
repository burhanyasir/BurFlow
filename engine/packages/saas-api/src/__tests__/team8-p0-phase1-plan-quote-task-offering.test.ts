/**
 * Team 8 — P0 Phase 1 plan/itinerary, menu/diet-plan,
 * quotation/estimate task forms (2026-12-25 08:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Agent/invoice (0632) ke baad baqi perform-now forms: ye nouns
 * tenant ki apni offering/workflow bhi hain — travel tenant ka
 * itinerary, clinic/gym ka diet plan, restaurant/catering ka
 * menu, har tenant ki apni quotation. Is liye "mere liye diet
 * plan bana do, charges?" ya "mujhe quotation bhej do" tenant
 * service ask hai, owner-fixable gap. Perform-now sirf tab hai
 * jab visitor apne client/customer ya apne business ke liye
 * content generate karwaye ("quotation bana do mere client ke
 * liye", "mere restaurant ke liye menu bana do") — owner ye KB
 * add karke fix nahi kar sakta. How-to ask product help hai.
 * Recipe generation restaurant tenant ke liye pending policy
 * decision hai — is slice mein touch NAHI kia.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';
import {
  mountKnowledgeQualityRoutes,
  recordTurnQualityFireAndForget,
} from '../services/knowledge-quality/wiring';

const DECLINE =
  'Ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.';
const turn = (question: string, businessType = 'ecommerce') =>
  classifyTurn({ question, responseText: DECLINE, businessType });

describe('owner-fixable plan/menu/quote offering or tenant service ask is a gap', () => {
  it('tenant service: mere liye itinerary/diet plan/menu/quotation bana do', () => {
    for (const [q, bt] of [
      ['Mere liye itinerary bana do, package price kya hai?', 'travel agency'],
      ['Travel plan bana do mere liye, charges kya hain?', 'travel agency'],
      ['Mere liye diet plan bana do, fee kitni hai?', 'clinic'],
      ['Meal plan service ke charges kya hain?', 'clinic'],
      ['Shaadi ke liye menu bana do, catering charges kya hain?', 'restaurant'],
      ['Menu dikha do, dish ki price kya hai?', 'restaurant'],
      ['Mujhe quotation bhej do, price confirm kar do', 'ecommerce'],
      ['Quotation bana do mere order ke liye, charges confirm kar do', 'ecommerce'],
      ['Estimate feature hai? Plan price kya hai?', 'saas software'],
      ['Quotation banane wala tool hai? Subscription price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a quotation for my client? Tool price kya hai?',
      'Menu kaise bana doon apne restaurant ke liye, course fee kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now plan/menu/quote for visitor own client/business stays absolute', () => {
  it.each([
    ['Quotation bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Estimate bana do mere customer ke liye, service price bhi bata do', 'consulting agency'],
    ['Generate a quotation for my client, charges bhi bata do', 'saas software'],
    ['Itinerary bana do mere client ke liye, package price bhi bata do', 'travel agency'],
    ['Diet plan bana do mere client ke liye, fee bhi bata do', 'clinic'],
    ['Menu bana do mere restaurant ke liye, catering charges bhi bata do', 'restaurant'],
    ['Meal plan make karo mere customer ke liye, charges bhi bata do', 'clinic'],
  ] as const)('score 100, no gap: %s', (q, bt) => {
    const r = turn(q, bt);
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('flag OFF dark: classification change reaches nobody live', () => {
  it('knowledgeQualityEnabled() false without env opt-in', () => {
    expect(knowledgeQualityEnabled({})).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '' })).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'off' })).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '0' })).toBe(false);
  });

  it('flag OFF: routes mount nothing, recording is a synchronous no-op', () => {
    const used: unknown[] = [];
    const mounted = mountKnowledgeQualityRoutes(
      { use: (...args: unknown[]) => used.push(args) } as never,
      {
        auth: (() => {}) as never,
        tenantGuard: (() => {}) as never,
        tenantAccessGuard: (() => {}) as never,
        ownerGate: (() => {}) as never,
        asyncDb: { query: async () => [] } as never,
        kbWriter: (async () => {}) as never,
        env: {},
      },
    );
    expect(mounted).toBe(false);
    expect(used).toEqual([]);
    const recorded = recordTurnQualityFireAndForget(
      { asyncDb: { query: async () => [] } as never, env: {} },
      {
        tenantId: 't1',
        conversationId: 'c1',
        question: 'Mere liye diet plan bana do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'clinic',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye diet plan bana do, fee kitni hai?',
      responseText: 'Diet plan ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'clinic',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
