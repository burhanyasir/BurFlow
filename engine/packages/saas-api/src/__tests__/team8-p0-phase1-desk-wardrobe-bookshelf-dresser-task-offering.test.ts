/**
 * Team 8 — P0 Phase 1 desk, wardrobe, bookshelf aur
 * dresser task form (2026-12-28 02:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each).
 * Kettle/toaster/blender/microwave (0032),
 * curtain/rug/lamp/clock (2232), pillow/etc (2032),
 * hoodie/etc (1832) aur purani classes apni jagah
 * hain — woh NAHI chheray. "Desk/wardrobe/bookshelf/
 * dresser design kar do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: furniture product):
 * buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, wood/drawer/shelf/
 * storage/dimension/assembly, bedroom/living/study,
 * warranty/repair, home/merch/uniform) kahin bhi ho
 * to owner-fixable gap barqarar hai, chahe create
 * verb + beneficiary dono hon. Explicit design/
 * repair service offering ask bhi gap hai. Strict
 * bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "sofa", bare "bed",
 * bare "chair" aur bare "carpet" noun set mein NAHI
 * (purani classes mein tenant ka apna furniture
 * product keh kar deliberately bahar rakhe gaye) —
 * sirf desk, wardrobe, bookshelf aur dresser hain.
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

describe('owner-fixable desk/wardrobe/bookshelf/dresser offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare sofa/bed/chair/carpet bahar', () => {
    for (const [q, bt] of [
      ['Mere liye desk bana do, service fee kitni hai?', 'consulting agency'],
      ['Desks ki price kya hai?', 'ecommerce'],
      ['Mere liye wardrobe bana do, service fee kitni hai?', 'consulting agency'],
      ['Wardrobes ki price kya hai?', 'ecommerce'],
      ['Mere liye bookshelf bana do, service fee kitni hai?', 'consulting agency'],
      ['Bookshelves ki price kya hai?', 'ecommerce'],
      ['Mere liye dresser bana do, service fee kitni hai?', 'consulting agency'],
      ['Dressers ki price kya hai?', 'ecommerce'],
      // Bare sofa/bed/chair/carpet tenant ka apna
      // furniture product hai — beneficiary ke saath
      // bhi gap.
      ['Sofa design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Bed design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      ['Chair design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Carpet design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain desk mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye wardrobe repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye bookshelf design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye dresser repair service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: wood/drawer/shelf/bedroom/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Desk wood/drawer workflow.
      ['Desk design kar do mere company ke liye, wood drawer bhi bata do charges bata do', 'ecommerce'],
      ['Desk bana do mere team ke liye, size colour ke liye charges bata do', 'consulting agency'],
      // Wardrobe storage/bedroom workflow.
      ['Wardrobe design kar do mere shop ke liye, storage bedroom ke liye charges bata do', 'ecommerce'],
      ['Wardrobe bana do mere company ke liye, dimension assembly bhi bata do charges bata do', 'ecommerce'],
      // Bookshelf shelf/study workflow.
      ['Bookshelf design kar do mere restaurant ke liye, shelf study ke liye charges bata do', 'restaurant'],
      ['Bookshelf bana do mere company ke liye, material warranty bhi bata do charges bata do', 'consulting agency'],
      // Dresser drawer/living workflow.
      ['Dresser design kar do mere office ke liye, drawer living ke liye charges bata do', 'consulting agency'],
      ['Dresser bana do mere company ke liye, warranty repair bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Desk design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Wardrobe design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Bookshelf bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Dresser design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Desk design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Wardrobe design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein desk design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Wardrobe template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Bookshelf design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Dresser design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Desk design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a desk for my company? Tool price kya hai?',
      'Wardrobe kaise banaoon apni shop ke liye, tool price kya hai?',
      'Bookshelf design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now desk/wardrobe/bookshelf/dresser for visitor own company/shop stays absolute', () => {
  it.each([
    ['Desk design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design wardrobes for my store, price bhi bata do', 'ecommerce'],
    ['Bookshelf bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create dressers for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka desk bana do, fee bhi bata do', 'consulting agency'],
    ['Wardrobe generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Kettle design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Curtain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye desk bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye desk bana do, service fee kitni hai?',
      responseText: 'Desk ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
