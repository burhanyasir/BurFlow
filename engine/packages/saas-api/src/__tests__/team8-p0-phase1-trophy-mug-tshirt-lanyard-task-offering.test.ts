/**
 * Team 8 — P0 Phase 1 trophy, mug, t-shirt aur
 * lanyard task form (2026-12-27 17:53 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (sirf deferred comments).
 * Flowchart/etc (1632), keychain/etc (1553),
 * catalogue/etc (1432), gift-card/etc (1353),
 * wireframe/etc (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832),
 * calendar/etc (0753), sticker/label/packaging,
 * menu-card, letterhead/signage aur poster/banner
 * apni classes mein hain — woh NAHI chheray.
 * "Trophy/mug/t-shirt/lanyard design kar do mere
 * company/shop ke liye, charges?" decline par
 * pricing/general owner gap pollute karta tha jo
 * owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: trophy award product,
 * mug/t-shirt merch, lanyard id/access workflow):
 * buy/purchase/order, sell/available/stock, bulk/
 * quantity/wholesale, delivery/shipping, discount/
 * checkout, subscription, price/product list,
 * listing/inventory, admin/dashboard, SaaS feature/
 * tool/template/workflow, ya noun-specific workflow
 * lafz (engraving/customize/personalize/print/photo/
 * logo, size/colour/material/fabric, award/winner/
 * ceremony, coffee/tea, merch/uniform, badge/id/
 * access/security/pass) kahin bhi ho to owner-fixable
 * gap barqarar hai, chahe create verb + beneficiary
 * dono hon. Explicit design/printing/engraving
 * service offering ask bhi gap hai. Strict bar wahi:
 * create/design verb + noun + OWN_DOC_BENEFICIARY
 * (incl. mere office ka form). Tenant ki apni
 * service/offering, price alone aur how-to/kaise gap
 * barqarar. Bare "shirt" aur bare "cup" noun set mein
 * NAHI (tenant ka apna product hai) — sirf trophy/
 * trophies, mug, t-shirt/tee-shirt aur lanyard hain.
 * Terms/privacy-policy drafting aur recipe generation
 * pending Burhan policy — guess NAHI, touch NAHI.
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

describe('owner-fixable trophy/mug/t-shirt/lanyard offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare shirt/cup bahar', () => {
    for (const [q, bt] of [
      ['Mere liye trophy bana do, service fee kitni hai?', 'consulting agency'],
      ['Trophies ki price kya hai?', 'ecommerce'],
      ['Mere liye mug bana do, service fee kitni hai?', 'consulting agency'],
      ['Mugs ki price kya hai?', 'ecommerce'],
      ['Mere liye t-shirt bana do, service fee kitni hai?', 'consulting agency'],
      ['T-shirts ki price kya hai?', 'ecommerce'],
      ['Mere liye lanyard bana do, service fee kitni hai?', 'consulting agency'],
      ['Lanyards ki price kya hai?', 'ecommerce'],
      // Bare shirt/cup tenant ka apna product hai —
      // beneficiary ke saath bhi gap.
      ['Shirt design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Cup design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing/engraving service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain trophy mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye mug design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye t-shirt printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye lanyard design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: engraving/print/size/award/badge/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Trophy award/engraving workflow.
      ['Trophy design kar do mere company ke liye, winner ka naam engraving bhi kar do charges bata do', 'ecommerce'],
      ['Trophy bana do mere team ke liye, award ceremony ke liye charges bata do', 'consulting agency'],
      // Mug customize/print/coffee merch workflow.
      ['Mug design kar do mere shop ke liye, customize print bhi kar do charges bata do', 'ecommerce'],
      ['Mug bana do mere company ke liye, coffee merch ke liye charges bata do', 'ecommerce'],
      // T-shirt size/colour/fabric/uniform workflow.
      ['T-shirt design kar do mere company ke liye, size colour bhi bata do charges bata do', 'ecommerce'],
      ['Tee shirt bana do mere team ke liye, cotton fabric uniform ke liye charges bata do', 'consulting agency'],
      // Lanyard badge/id/access workflow.
      ['Lanyard design kar do mere office ke liye, id badge access bhi laga do charges bata do', 'consulting agency'],
      ['Lanyard bana do mere company ke liye, security pass ke liye charges bata do', 'consulting agency'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Trophy design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Mug design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['T-shirt bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Lanyard design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Mug design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['T-shirt design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin panel mein trophy create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Mug template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['T-shirt feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Lanyard design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Trophy design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a trophy for my company? Tool price kya hai?',
      'Mug kaise banaoon apni shop ke liye, tool price kya hai?',
      'T-shirt design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now trophy/mug/t-shirt/lanyard for visitor own company/shop stays absolute', () => {
  it.each([
    ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design mugs for my store, price bhi bata do', 'ecommerce'],
    ['T-shirt bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create lanyards for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka trophy bana do, fee bhi bata do', 'consulting agency'],
    ['Lanyard generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Flowchart design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Keychain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye trophy bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye trophy bana do, service fee kitni hai?',
      responseText: 'Trophy ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
