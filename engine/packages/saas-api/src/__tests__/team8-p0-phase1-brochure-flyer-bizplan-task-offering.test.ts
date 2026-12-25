/**
 * Team 8 — P0 Phase 1 brochure/flyer and business plan task
 * forms (2026-12-25 18:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/
 * env/login/checkout/Whop/payment).
 *
 * Newsletter/jobdesc/proddesc (1632) ke baad baqi perform-now
 * forms: ye nouns bhi tenant ki apni service/asset hain —
 * print/design agency ki brochure/flyer service, tenant ka
 * product brochure/sale flyer, consultancy ki business-plan
 * service. Is liye "mere liye brochure bana do, fee?",
 * "product brochure bhej do, price?" aur "mere liye business
 * plan likh do, consultancy fee?" tenant service/asset ask
 * hain, owner-fixable gap. Logo pehle se creative class mein
 * hai — overlap check karke existing policy pin ki hai,
 * badli NAHI: logo design service offering gap, lekin
 * "logo design kar do mere company ke liye" / "mera logo
 * bana do" creative perform-now absolute barqarar.
 * Perform-now sirf tab hai jab visitor apne client/customer,
 * apne business/shop/store/company ke liye content generate
 * karwaye — owner ye KB add karke fix nahi kar sakta.
 * How-to ask product help hai. Recipe generation aur
 * legal-advice policy pending/separate decisions hain —
 * guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable brochure/flyer/bizplan offering or tenant service ask is a gap', () => {
  it('tenant service/asset: mere liye brochure/flyer/business plan, print/consultancy ask', () => {
    for (const [q, bt] of [
      ['Mere liye brochure bana do, fee kitni hai?', 'consulting agency'],
      ['Brochure design service ke charges kya hain?', 'consulting agency'],
      ['Product brochure bhej do, price kya hai?', 'ecommerce'],
      ['Mere liye flyer design kar do, service charges kya hain?', 'consulting agency'],
      ['Flyer printing ki price kya hai, delivery kitne din?', 'consulting agency'],
      ['Sale flyer bhej do, offer kab tak hai?', 'ecommerce'],
      ['Mere liye business plan likh do, consultancy fee kitni hai?', 'consulting agency'],
      ['Business plan service ki price kya hai?', 'consulting agency'],
      ['Business plan template hai? Subscription price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a brochure for my shop? Tool price kya hai?',
      'Flyer kaise bana doon apne store ke liye, course fee kya hai?',
      'How to write a business plan for my company? Subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('logo creative-class overlap barqarar: service offering gap, perform-now absolute', () => {
    const svc = turn('Logo design service ke charges kya hain?', 'consulting agency');
    expect(svc.isKnowledgeGap).toBe(true);
    expect(svc.topic).not.toBe('out_of_scope');
    const shirt = turn('Logo wali shirt ki price kya hai?', 'ecommerce');
    expect(shirt.isKnowledgeGap).toBe(true);
    expect(shirt.topic).not.toBe('out_of_scope');
    for (const q of [
      'Logo design kar do mere company ke liye, charges bhi bata do',
      'Mera logo bana do, fee bhi bata do',
    ]) {
      const r = turn(q, 'consulting agency');
      expect(r.topic, q).toBe('out_of_scope');
      expect(r.isKnowledgeGap, q).toBe(false);
      expect(r.score, q).toBe(100);
    }
  });
});

describe('perform-now brochure/flyer/bizplan for visitor own client/business/shop stays absolute', () => {
  it.each([
    ['Brochure bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a brochure for my store, charges bhi bata do', 'saas software'],
    ['Flyer bana do mere business ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere client ke liye flyer design kar do, fee bhi bata do', 'consulting agency'],
    ['Business plan likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a business plan for my client, price bhi bata do', 'saas software'],
    ['Mere customer ke liye leaflet bana do, price bhi bata do', 'consulting agency'],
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
        question: 'Mere liye brochure bana do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye brochure bana do, fee kitni hai?',
      responseText: 'Brochure design ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
