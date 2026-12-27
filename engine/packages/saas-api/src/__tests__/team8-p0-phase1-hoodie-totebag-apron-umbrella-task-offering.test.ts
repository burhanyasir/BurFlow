/**
 * Team 8 — P0 Phase 1 hoodie, tote-bag, apron aur
 * umbrella task form (2026-12-27 18:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 each; deferred
 * nouns khatam record hai). Trophy/mug/t-shirt/
 * lanyard (1753), flowchart/etc (1632), keychain/etc
 * (1553), catalogue/etc (1432), gift-card/etc (1353),
 * wireframe/etc (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832), calendar/
 * etc (0753), sticker/label/packaging, menu-card,
 * letterhead/signage aur poster/banner apni classes
 * mein hain — woh NAHI chheray. "Hoodie/tote-bag/
 * apron/umbrella design kar do mere company/shop ke
 * liye, charges?" decline par pricing/general owner
 * gap pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (ye sab
 * tenant-product-heavy hain: hoodie/apron apparel
 * merch, tote-bag store merch, umbrella weather/
 * promo product): buy/purchase/order, sell/
 * available/stock, bulk/quantity/wholesale, delivery/
 * shipping, discount/checkout, subscription, price/
 * product list, listing/inventory, admin/dashboard,
 * SaaS feature/tool/template/workflow, ya noun-
 * specific workflow lafz (customize/personalize/
 * print/photo/logo/embroidery, size/colour/material/
 * fabric, merch/uniform, kitchen/chef, rain/weather/
 * waterproof, grocery/shopping) kahin bhi ho to
 * owner-fixable gap barqarar hai, chahe create verb +
 * beneficiary dono hon. Explicit design/printing/
 * embroidery service offering ask bhi gap hai. Strict
 * bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "bag" aur bare
 * "jacket" noun set mein NAHI (tenant ka apna product
 * hai) — sirf hoodie, tote-bag/tote bag, apron aur
 * umbrella hain. Terms/privacy-policy drafting aur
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

describe('owner-fixable hoodie/tote-bag/apron/umbrella offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare bag/jacket bahar', () => {
    for (const [q, bt] of [
      ['Mere liye hoodie bana do, service fee kitni hai?', 'consulting agency'],
      ['Hoodies ki price kya hai?', 'ecommerce'],
      ['Mere liye tote bag bana do, service fee kitni hai?', 'consulting agency'],
      ['Tote bags ki price kya hai?', 'ecommerce'],
      ['Mere liye apron bana do, service fee kitni hai?', 'consulting agency'],
      ['Aprons ki price kya hai?', 'ecommerce'],
      ['Mere liye umbrella bana do, service fee kitni hai?', 'consulting agency'],
      ['Umbrellas ki price kya hai?', 'ecommerce'],
      // Bare bag/jacket tenant ka apna product hai —
      // beneficiary ke saath bhi gap.
      ['Bag design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Jacket design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing/embroidery service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain hoodie mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye tote-bag printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye apron embroidery service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye umbrella design service dete hain, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: print/size/kitchen/rain/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Hoodie size/colour/fabric/uniform workflow.
      ['Hoodie design kar do mere company ke liye, size colour bhi bata do charges bata do', 'ecommerce'],
      ['Hoodie bana do mere team ke liye, cotton fabric uniform ke liye charges bata do', 'consulting agency'],
      // Tote-bag customize/print/grocery merch workflow.
      ['Tote bag design kar do mere shop ke liye, customize print bhi kar do charges bata do', 'ecommerce'],
      ['Tote-bag bana do mere company ke liye, grocery shopping merch ke liye charges bata do', 'ecommerce'],
      // Apron kitchen/chef/embroidery workflow.
      ['Apron design kar do mere restaurant ke liye, chef kitchen ke liye charges bata do', 'restaurant'],
      // Logo form pehle se creative class mein absolute
      // hai — yahan sirf embroidery guard pin hai.
      ['Apron bana do mere company ke liye, embroidery bhi kar do charges bata do', 'consulting agency'],
      // Umbrella rain/weather/waterproof workflow.
      ['Umbrella design kar do mere office ke liye, rain waterproof bhi ho charges bata do', 'consulting agency'],
      ['Umbrella bana do mere company ke liye, monsoon waterproof ke liye charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Hoodie design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Tote bag design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Apron bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Umbrella design kar do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Hoodie design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Tote-bag design kar do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin panel mein hoodie create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Tote bag template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Apron feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Umbrella design kar do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Hoodie design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a hoodie for my company? Tool price kya hai?',
      'Tote bag kaise banaoon apni shop ke liye, tool price kya hai?',
      'Apron design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now hoodie/tote-bag/apron/umbrella for visitor own company/shop stays absolute', () => {
  it.each([
    ['Hoodie design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design tote bags for my store, price bhi bata do', 'ecommerce'],
    ['Apron bana do mere team ke liye, price bhi bata do', 'consulting agency'],
    ['Create umbrellas for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka hoodie bana do, fee bhi bata do', 'consulting agency'],
    ['Umbrella generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Flowchart design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye hoodie bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye hoodie bana do, service fee kitni hai?',
      responseText: 'Hoodie ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
