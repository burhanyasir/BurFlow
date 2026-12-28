/**
 * Team 8 — P0 Phase 1 basket, tray, bowl aur
 * spoon task form (2026-12-28 07:53 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each, tests mein
 * bhi 0 each). Cabinet/vase/candle/soap (0632),
 * stove/dishwasher/freezer/vacuum (0432),
 * desk/wardrobe/bookshelf/dresser (0232),
 * kettle/toaster/blender/microwave (0032),
 * curtain/rug/lamp/clock (2232) aur purani classes
 * apni jagah hain — woh NAHI chheray. "Basket/tray/
 * bowl/spoon design kar do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: home/kitchen product):
 * buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, wicker/rattan/weave/
 * handle/storage/picnic/laundry, serving/metal/lap,
 * ceramic/glass/steel/pet/dog/cat/food, teaspoon/
 * tablespoon/cutlery, warranty/repair, home/merch/
 * uniform) kahin bhi ho to owner-fixable gap
 * barqarar hai, chahe create verb + beneficiary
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

describe('owner-fixable basket/tray/bowl/spoon offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye basket bana do, service fee kitni hai?', 'consulting agency'],
      ['Baskets ki price kya hai?', 'ecommerce'],
      ['Mere liye tray bana do, service fee kitni hai?', 'consulting agency'],
      ['Trays ki price kya hai?', 'ecommerce'],
      ['Mere liye bowl bana do, service fee kitni hai?', 'consulting agency'],
      ['Bowls ki price kya hai?', 'ecommerce'],
      ['Mere liye spoon bana do, service fee kitni hai?', 'consulting agency'],
      ['Spoons ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain basket mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye tray repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye bowl design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye spoon design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: wicker/serving/ceramic/cutlery/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Basket wicker/handle workflow.
      ['Basket design kar do mere company ke liye, wicker handle bhi bata do charges bata do', 'ecommerce'],
      ['Basket bana do mere team ke liye, rattan colour ke liye charges bata do', 'consulting agency'],
      // Tray serving/metal workflow.
      ['Tray design kar do mere shop ke liye, serving metal ke liye charges bata do', 'ecommerce'],
      ['Tray bana do mere company ke liye, material size bhi bata do charges bata do', 'ecommerce'],
      // Bowl ceramic/pet workflow.
      ['Bowl design kar do mere store ke liye, ceramic pet ke liye charges bata do', 'ecommerce'],
      ['Bowl bana do mere company ke liye, steel food bhi bata do charges bata do', 'consulting agency'],
      // Spoon cutlery/teaspoon workflow.
      ['Spoon design kar do mere office ke liye, cutlery teaspoon ke liye charges bata do', 'consulting agency'],
      ['Spoon bana do mere company ke liye, tablespoon organic bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Basket design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Tray design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Bowl bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Spoon design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Basket design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Tray design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein basket design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Tray template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Bowl design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Spoon design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Basket design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a basket for my company? Tool price kya hai?',
      'Tray kaise banaoon apni shop ke liye, tool price kya hai?',
      'Bowl design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now basket/tray/bowl/spoon for visitor own company/shop stays absolute', () => {
  it.each([
    ['Basket design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design trays for my store, price bhi bata do', 'ecommerce'],
    ['Bowl bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create spoons for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka basket bana do, fee bhi bata do', 'consulting agency'],
    ['Tray generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Cabinet design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Stove design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye basket bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye basket bana do, service fee kitni hai?',
      responseText: 'Basket ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
