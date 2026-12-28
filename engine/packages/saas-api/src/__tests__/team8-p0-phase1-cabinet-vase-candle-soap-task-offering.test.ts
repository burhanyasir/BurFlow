/**
 * Team 8 — P0 Phase 1 cabinet, vase, candle aur
 * soap task form (2026-12-28 06:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each, tests mein
 * bhi 0). Stove/dishwasher/freezer/vacuum (0432),
 * desk/wardrobe/bookshelf/dresser (0232),
 * kettle/toaster/blender/microwave (0032),
 * curtain/rug/lamp/clock (2232) aur purani classes
 * apni jagah hain — woh NAHI chheray. "Cabinet/
 * vase/candle/soap design kar do mere company/shop
 * ke liye, charges?" decline par pricing/general
 * owner gap pollute karta tha jo owner fix nahi
 * kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: furniture/home-decor/
 * personal-care product): buy/purchase/order,
 * sell/available/stock, bulk/quantity/wholesale,
 * delivery/shipping, discount/checkout,
 * subscription, price/product list,
 * listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, wood/wooden/shelf/
 * drawer/door/hinge/storage/kitchen, flower/floral/
 * bouquet/ceramic/clay/glass, wax/scent/fragrance/
 * wick/flame/jar, bar/handmade/skin/organic,
 * warranty/repair, home/merch/uniform) kahin bhi ho
 * to owner-fixable gap barqarar hai, chahe create
 * verb + beneficiary dono hon. Explicit design/repair
 * service offering ask bhi gap hai. Strict bar wahi:
 * create/design verb + noun + OWN_DOC_BENEFICIARY
 * (incl. mere office ka form). Tenant ki apni
 * service/offering, price alone aur how-to/kaise gap
 * barqarar. Terms/privacy-policy drafting aur recipe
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

describe('owner-fixable cabinet/vase/candle/soap offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye cabinet bana do, service fee kitni hai?', 'consulting agency'],
      ['Cabinets ki price kya hai?', 'ecommerce'],
      ['Mere liye vase bana do, service fee kitni hai?', 'consulting agency'],
      ['Vases ki price kya hai?', 'ecommerce'],
      ['Mere liye candle bana do, service fee kitni hai?', 'consulting agency'],
      ['Candles ki price kya hai?', 'ecommerce'],
      ['Mere liye soap bana do, service fee kitni hai?', 'consulting agency'],
      ['Soaps ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain cabinet mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye vase repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye candle design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye soap design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: shelf/flower/wax/handmade/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Cabinet shelf/drawer workflow.
      ['Cabinet design kar do mere company ke liye, shelf drawer bhi bata do charges bata do', 'ecommerce'],
      ['Cabinet bana do mere team ke liye, wood colour ke liye charges bata do', 'consulting agency'],
      // Vase flower/ceramic workflow.
      ['Vase design kar do mere shop ke liye, flower bouquet ke liye charges bata do', 'ecommerce'],
      ['Vase bana do mere company ke liye, ceramic size bhi bata do charges bata do', 'ecommerce'],
      // Candle wax/scent workflow.
      ['Candle design kar do mere store ke liye, wax scent ke liye charges bata do', 'ecommerce'],
      ['Candle bana do mere company ke liye, material jar bhi bata do charges bata do', 'consulting agency'],
      // Soap handmade/skin workflow.
      ['Soap design kar do mere office ke liye, handmade skin ke liye charges bata do', 'consulting agency'],
      ['Soap bana do mere company ke liye, fragrance organic bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Cabinet design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Vase design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Candle bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Soap design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Cabinet design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Vase design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein cabinet design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Vase template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Candle design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Soap design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Cabinet design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a cabinet for my company? Tool price kya hai?',
      'Vase kaise banaoon apni shop ke liye, tool price kya hai?',
      'Candle design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now cabinet/vase/candle/soap for visitor own company/shop stays absolute', () => {
  it.each([
    ['Cabinet design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design vases for my store, price bhi bata do', 'ecommerce'],
    ['Candle bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create soaps for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka cabinet bana do, fee bhi bata do', 'consulting agency'],
    ['Vase generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Stove design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Desk design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye cabinet bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye cabinet bana do, service fee kitni hai?',
      responseText: 'Cabinet ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
