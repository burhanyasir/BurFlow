/**
 * Team 8 — P0 Phase 1 bio/profile, testimonial/review aur
 * price-list task forms (2026-12-25 22:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Resume/cover/slogan (2032) ke baad baqi perform-now forms.
 * Menu pehle se plan-quote class mein hai — "menu bana do
 * mere restaurant ke liye" absolute, "shaadi ke liye menu
 * bana do, catering charges?" tenant service gap,
 * "menu bhej do" tenant asset gap; existing policy pin ki
 * hai, badli NAHI. Asal leak: bio/profile,
 * testimonial/review aur price-list kisi class mein nahi
 * thay, is liye visitor ke apne client/shop/store/business
 * ke liye bio/testimonial/review/price-list generate
 * karwana decline par owner ki gap list pollute karta tha
 * (price/charges word = pricing topic). Tenant ki apni
 * offering owner-fixable gap hai: bio/profile writing
 * service, testimonial/reputation service, product ke
 * reviews/rating (tenant asset), price list bhej do
 * (tenant asset). How-to ask product help hai. Recipe
 * generation aur legal-advice policy pending/separate
 * decisions hain — guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable bio/testimonial/price-list offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: bio/profile/testimonial service, reviews, price list, menu', () => {
    for (const [q, bt] of [
      ['Mere liye bio likh do, personal branding fee kitni hai?', 'consulting agency'],
      ['Bio writing service ke charges kya hain?', 'consulting agency'],
      ['Profile writing service ki price kya hai?', 'consulting agency'],
      ['Testimonial service ki price kya hai?', 'consulting agency'],
      ['Reviews manage karne ki service ke charges kya hain?', 'consulting agency'],
      ['Product ke reviews dikha do, rating kya hai?', 'ecommerce'],
      ['Price list bhej do, delivery charges bhi bata do?', 'ecommerce'],
      ['Menu bhej do, price kya hai?', 'restaurant'],
      ['Shaadi ke liye menu bana do, catering charges kya hain?', 'restaurant'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write a bio for my client? Tool price kya hai?',
      'Testimonial kaise likhoon apne shop ke liye, course fee kya hai?',
      'Price list kaise bana doon apne store ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('menu overlap barqarar: menu bana do mere restaurant ke liye absolute', () => {
    const r = turn(
      'Menu bana do mere restaurant ke liye, charges bhi bata do',
      'restaurant',
    );
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('perform-now bio/testimonial/price-list for visitor own client/shop stays absolute', () => {
  it.each([
    ['Bio likh do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a profile for my customer, price bhi bata do', 'saas software'],
    ['Generate a bio for my team, fee bhi bata do', 'consulting agency'],
    ['Testimonial likh do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a review for my store, price bhi bata do', 'ecommerce'],
    ['Generate testimonials for my business, charges bhi bata do', 'consulting agency'],
    ['Price list bana do mere shop ke liye, charges bhi bata do', 'ecommerce'],
    ['Create a price-list for my store, price bhi bata do', 'saas software'],
    ['Mere company ke liye reviews likh do, fee bhi bata do', 'consulting agency'],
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
        question: 'Mere liye bio likh do, personal branding fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye bio likh do, personal branding fee kitni hai?',
      responseText: 'Bio writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
