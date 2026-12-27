/**
 * Team 8 — P0 Phase 1 keychain, medal, plaque,
 * canvas, stamp, seal, qr-code aur barcode task form
 * (2026-12-27 15:53 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (sirf catalogue class ke
 * comments mein deferred likhay thay). Catalogue/etc
 * (1432), gift-card/coupon/voucher (1353), wireframe/
 * prototype/floor-plan (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832), calendar/
 * etc (0753), sticker/label/packaging (0653), menu-
 * card (0632), letterhead/signage (0553) aur poster/
 * banner apni classes mein hain — woh NAHI chheray.
 * "Keychain/medal/plaque/canvas/stamp/seal/qr-code/
 * barcode bana do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (is slice ki
 * shart — ye sab tenant-product/workflow-heavy hain:
 * keychain/medal/plaque/canvas tenant ka product,
 * stamp/seal approval/document workflow, qr-code/
 * barcode payment/scan/inventory workflow): buy/
 * purchase/order, sell/available/stock, bulk/
 * quantity/wholesale, delivery/shipping, discount/
 * checkout, subscription, price/product list,
 * listing/inventory, admin/dashboard, SaaS feature/
 * tool/template/workflow, ya noun-specific workflow
 * lafz (scan/payment/menu/sku/tracking, engraving/
 * customize, photo-print, whiteboard, approval/
 * verification/duty) kahin bhi ho to owner-fixable
 * gap barqarar hai, chahe create verb + beneficiary
 * dono hon — "keychain design kar do mere company ke
 * liye, bulk order price bhi bata do", "qr code bana
 * do mere shop ke liye, payment scan ke liye charges
 * bata do" aur "barcode generate kar do mere store
 * ke liye, inventory sku bhi laga do" absolute NAHI.
 * Explicit design/printing/engraving service offering
 * ask bhi gap hai. Strict bar wahi: create/design
 * verb + noun + OWN_DOC_BENEFICIARY (incl. mere office
 * ka form). Tenant ki apni service/offering, price
 * alone aur how-to/kaise gap barqarar. Bare "key" aur
 * bare "code" noun set mein NAHI (tenant ka apna
 * product/workflow hai) — sirf keychain/key-chain,
 * medal, plaque, canvas, stamp, seal, qr-code aur
 * barcode/bar-code hain. Trophy/mug/t-shirt/lanyard
 * tenant-product-heavy, bahar (Burhan policy). Terms/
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

describe('owner-fixable keychain/medal/plaque/canvas/stamp/seal/qr-code/barcode offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare key/code, trophy/mug/t-shirt/lanyard bahar', () => {
    for (const [q, bt] of [
      ['Mere liye keychain bana do, service fee kitni hai?', 'consulting agency'],
      ['Keychains ki price kya hai?', 'ecommerce'],
      ['Mere liye medal bana do, service fee kitni hai?', 'consulting agency'],
      ['Medals ki price kya hai?', 'ecommerce'],
      ['Mere liye plaque bana do, service fee kitni hai?', 'consulting agency'],
      ['Plaques ki price kya hai?', 'ecommerce'],
      ['Mere liye canvas bana do, service fee kitni hai?', 'consulting agency'],
      ['Canvas ki price kya hai?', 'ecommerce'],
      ['Mere liye stamp bana do, service fee kitni hai?', 'consulting agency'],
      ['Stamps ki price kya hai?', 'ecommerce'],
      ['Mere liye seal bana do, service fee kitni hai?', 'consulting agency'],
      ['Seals ki price kya hai?', 'ecommerce'],
      ['Mere liye qr code bana do, service fee kitni hai?', 'consulting agency'],
      ['Qr codes ki price kya hai?', 'ecommerce'],
      ['Mere liye barcode bana do, service fee kitni hai?', 'consulting agency'],
      ['Barcodes ki price kya hai?', 'ecommerce'],
      // Bare key/code tenant ka apna product/workflow
      // hai — beneficiary ke saath bhi gap.
      ['Key design kar do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Code bana do mere shop ke liye, price bhi bata do', 'saas software'],
      // Tenant design/printing/engraving service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain keychain mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye medal engraving service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye canvas printing service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye stamp design service dete hain, price kya hai?', 'consulting agency'],
      // Trophy/mug/t-shirt/lanyard tenant-product-
      // heavy — bahar, Burhan policy.
      ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Mug design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
      ['T-shirt design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Lanyard design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: order/bulk/payment-scan/inventory/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Buy/purchase/order/bulk product workflow.
      ['Keychain design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Medal bana do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Plaque design kar do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Canvas bana do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      // Sell/available/stock/delivery workflow.
      ['Stamp design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Seal bana do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Qr-code payment/scan/menu workflow.
      ['Qr code bana do mere shop ke liye, payment scan ke liye charges bata do', 'ecommerce'],
      ['Qr-code generate kar do mere restaurant ke liye, menu par lagana hai charges bata do', 'restaurant'],
      // Barcode inventory/sku/tracking workflow.
      ['Barcode generate kar do mere store ke liye, inventory sku bhi laga do charges bata do', 'ecommerce'],
      ['Bar code bana do mere company ke liye, tracking ke liye charges bata do', 'ecommerce'],
      // Canvas photo-print / whiteboard workflow,
      // stamp approval workflow, engraving/customize.
      ['Canvas design kar do mere shop ke liye, meri photo print bhi kar do charges bata do', 'ecommerce'],
      ['Canvas create kar do mere team ke liye, whiteboard par charges bhi bata do', 'saas software'],
      ['Stamp bana do mere office ke liye, approval verification ke liye charges bata do', 'consulting agency'],
      ['Medal design kar do mere company ke liye, naam engrave bhi kar do charges bata do', 'ecommerce'],
      ['Keychain bana do mere shop ke liye, customize karna hai charges bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin panel mein qr code create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Barcode template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Canvas feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Plaque bana do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Seal design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a canvas for my company? Tool price kya hai?',
      'Keychain kaise banaoon apni shop ke liye, tool price kya hai?',
      'Barcode generate kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now keychain/medal/plaque/canvas/stamp/seal/qr-code/barcode for visitor own company/shop stays absolute', () => {
  it.each([
    ['Keychain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design medals for my store, price bhi bata do', 'ecommerce'],
    ['Plaque bana do mere company ke liye, price bhi bata do', 'consulting agency'],
    ['Create canvas for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka stamp bana do, fee bhi bata do', 'consulting agency'],
    ['Seal design kar do mere store ke liye, charges bhi bata do', 'ecommerce'],
    ['Qr code bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Barcode generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Catalogue bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Gift card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye keychain bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye keychain bana do, service fee kitni hai?',
      responseText: 'Keychain ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
