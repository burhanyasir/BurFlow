/**
 * Team 8 — P0 Phase 1 about-us/company-page, FAQ, case-study
 * aur whitepaper task forms (2026-12-26 00:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Bio/testimonial/price-list (2232, PR #230 live 709ea4c) ke
 * baad baqi perform-now forms. Asal leak: about-us, FAQ,
 * case study aur whitepaper kisi class mein nahi thay, is
 * liye visitor ke apne client/company/shop/store/business
 * ke liye ye content generate karwana decline par owner ki
 * gap list pollute karta tha (price/charges word = pricing
 * topic). Tenant ki apni offering/asset owner-fixable gap
 * hai: about-us/FAQ/case-study/whitepaper writing service,
 * "mere liye about us likh do, copywriting fee?" (tenant
 * copywriting service), tenant ke apne FAQ/case
 * studies/whitepaper bhej do/dikha do (tenant asset).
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

describe('owner-fixable about-us/FAQ/case-study/whitepaper offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: writing service, mere liye likh do, asset bhej do', () => {
    for (const [q, bt] of [
      ['Mere liye about us likh do, copywriting fee kitni hai?', 'consulting agency'],
      ['About us writing service ke charges kya hain?', 'consulting agency'],
      ['Company page writing service ki price kya hai?', 'consulting agency'],
      ['FAQ writing service ke charges kya hain?', 'consulting agency'],
      ['Case study writing service ki price kya hai?', 'consulting agency'],
      ['Whitepaper writing service ke charges kya hain?', 'consulting agency'],
      ['FAQs dikha do, delivery charges bhi bata do?', 'ecommerce'],
      ['Case studies dikha do, results aur price kya hai?', 'saas software'],
      ['Whitepaper bhej do, price bhi bata do?', 'saas software'],
      ['About us page par company ki history kya hai, charges?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write an about us page for my client? Tool price kya hai?',
      'FAQ kaise bana doon apne shop ke liye, course fee kya hai?',
      'Case study kaise likhoon apni company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now about-us/FAQ/case-study/whitepaper for visitor own client/company/shop stays absolute', () => {
  it.each([
    ['About us likh do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Write an about-us page for my company, price bhi bata do', 'saas software'],
    ['Mere client ke liye company page bana do, fee bhi bata do', 'consulting agency'],
    ['FAQ bana do mere shop ke liye, charges bhi bata do', 'ecommerce'],
    ['Create FAQs for my store, price bhi bata do', 'saas software'],
    ['Mere shop ke liye FAQ bana do, charges bhi bata do', 'ecommerce'],
    ['Case study likh do mere company ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a case study for my client, charges bhi bata do', 'consulting agency'],
    ['Whitepaper likh do mere business ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a white paper for my company, price bhi bata do', 'saas software'],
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
        question: 'Mere liye about us likh do, copywriting fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye about us likh do, copywriting fee kitni hai?',
      responseText: 'About us writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
