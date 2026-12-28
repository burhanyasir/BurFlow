/**
 * Team 8 — P0 Phase 1 fork, napkin, coaster aur
 * placemat task form (2026-12-28 08:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each, tests mein
 * bhi 0 each). Basket/tray/bowl/spoon (0753),
 * cabinet/vase/candle/soap (0632), stove/etc (0432),
 * desk/etc (0232), kettle/etc (0032), curtain/etc
 * (2232) aur purani classes apni jagah hain — woh
 * NAHI chheray. Gift-card/coupon class pehle se
 * maujood hai, repeat NAHI. "Fork/napkin/coaster/
 * placemat design kar do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: tableware/home product):
 * buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, stainless/cutlery/
 * dinner/salad/dessert/steel, paper/cloth/linen/
 * party/wedding/cotton, cork/drink/bamboo/silicone/
 * heat, woven/vinyl/dining/kitchen, warranty/repair,
 * home/merch/uniform) kahin bhi ho to owner-fixable
 * gap barqarar hai, chahe create verb + beneficiary
 * dono hon. Explicit design/repair service offering
 * ask bhi gap hai. Strict bar wahi: create/design
 * verb + noun + OWN_DOC_BENEFICIARY (incl. mere
 * office ka form). Tenant ki apni service/offering,
 * price alone aur how-to/kaise gap barqarar.
 * Terms/privacy-policy drafting aur recipe
 * generation pending Burhan policy — guess NAHI,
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

describe('owner-fixable fork/napkin/coaster/placemat offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye fork bana do, service fee kitni hai?', 'consulting agency'],
      ['Forks ki price kya hai?', 'ecommerce'],
      ['Mere liye napkin bana do, service fee kitni hai?', 'consulting agency'],
      ['Napkins ki price kya hai?', 'ecommerce'],
      ['Mere liye coaster bana do, service fee kitni hai?', 'consulting agency'],
      ['Coasters ki price kya hai?', 'ecommerce'],
      ['Mere liye placemat bana do, service fee kitni hai?', 'consulting agency'],
      ['Placemats ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain fork mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye napkin repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye coaster design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye placemat design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: stainless/paper/cork/woven/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Fork stainless/cutlery workflow.
      ['Fork design kar do mere company ke liye, stainless cutlery bhi bata do charges bata do', 'ecommerce'],
      ['Fork bana do mere team ke liye, dinner salad colour ke liye charges bata do', 'consulting agency'],
      // Napkin paper/linen workflow.
      ['Napkin design kar do mere shop ke liye, paper party ke liye charges bata do', 'ecommerce'],
      ['Napkin bana do mere company ke liye, linen wedding bhi bata do charges bata do', 'ecommerce'],
      // Coaster cork/drink workflow.
      ['Coaster design kar do mere store ke liye, cork drink ke liye charges bata do', 'ecommerce'],
      ['Coaster bana do mere company ke liye, bamboo silicone bhi bata do charges bata do', 'consulting agency'],
      // Placemat woven/dining workflow.
      ['Placemat design kar do mere office ke liye, woven dining ke liye charges bata do', 'consulting agency'],
      ['Placemat bana do mere company ke liye, vinyl kitchen bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Fork design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Napkin design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Coaster bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Placemat design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Fork design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Napkin design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein fork design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Napkin template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Coaster design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Placemat design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Fork design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a fork for my company? Tool price kya hai?',
      'Napkin kaise banaoon apni shop ke liye, tool price kya hai?',
      'Coaster design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now fork/napkin/coaster/placemat for visitor own company/shop stays absolute', () => {
  it.each([
    ['Fork design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design napkins for my store, price bhi bata do', 'ecommerce'],
    ['Coaster bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create placemats for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka fork bana do, fee bhi bata do', 'consulting agency'],
    ['Napkin generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Basket design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Cabinet design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye fork bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye fork bana do, service fee kitni hai?',
      responseText: 'Fork ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
