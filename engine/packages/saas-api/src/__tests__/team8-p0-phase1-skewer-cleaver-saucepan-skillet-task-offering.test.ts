/**
 * Team 8 — P0 Phase 1 skewer, cleaver, saucepan aur
 * skillet task form (2026-12-28 16:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle (base 8199ff68, integrate-1553
 * tip): skewer/cleaver/saucepan/skillet/wok/mitt/
 * trivet/corkscrew singular+plural src mein 0 each
 * aur tests mein 0 each — koi covered/overlap nahi,
 * is liye pehle chaar liye, wok/mitt/trivet/
 * corkscrew agli class ke liye chhore. Peeler/etc
 * (1432), ladle/etc (1232), knife/etc (1032) aur
 * purani classes apni jagah hain — woh NAHI
 * chheray. Hunt-1653-p0 report is waqt maujood
 * nahi thi (check kiya), hunt-1553-p0 keychain/etc
 * class se bhi koi overlap nahi.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: kitchen cookware/
 * cutlery product): buy/purchase/order, sell/
 * available/stock, bulk/quantity/wholesale,
 * delivery/shipping, discount/checkout,
 * subscription, price/product list, listing/
 * inventory, admin/dashboard, SaaS feature/tool/
 * template/workflow, ya noun-specific workflow
 * lafz (customize/personalize/print/photo/logo,
 * size/colour/material, kebab/bamboo/barbecue/bbq/
 * grilling/meat, butcher/chinese/chopping,
 * lid/nonstick/induction/simmer, cast/iron/frying/
 * frypan/seasoned, stainless/steel/silicone/heat/
 * electric, warranty/repair, home/merch/uniform)
 * kahin bhi ho to owner-fixable gap barqarar hai,
 * chahe create verb + beneficiary dono hon — yani
 * noun tenant ke product/offering signal ke saath
 * present ho to normal (gap) raasta, sirf absent
 * signal par perform-now absolute. Explicit
 * design/repair service offering ask bhi gap hai.
 * Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar.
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

describe('owner-fixable skewer/cleaver/saucepan/skillet offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye skewer bana do, service fee kitni hai?', 'consulting agency'],
      ['Skewers ki price kya hai?', 'ecommerce'],
      ['Mere liye cleaver bana do, service fee kitni hai?', 'consulting agency'],
      ['Cleavers ki price kya hai?', 'ecommerce'],
      ['Mere liye saucepan bana do, service fee kitni hai?', 'consulting agency'],
      ['Saucepans ki price kya hai?', 'ecommerce'],
      ['Mere liye skillet bana do, service fee kitni hai?', 'consulting agency'],
      ['Skillets ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain skewer mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye cleaver repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye saucepan design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye skillet design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: kebab/butcher/lid/cast/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Skewer kebab/bamboo workflow.
      ['Skewer design kar do mere company ke liye, kebab bamboo bhi bata do charges bata do', 'ecommerce'],
      ['Skewer bana do mere team ke liye, barbecue grilling colour ke liye charges bata do', 'consulting agency'],
      // Cleaver butcher/chinese workflow.
      ['Cleaver design kar do mere shop ke liye, butcher chinese ke liye charges bata do', 'ecommerce'],
      ['Cleaver bana do mere company ke liye, meat chopping bhi bata do charges bata do', 'ecommerce'],
      // Saucepan lid/nonstick workflow.
      ['Saucepan design kar do mere store ke liye, lid nonstick ke liye charges bata do', 'ecommerce'],
      ['Saucepan bana do mere company ke liye, induction simmer bhi bata do charges bata do', 'consulting agency'],
      // Skillet cast/iron workflow.
      ['Skillet design kar do mere office ke liye, cast iron ke liye charges bata do', 'consulting agency'],
      ['Skillet bana do mere company ke liye, frying seasoned bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Skewer design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Cleaver design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Saucepan bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Skillet design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Skewer design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Cleaver design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein skewer design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Cleaver template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Saucepan design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Skillet design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Skewer design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a skewer for my company? Tool price kya hai?',
      'Cleaver kaise banaoon apni shop ke liye, tool price kya hai?',
      'Skillet design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now skewer/cleaver/saucepan/skillet for visitor own company/shop stays absolute', () => {
  it.each([
    ['Skewer design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design cleavers for my store, price bhi bata do', 'ecommerce'],
    ['Saucepan bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create skillet for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka skewer bana do, fee bhi bata do', 'consulting agency'],
    ['Cleaver generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Peeler design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Ladle design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye skewer bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye skewer bana do, service fee kitni hai?',
      responseText: 'Skewer ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
