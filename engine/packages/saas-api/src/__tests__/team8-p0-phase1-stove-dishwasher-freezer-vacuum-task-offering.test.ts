/**
 * Team 8 — P0 Phase 1 stove, dishwasher, freezer aur
 * vacuum task form (2026-12-28 04:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each, tests mein
 * bhi 0). Desk/wardrobe/bookshelf/dresser (0232),
 * kettle/toaster/blender/microwave (0032),
 * curtain/rug/lamp/clock (2232) aur purani classes
 * apni jagah hain — woh NAHI chheray. "Stove/
 * dishwasher/freezer/vacuum design kar do mere
 * company/shop ke liye, charges?" decline par
 * pricing/general owner gap pollute karta tha jo
 * owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: appliance product):
 * buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, capacity/litre/watt/
 * voltage/electric/steel/glass, burner/gas/flame,
 * dish/plate/rack, frost/ice/frozen/cold, suction/
 * dust/floor, kitchen, warranty/repair, home/merch/
 * uniform) kahin bhi ho to owner-fixable gap
 * barqarar hai, chahe create verb + beneficiary
 * dono hon. Explicit design/repair service offering
 * ask bhi gap hai. Strict bar wahi: create/design
 * verb + noun + OWN_DOC_BENEFICIARY (incl. mere
 * office ka form). Tenant ki apni service/offering,
 * price alone aur how-to/kaise gap barqarar. Bare
 * "oven" aur bare "fridge" noun set mein NAHI
 * (kettle class mein tenant ka apna appliance
 * product keh kar deliberately bahar rakhe gaye) —
 * sirf stove, dishwasher, freezer aur vacuum hain.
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

describe('owner-fixable stove/dishwasher/freezer/vacuum offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare oven/fridge bahar', () => {
    for (const [q, bt] of [
      ['Mere liye stove bana do, service fee kitni hai?', 'consulting agency'],
      ['Stoves ki price kya hai?', 'ecommerce'],
      ['Mere liye dishwasher bana do, service fee kitni hai?', 'consulting agency'],
      ['Dishwashers ki price kya hai?', 'ecommerce'],
      ['Mere liye freezer bana do, service fee kitni hai?', 'consulting agency'],
      ['Freezers ki price kya hai?', 'ecommerce'],
      ['Mere liye vacuum bana do, service fee kitni hai?', 'consulting agency'],
      ['Vacuums ki price kya hai?', 'ecommerce'],
      // Bare oven/fridge tenant ka apna appliance
      // product hai — beneficiary ke saath bhi gap.
      ['Oven design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Fridge design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain stove mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye dishwasher repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye freezer design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye vacuum repair service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: burner/dish/frost/suction/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Stove burner/gas workflow.
      ['Stove design kar do mere company ke liye, burner gas bhi bata do charges bata do', 'ecommerce'],
      ['Stove bana do mere team ke liye, size colour ke liye charges bata do', 'consulting agency'],
      // Dishwasher dish/rack workflow.
      ['Dishwasher design kar do mere shop ke liye, dish rack ke liye charges bata do', 'ecommerce'],
      ['Dishwasher bana do mere company ke liye, capacity litre bhi bata do charges bata do', 'ecommerce'],
      // Freezer frost/ice workflow.
      ['Freezer design kar do mere restaurant ke liye, frost ice ke liye charges bata do', 'restaurant'],
      ['Freezer bana do mere company ke liye, material warranty bhi bata do charges bata do', 'consulting agency'],
      // Vacuum suction/dust workflow.
      ['Vacuum design kar do mere office ke liye, suction dust ke liye charges bata do', 'consulting agency'],
      ['Vacuum bana do mere company ke liye, watt voltage bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Stove design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Dishwasher design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Freezer bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Vacuum design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Stove design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Dishwasher design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein stove design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Dishwasher template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Freezer design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Vacuum design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Stove design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a stove for my company? Tool price kya hai?',
      'Dishwasher kaise banaoon apni shop ke liye, tool price kya hai?',
      'Freezer design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now stove/dishwasher/freezer/vacuum for visitor own company/shop stays absolute', () => {
  it.each([
    ['Stove design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design dishwashers for my store, price bhi bata do', 'ecommerce'],
    ['Freezer bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create vacuums for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka stove bana do, fee bhi bata do', 'consulting agency'],
    ['Dishwasher generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Desk design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Kettle design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye stove bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye stove bana do, service fee kitni hai?',
      responseText: 'Stove ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
