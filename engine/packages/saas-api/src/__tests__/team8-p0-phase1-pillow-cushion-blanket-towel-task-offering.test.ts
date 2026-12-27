/**
 * Team 8 — P0 Phase 1 pillow, cushion, blanket aur
 * towel task form (2026-12-27 20:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each; sup1832
 * hoodie/tote-bag/apron/umbrella ke baad deferred
 * nouns khatam record hai). Hoodie/etc (1832),
 * trophy/etc (1753), flowchart/etc (1632), keychain/
 * etc (1553), catalogue/etc (1432) aur purani classes
 * apni jagah hain — woh NAHI chheray. "Pillow/
 * cushion/blanket/towel design kar do mere company/
 * shop ke liye, charges?" decline par pricing/general
 * owner gap pollute karta tha jo owner fix nahi kar
 * sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: pillow/cushion/blanket
 * home-textile/bedding product, towel bath/hotel/gym
 * product): buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo/embroidery, size/colour/material/fabric/
 * cotton, bedding/bedroom/sofa/decor, sleep/comfort,
 * bath/beach/gym/hotel/spa, wash/care, merch/uniform)
 * kahin bhi ho to owner-fixable gap barqarar hai,
 * chahe create verb + beneficiary dono hon. Explicit
 * design/printing/embroidery service offering ask bhi
 * gap hai. Strict bar wahi: create/design verb + noun
 * + OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "bed" aur bare
 * "sofa" noun set mein NAHI (tenant ka apna furniture
 * product hai) — sirf pillow, cushion, blanket aur
 * towel hain. Terms/privacy-policy drafting aur
 * recipe generation pending Burhan policy — guess
 * NAHI, touch NAHI.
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

describe('owner-fixable pillow/cushion/blanket/towel offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare bed/sofa bahar', () => {
    for (const [q, bt] of [
      ['Mere liye pillow bana do, service fee kitni hai?', 'consulting agency'],
      ['Pillows ki price kya hai?', 'ecommerce'],
      ['Mere liye cushion bana do, service fee kitni hai?', 'consulting agency'],
      ['Cushions ki price kya hai?', 'ecommerce'],
      ['Mere liye blanket bana do, service fee kitni hai?', 'consulting agency'],
      ['Blankets ki price kya hai?', 'ecommerce'],
      ['Mere liye towel bana do, service fee kitni hai?', 'consulting agency'],
      ['Towels ki price kya hai?', 'ecommerce'],
      // Bare bed/sofa tenant ka apna furniture product
      // hai — beneficiary ke saath bhi gap.
      ['Bed design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Sofa design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing/embroidery service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain pillow mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye cushion printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye blanket embroidery service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye towel design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: print/size/bedding/bath/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Pillow size/colour/fabric/sleep workflow.
      ['Pillow design kar do mere company ke liye, size colour bhi bata do charges bata do', 'ecommerce'],
      ['Pillow bana do mere team ke liye, cotton fabric sleep comfort ke liye charges bata do', 'consulting agency'],
      // Cushion customize/print/sofa decor workflow.
      ['Cushion design kar do mere shop ke liye, customize print bhi kar do charges bata do', 'ecommerce'],
      ['Cushion bana do mere company ke liye, sofa decor merch ke liye charges bata do', 'ecommerce'],
      // Blanket bedroom/bedding/embroidery workflow.
      ['Blanket design kar do mere restaurant ke liye, bedroom bedding ke liye charges bata do', 'restaurant'],
      ['Blanket bana do mere company ke liye, embroidery bhi kar do charges bata do', 'consulting agency'],
      // Towel bath/hotel/gym/wash workflow.
      ['Towel design kar do mere office ke liye, bath hotel ke liye charges bata do', 'consulting agency'],
      ['Towel bana do mere company ke liye, gym wash care ke liye charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Pillow design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Cushion design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Blanket bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Towel design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Pillow design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Cushion design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin panel mein pillow create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Cushion template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Blanket feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Towel design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Pillow design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a pillow for my company? Tool price kya hai?',
      'Cushion kaise banaoon apni shop ke liye, tool price kya hai?',
      'Blanket design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now pillow/cushion/blanket/towel for visitor own company/shop stays absolute', () => {
  it.each([
    ['Pillow design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design cushions for my store, price bhi bata do', 'ecommerce'],
    ['Blanket bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create towels for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka pillow bana do, fee bhi bata do', 'consulting agency'],
    ['Towel generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Hoodie design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye pillow bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye pillow bana do, service fee kitni hai?',
      responseText: 'Pillow ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
