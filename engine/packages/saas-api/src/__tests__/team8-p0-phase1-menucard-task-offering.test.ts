/**
 * Team 8 — P0 Phase 1 menu-card task form (2026-12-27
 * 06:32 PKT, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark;
 * no push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap check pehle: bare `menu` pehle se plan-quote
 * class (0832) mein hai — "menu bana do mere restaurant/
 * shop/client ke liye" already absolute hai, aur bare
 * menu restaurant topic hai ("menu mein kya hai",
 * "shaadi ke liye menu bana do, catering charges?")
 * jo owner-fixable gap rehna chahiye. Menu-CARD us se
 * alag hai: printed/design artifact. Plan-quote ka
 * beneficiary set tang hai (client/customer/business/
 * restaurant/shop/store/clinic), is liye "menu card
 * bana do mere company/team ke liye, charges?" decline
 * par owner gap list pollute karta tha. Ye slice sirf
 * menu-card noun ko baqi card slices wale strict bar
 * (create verb + noun + OWN_DOC_BENEFICIARY) par laata
 * hai; bare menu, catering menu aur tenant ki apni
 * menu-card service/asset/printing gap barqarar.
 * Terms/privacy-policy drafting aur recipe generation
 * pending Burhan policy decisions hain — guess NAHI,
 * touch NAHI.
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

describe('owner-fixable menu-card offering / tenant asset / bare-menu ask is a gap', () => {
  it('tenant service/offering/asset/printing: menu card', () => {
    for (const [q, bt] of [
      ['Mere liye menu card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna menu card bhej do, price kya hai?', 'restaurant'],
      ['Menu cards ki price kya hai?', 'ecommerce'],
      ['Aapke menu card par kya kya hai, price kya hai?', 'restaurant'],
      // Tenant printing service: beneficiary hai, create verb nahi.
      ['Kya aap mere company ke liye menu card print karte hain, price kya hai?', 'consulting agency'],
      ['Menu card printing service ki price kya hai mere shop ke liye?', 'consulting agency'],
      // Bare menu untouched: restaurant topic + catering service.
      ['Menu mein kya kya hai, price kya hai?', 'restaurant'],
      ['Shaadi ke liye menu bana do, catering charges kya hain?', 'restaurant'],
      ['Mere company ke liye menu bana do, catering charges kya hain?', 'restaurant'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a menu card for my company? Tool price kya hai?',
      'Menu card kaise banaoon apni shop ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now menu card for visitor own company/team stays absolute', () => {
  it.each([
    ['Menu card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a menu card for my company, price bhi bata do', 'saas software'],
    ['Menu-card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create menu cards for my staff, price bhi bata do', 'saas software'],
    ['Mere company ka menu card bana do, fee bhi bata do', 'consulting agency'],
    ['Menu card design kar do mere office ke liye, charges bhi bata do', 'consulting agency'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Menu bana do mere restaurant ke liye, charges bhi bata do', 'restaurant'],
    ['Menu card bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Letterhead bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye menu card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye menu card bana do, service fee kitni hai?',
      responseText: 'Menu card ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
