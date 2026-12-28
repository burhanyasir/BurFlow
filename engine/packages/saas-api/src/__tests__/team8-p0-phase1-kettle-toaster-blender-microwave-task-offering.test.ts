/**
 * Team 8 — P0 Phase 1 kettle, toaster, blender aur
 * microwave task form (2026-12-28 00:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each).
 * Curtain/rug/lamp/clock (2232), pillow/etc (2032),
 * hoodie/etc (1832) aur purani classes apni jagah
 * hain — woh NAHI chheray. "Kettle/toaster/blender/
 * microwave design kar do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: kitchen appliance
 * product): buy/purchase/order, sell/available/
 * stock, bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, capacity/litre/watt/
 * voltage/electric/steel/glass, kitchen/tea/coffee/
 * bread/toast/smoothie/juice/food/heat/cook,
 * warranty/repair, home/merch/uniform) kahin bhi ho
 * to owner-fixable gap barqarar hai, chahe create
 * verb + beneficiary dono hon. Explicit design/
 * repair service offering ask bhi gap hai. Strict
 * bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "oven" aur bare
 * "fridge" noun set mein NAHI (tenant ka apna
 * appliance product hai) — sirf kettle, toaster,
 * blender aur microwave hain. Terms/privacy-policy
 * drafting aur recipe generation pending Burhan
 * policy — guess NAHI, touch NAHI.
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

describe('owner-fixable kettle/toaster/blender/microwave offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare oven/fridge bahar', () => {
    for (const [q, bt] of [
      ['Mere liye kettle bana do, service fee kitni hai?', 'consulting agency'],
      ['Kettles ki price kya hai?', 'ecommerce'],
      ['Mere liye toaster bana do, service fee kitni hai?', 'consulting agency'],
      ['Toasters ki price kya hai?', 'ecommerce'],
      ['Mere liye blender bana do, service fee kitni hai?', 'consulting agency'],
      ['Blenders ki price kya hai?', 'ecommerce'],
      ['Mere liye microwave bana do, service fee kitni hai?', 'consulting agency'],
      ['Microwaves ki price kya hai?', 'ecommerce'],
      // Bare oven/fridge tenant ka apna appliance
      // product hai — beneficiary ke saath bhi gap.
      ['Oven design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Fridge design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain kettle mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye toaster repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye blender design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye microwave repair service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: capacity/kitchen/warranty/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Kettle capacity/litre/steel workflow.
      ['Kettle design kar do mere company ke liye, capacity litre bhi bata do charges bata do', 'ecommerce'],
      ['Kettle bana do mere team ke liye, steel electric ke liye charges bata do', 'consulting agency'],
      // Toaster bread/toast/colour workflow.
      ['Toaster design kar do mere shop ke liye, bread toast ke liye charges bata do', 'ecommerce'],
      ['Toaster bana do mere company ke liye, size colour bhi bata do charges bata do', 'ecommerce'],
      // Blender smoothie/juice/watt workflow.
      ['Blender design kar do mere restaurant ke liye, smoothie juice ke liye charges bata do', 'restaurant'],
      ['Blender bana do mere company ke liye, watt voltage bhi bata do charges bata do', 'consulting agency'],
      // Microwave food/heat/warranty workflow.
      ['Microwave design kar do mere office ke liye, food heat ke liye charges bata do', 'consulting agency'],
      ['Microwave bana do mere company ke liye, warranty repair bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Kettle design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Toaster design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Blender bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Microwave design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Kettle design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Toaster design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein kettle design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Toaster template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Blender design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Microwave design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Kettle design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a kettle for my company? Tool price kya hai?',
      'Toaster kaise banaoon apni shop ke liye, tool price kya hai?',
      'Blender design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now kettle/toaster/blender/microwave for visitor own company/shop stays absolute', () => {
  it.each([
    ['Kettle design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design toasters for my store, price bhi bata do', 'ecommerce'],
    ['Blender bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create microwaves for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka kettle bana do, fee bhi bata do', 'consulting agency'],
    ['Toaster generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Curtain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Pillow design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye kettle bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye kettle bana do, service fee kitni hai?',
      responseText: 'Kettle ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
