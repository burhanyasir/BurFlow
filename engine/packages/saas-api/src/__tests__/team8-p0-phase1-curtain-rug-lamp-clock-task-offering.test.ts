/**
 * Team 8 — P0 Phase 1 curtain, rug, lamp aur clock
 * task form (2026-12-27 22:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each). Pillow/
 * etc (2032), hoodie/etc (1832), trophy/etc (1753),
 * flowchart/etc (1632), keychain/etc (1553),
 * catalogue/etc (1432) aur purani classes apni jagah
 * hain — woh NAHI chheray. "Curtain/rug/lamp/clock
 * design kar do mere company/shop ke liye, charges?"
 * decline par pricing/general owner gap pollute karta
 * tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: curtain/rug home-decor
 * product, lamp lighting product, clock wall/home
 * product): buy/purchase/order, sell/available/stock,
 * bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo/embroidery, size/colour/material/fabric/
 * cotton, window/room/living/bedroom/decor/home,
 * floor/wash/care, light/bulb/shade/brightness,
 * wall/time/alarm, installation/fitting,
 * merch/uniform) kahin bhi ho to owner-fixable gap
 * barqarar hai, chahe create verb + beneficiary dono
 * hon. Explicit design/printing/installation service
 * offering ask bhi gap hai. Strict bar wahi:
 * create/design verb + noun + OWN_DOC_BENEFICIARY
 * (incl. mere office ka form). Tenant ki apni
 * service/offering, price alone aur how-to/kaise gap
 * barqarar. Bare "carpet" aur bare "chair" noun set
 * mein NAHI (tenant ka apna cleaning/furniture
 * product hai) — sirf curtain, rug, lamp aur clock
 * hain. Terms/privacy-policy drafting aur recipe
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

describe('owner-fixable curtain/rug/lamp/clock offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare carpet/chair bahar', () => {
    for (const [q, bt] of [
      ['Mere liye curtain bana do, service fee kitni hai?', 'consulting agency'],
      ['Curtains ki price kya hai?', 'ecommerce'],
      ['Mere liye rug bana do, service fee kitni hai?', 'consulting agency'],
      ['Rugs ki price kya hai?', 'ecommerce'],
      ['Mere liye lamp bana do, service fee kitni hai?', 'consulting agency'],
      ['Lamps ki price kya hai?', 'ecommerce'],
      ['Mere liye clock bana do, service fee kitni hai?', 'consulting agency'],
      ['Clocks ki price kya hai?', 'ecommerce'],
      // Bare carpet/chair tenant ka apna cleaning/
      // furniture product hai — beneficiary ke saath
      // bhi gap.
      ['Carpet design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Chair design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing/installation service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain curtain mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye rug printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye lamp design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye clock installation service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: window/floor/light/wall/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Curtain size/colour/window/fabric workflow.
      ['Curtain design kar do mere company ke liye, size colour bhi bata do charges bata do', 'ecommerce'],
      ['Curtain bana do mere team ke liye, window fabric ke liye charges bata do', 'consulting agency'],
      // Rug customize/print/floor/decor workflow.
      ['Rug design kar do mere shop ke liye, customize print bhi kar do charges bata do', 'ecommerce'],
      ['Rug bana do mere company ke liye, floor decor merch ke liye charges bata do', 'ecommerce'],
      // Lamp bedroom/light/shade workflow.
      ['Lamp design kar do mere restaurant ke liye, bedroom light ke liye charges bata do', 'restaurant'],
      ['Lamp bana do mere company ke liye, shade brightness bhi bata do charges bata do', 'consulting agency'],
      // Clock wall/time/material workflow.
      ['Clock design kar do mere office ke liye, wall time alarm ke liye charges bata do', 'consulting agency'],
      ['Clock bana do mere company ke liye, material colour bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Curtain design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Rug design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Lamp bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Clock design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Curtain design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Rug design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein curtain design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Rug template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Lamp design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Clock design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Curtain design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a curtain for my company? Tool price kya hai?',
      'Rug kaise banaoon apni shop ke liye, tool price kya hai?',
      'Lamp design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now curtain/rug/lamp/clock for visitor own company/shop stays absolute', () => {
  it.each([
    ['Curtain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design rugs for my store, price bhi bata do', 'ecommerce'],
    ['Lamp bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create clocks for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka curtain bana do, fee bhi bata do', 'consulting agency'],
    ['Rug generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Pillow design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Hoodie design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye curtain bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye curtain bana do, service fee kitni hai?',
      responseText: 'Curtain ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
