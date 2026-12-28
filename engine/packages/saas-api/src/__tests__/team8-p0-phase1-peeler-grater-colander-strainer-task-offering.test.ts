/**
 * Team 8 — P0 Phase 1 peeler, grater, colander aur
 * strainer task form (2026-12-28 14:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns (singular+plural)
 * turn-signals mein 0 each aur tests mein 0 each.
 * Ladle/spatula/tongs/whisk (1232), knife/jug/
 * teapot/chopsticks (1032), fork/napkin/coaster/
 * placemat (0832), basket/tray/bowl/spoon (0753),
 * cabinet/etc (0632), stove/etc (0432), desk/etc
 * (0232), kettle/etc (0032), curtain/etc (2232)
 * aur purani classes apni jagah hain — woh NAHI
 * chheray. "Peeler/grater/colander/strainer design
 * kar do mere company/shop ke liye, charges?"
 * decline par pricing/general owner gap pollute
 * karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: kitchen prep product):
 * buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, vegetable/potato/
 * swivel/julienne, cheese/box/rotary/microplane/
 * zest, pasta/enamel/perforated/draining, mesh/
 * flour/sink, stainless/steel/silicone/heat/
 * electric, warranty/repair, home/merch/uniform)
 * kahin bhi ho to owner-fixable gap barqarar hai,
 * chahe create verb + beneficiary dono hon.
 * Explicit design/repair service offering ask bhi
 * gap hai. Strict bar wahi: create/design verb +
 * noun + OWN_DOC_BENEFICIARY (incl. mere office ka
 * form). Tenant ki apni service/offering, price
 * alone aur how-to/kaise gap barqarar.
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

describe('owner-fixable peeler/grater/colander/strainer offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye peeler bana do, service fee kitni hai?', 'consulting agency'],
      ['Peelers ki price kya hai?', 'ecommerce'],
      ['Mere liye grater bana do, service fee kitni hai?', 'consulting agency'],
      ['Graters ki price kya hai?', 'ecommerce'],
      ['Mere liye colander bana do, service fee kitni hai?', 'consulting agency'],
      ['Colanders ki price kya hai?', 'ecommerce'],
      ['Mere liye strainer bana do, service fee kitni hai?', 'consulting agency'],
      ['Strainers ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain peeler mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye grater repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye colander design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye strainer design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: vegetable/cheese/pasta/mesh/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Peeler vegetable/potato workflow.
      ['Peeler design kar do mere company ke liye, vegetable potato bhi bata do charges bata do', 'ecommerce'],
      ['Peeler bana do mere team ke liye, swivel julienne colour ke liye charges bata do', 'consulting agency'],
      // Grater cheese/box workflow.
      ['Grater design kar do mere shop ke liye, cheese box ke liye charges bata do', 'ecommerce'],
      ['Grater bana do mere company ke liye, rotary microplane bhi bata do charges bata do', 'ecommerce'],
      // Colander pasta/enamel workflow.
      ['Colander design kar do mere store ke liye, pasta enamel ke liye charges bata do', 'ecommerce'],
      ['Colander bana do mere company ke liye, perforated draining bhi bata do charges bata do', 'consulting agency'],
      // Strainer mesh/flour workflow.
      ['Strainer design kar do mere office ke liye, mesh flour ke liye charges bata do', 'consulting agency'],
      ['Strainer bana do mere company ke liye, sink stainless bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Peeler design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Grater design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Colander bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Strainer design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Peeler design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Grater design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein peeler design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Grater template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Colander design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Strainer design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Peeler design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a peeler for my company? Tool price kya hai?',
      'Grater kaise banaoon apni shop ke liye, tool price kya hai?',
      'Strainer design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now peeler/grater/colander/strainer for visitor own company/shop stays absolute', () => {
  it.each([
    ['Peeler design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design graters for my store, price bhi bata do', 'ecommerce'],
    ['Colander bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create strainer for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka peeler bana do, fee bhi bata do', 'consulting agency'],
    ['Grater generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Ladle design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Knife design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye peeler bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye peeler bana do, service fee kitni hai?',
      responseText: 'Peeler ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
