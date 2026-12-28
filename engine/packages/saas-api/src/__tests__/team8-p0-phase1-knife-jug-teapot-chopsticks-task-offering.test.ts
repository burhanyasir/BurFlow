/**
 * Team 8 — P0 Phase 1 knife, jug, teapot aur
 * chopsticks task form (2026-12-28 10:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each; tests mein
 * bhi 0 each siwaye teapot HTTP-418 code ke, jo noun
 * class nahi). Fork/napkin/coaster/placemat (0832),
 * basket/tray/bowl/spoon (0753), cabinet/etc (0632),
 * stove/etc (0432), desk/etc (0232), kettle/etc
 * (0032), curtain/etc (2232) aur purani classes apni
 * jagah hain — woh NAHI chheray. "Knife/jug/teapot/
 * chopsticks design kar do mere company/shop ke
 * liye, charges?" decline par pricing/general owner
 * gap pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: tableware/kitchen
 * product): buy/purchase/order, sell/available/
 * stock, bulk/quantity/wholesale, delivery/shipping,
 * discount/checkout, subscription, price/product
 * list, listing/inventory, admin/dashboard, SaaS
 * feature/tool/template/workflow, ya noun-specific
 * workflow lafz (customize/personalize/print/photo/
 * logo, size/colour/material, stainless/cutlery/
 * chef/blade/serrated/steak/carving/steel,
 * ceramic/glass/water/milk/spout/litre, porcelain/
 * infuser/tea/iron, bamboo/wooden/reusable/sushi/
 * disposable/lacquer, warranty/repair, home/merch/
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

describe('owner-fixable knife/jug/teapot/chopsticks offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye knife bana do, service fee kitni hai?', 'consulting agency'],
      ['Knives ki price kya hai?', 'ecommerce'],
      ['Mere liye jug bana do, service fee kitni hai?', 'consulting agency'],
      ['Jugs ki price kya hai?', 'ecommerce'],
      ['Mere liye teapot bana do, service fee kitni hai?', 'consulting agency'],
      ['Teapots ki price kya hai?', 'ecommerce'],
      ['Mere liye chopsticks bana do, service fee kitni hai?', 'consulting agency'],
      ['Chopsticks ki price kya hai?', 'ecommerce'],
      // Tenant design/repair service: beneficiary hai,
      // perform-now nahi.
      ['Design karte hain knife mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye jug repair service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye teapot design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye chopsticks design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: stainless/ceramic/porcelain/bamboo/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Knife stainless/cutlery workflow.
      ['Knife design kar do mere company ke liye, stainless cutlery bhi bata do charges bata do', 'ecommerce'],
      ['Knife bana do mere team ke liye, chef blade colour ke liye charges bata do', 'consulting agency'],
      // Jug ceramic/water workflow.
      ['Jug design kar do mere shop ke liye, ceramic water ke liye charges bata do', 'ecommerce'],
      ['Jug bana do mere company ke liye, glass milk bhi bata do charges bata do', 'ecommerce'],
      // Teapot porcelain/tea workflow.
      ['Teapot design kar do mere store ke liye, porcelain tea ke liye charges bata do', 'ecommerce'],
      ['Teapot bana do mere company ke liye, infuser iron bhi bata do charges bata do', 'consulting agency'],
      // Chopsticks bamboo/reusable workflow.
      ['Chopsticks design kar do mere office ke liye, bamboo reusable ke liye charges bata do', 'consulting agency'],
      ['Chopsticks bana do mere company ke liye, wooden sushi bhi bata do charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Knife design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Jug design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Teapot bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Chopsticks design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Knife design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Jug design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin dashboard mein knife design kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Jug template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Teapot design kar do mere company ke liye, feature bhi chahiye price kya hai?', 'saas software'],
      ['Chopsticks design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Knife design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a knife for my company? Tool price kya hai?',
      'Jug kaise banaoon apni shop ke liye, tool price kya hai?',
      'Teapot design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now knife/jug/teapot/chopsticks for visitor own company/shop stays absolute', () => {
  it.each([
    ['Knife design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design jugs for my store, price bhi bata do', 'ecommerce'],
    ['Teapot bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create chopsticks for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka knife bana do, fee bhi bata do', 'consulting agency'],
    ['Jug generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Fork design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Basket design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye knife bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye knife bana do, service fee kitni hai?',
      responseText: 'Knife ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
