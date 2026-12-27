/**
 * Team 8 — P0 Phase 1 catalogue, magazine, planner,
 * journal, notebook, diary aur bookmark task form
 * (2026-12-27 14:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (catalogue sirf decline-form
 * regex aur comments mein hai, catalogue-copy service
 * apni newsletter/jobdesc class mein gap hai).
 * Gift-card/coupon/voucher (1353), wireframe/
 * prototype/floor-plan (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832), calendar/
 * etc (0753), sticker/label/packaging (0653), menu-
 * card (0632), letterhead/signage (0553) aur poster/
 * banner apni classes mein hain — woh NAHI chheray.
 * "Catalogue/magazine/planner/journal/notebook/diary/
 * bookmark bana do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (is slice ki
 * shart — notebook/diary/planner/journal/bookmark
 * tenant-product-heavy hain, catalogue/magazine
 * tenant ki apni listing/publication hain): buy/
 * purchase/order, sell/available/stock, bulk/
 * quantity/wholesale, delivery/shipping, discount/
 * checkout, subscription/issue/edition, product
 * listing/inventory, admin/dashboard, ya SaaS
 * feature/tool/template/workflow ka lafz kahin bhi
 * ho to owner-fixable gap barqarar hai, chahe create
 * verb + beneficiary dono hon — "notebook bana do
 * mere company ke liye, bulk order price bhi bata
 * do", "catalogue bana do mere shop ke liye,
 * products ki price list bhi laga do" aur "magazine
 * design kar do mere company ke liye, subscription
 * price bhi bata do" absolute NAHI. Explicit design/
 * printing service offering ask bhi gap hai.
 * Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "book" aur bare
 * "plan" noun set mein NAHI (tenant ka apna product/
 * plan hai) — sirf catalogue/catalog, magazine,
 * planner, journal, notebook, diary aur bookmark
 * hain. Keychain/medal/plaque/canvas/stamp/seal/
 * qr-code/barcode aur trophy/mug/t-shirt/lanyard
 * tenant-product/workflow-heavy, bahar. Terms/
 * privacy-policy drafting aur recipe generation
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

describe('owner-fixable catalogue/magazine/planner/journal/notebook/diary/bookmark offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare book/plan', () => {
    for (const [q, bt] of [
      ['Mere liye catalogue bana do, service fee kitni hai?', 'consulting agency'],
      ['Catalogues ki price kya hai?', 'ecommerce'],
      ['Mere liye magazine bana do, service fee kitni hai?', 'consulting agency'],
      ['Magazines ki price kya hai?', 'ecommerce'],
      ['Mere liye planner bana do, service fee kitni hai?', 'consulting agency'],
      ['Planners ki price kya hai?', 'ecommerce'],
      ['Mere liye journal bana do, service fee kitni hai?', 'consulting agency'],
      ['Notebooks ki price kya hai?', 'ecommerce'],
      ['Mere liye diary bana do, service fee kitni hai?', 'consulting agency'],
      ['Bookmarks ki price kya hai?', 'ecommerce'],
      // Bare book/plan tenant ka apna product/plan
      // hai — beneficiary ke saath bhi gap.
      ['Book bana do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Plan bana do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing service: beneficiary
      // hai, perform-now nahi.
      ['Design karte hain catalogue mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye notebook printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye magazine design service dete hain, price kya hai?', 'consulting agency'],
      // Keychain/medal/plaque/canvas/stamp/seal/
      // qr-code/barcode ab apni strict-guard class
      // (1553) mein hain. Trophy/mug tenant-product-
      // heavy — bahar.
      ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Mug design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: order/bulk/listing/subscription create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Buy/purchase/order/bulk product workflow.
      ['Notebook bana do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Diary design kar do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Bookmark bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Planner bana do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      // Sell/available/stock/delivery workflow.
      ['Notebook design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Journal bana do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Catalogue listing / inventory workflow.
      ['Catalogue bana do mere shop ke liye, products ki price list bhi laga do', 'ecommerce'],
      ['Catalog design kar do mere store ke liye, inventory update bhi kar do charges bata do', 'ecommerce'],
      // Magazine subscription/issue workflow.
      ['Magazine design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
      ['Journal bana do mere office ke liye, naya issue kab ayega charges bhi bata do', 'ecommerce'],
      // Discount/checkout/admin/SaaS feature workflow.
      ['Admin panel mein catalogue create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Planner template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Notebook feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Bookmark bana do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a catalogue for my company? Tool price kya hai?',
      'Notebook kaise banaoon apni shop ke liye, tool price kya hai?',
      'Magazine design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now catalogue/magazine/planner/journal/notebook/diary/bookmark for visitor own company/shop stays absolute', () => {
  it.each([
    ['Catalogue bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design catalogs for my store, price bhi bata do', 'ecommerce'],
    ['Magazine design kar do mere company ke liye, price bhi bata do', 'consulting agency'],
    ['Create planners for my client, price bhi bata do', 'ecommerce'],
    ['Journal bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere office ka notebook bana do, fee bhi bata do', 'consulting agency'],
    ['Diary design kar do mere store ke liye, charges bhi bata do', 'ecommerce'],
    ['Bookmark bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Gift card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Wireframe bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye catalogue bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye catalogue bana do, service fee kitni hai?',
      responseText: 'Catalogue ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
