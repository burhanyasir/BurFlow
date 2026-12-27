/**
 * Team 8 — P0 Phase 1 gift-card, coupon aur voucher
 * task form (2026-12-27 13:53 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein sirf
 * comments mein hain ("strict tenant-offering guard
 * pending"), kisi noun regex mein NAHI. Wireframe/
 * prototype/floor-plan (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832), calendar/
 * etc (0753), sticker/label/packaging (0653), menu-
 * card (0632), letterhead/signage (0553) aur poster/
 * banner (creative) apni classes mein hain — woh
 * NAHI chheray. "Gift card/coupon/voucher bana do
 * mere company/shop ke liye, charges?" decline par
 * pricing/general owner gap pollute karta tha jo
 * owner fix nahi kar sakta.
 *
 * Strict tenant-offering guard (is slice ki shart):
 * ye nouns tenant ki apni offering/order workflow
 * hain, is liye buy/purchase/order, redeem, balance,
 * expiry/validity, discount/checkout/apply, admin/
 * dashboard, sell/accept/available, denomination/
 * amount/value, top-up/reload, issue/activate, ya
 * SaaS feature/tool/template/workflow ka lafz kahin
 * bhi ho to owner-fixable gap barqarar hai, chahe
 * create verb + beneficiary dono hon — "gift card
 * create kar do mere customer ke liye, balance aur
 * expiry bhi bata do", "admin panel mein discount
 * coupon create kar do mere shop ke liye" aur
 * "coupon bana do mere shop ke liye, checkout par
 * redeem rules bata do" absolute NAHI. Explicit
 * design/printing service offering ask bhi gap hai.
 * Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "card" aur bare
 * "code" noun set mein NAHI (card/code tenant ka
 * apna product/workflow hai) — sirf gift-card,
 * gift-voucher, coupon (code), promo-code aur
 * voucher compounds hain. Trophy/mug/t-shirt/lanyard
 * tenant-product-heavy, bahar. Terms/privacy-policy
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

describe('owner-fixable gift-card/coupon/voucher offering / tenant workflow ask is a gap', () => {
  it('tenant service/offering/price alone, bare card/code', () => {
    for (const [q, bt] of [
      ['Mere liye gift card bana do, service fee kitni hai?', 'consulting agency'],
      ['Gift cards ki price kya hai?', 'ecommerce'],
      ['Mere liye coupon bana do, service fee kitni hai?', 'consulting agency'],
      ['Coupons ki price kya hai?', 'ecommerce'],
      ['Mere liye voucher bana do, service fee kitni hai?', 'consulting agency'],
      ['Vouchers ki price kya hai?', 'ecommerce'],
      // Bare card/code tenant ka apna product/workflow
      // hai — beneficiary ke saath bhi gap.
      ['Card bana do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Code bana do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/printing service: beneficiary
      // hai, perform-now nahi.
      ['Design karte hain gift card mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye coupon design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye voucher printing service dete hain, price kya hai?', 'consulting agency'],
      // Trophy/mug/t-shirt/lanyard tenant-product-
      // heavy — bahar.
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

  it('strict tenant-offering guard: buy/redeem/balance/expiry/discount-admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Buy/purchase/order workflow.
      ['Gift card create kar do mere customer ke liye, buy karne ka process bhi bata do', 'ecommerce'],
      ['Voucher bana do mere company ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Coupon bana do mere client ke liye, order par chalega price bhi bata do', 'ecommerce'],
      // Redeem/checkout/apply workflow.
      ['Coupon bana do mere shop ke liye, checkout par redeem rules bata do', 'ecommerce'],
      ['Gift card design kar do mere store ke liye, redeem kahan hoga charges bhi bata do', 'ecommerce'],
      ['Voucher create kar do mere customer ke liye, discount apply hoga price bhi bata do', 'ecommerce'],
      // Balance/expiry/validity.
      ['Gift card create kar do mere customer ke liye, balance aur expiry bhi bata do', 'ecommerce'],
      ['Voucher bana do mere company ke liye, expiry date kya hogi charges bhi bata do', 'ecommerce'],
      ['Coupon design kar do mere shop ke liye, validity kitni hogi price bhi bata do', 'ecommerce'],
      // Discount-admin / SaaS feature workflow.
      ['Admin panel mein discount coupon create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Coupon code create kar do mere store ke liye admin dashboard se, charges bhi bata do', 'saas software'],
      ['Gift card feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Voucher template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      // Sell/accept/denomination/issue workflow.
      ['Gift card bana do mere company ke liye, denomination aur amount bhi bata do', 'ecommerce'],
      ['Coupon create kar do mere shop ke liye, accept karte hain price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a gift card for my company? Tool price kya hai?',
      'Coupon kaise banaoon apni shop ke liye, tool price kya hai?',
      'Voucher design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now gift-card/coupon/voucher for visitor own company/shop stays absolute', () => {
  it.each([
    ['Gift card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design gift cards for my store, price bhi bata do', 'ecommerce'],
    ['Coupon design kar do mere shop ke liye, price bhi bata do', 'consulting agency'],
    ['Create coupons for my client, price bhi bata do', 'ecommerce'],
    ['Voucher bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere office ka voucher bana do, fee bhi bata do', 'consulting agency'],
    ['Gift voucher design kar do mere store ke liye, charges bhi bata do', 'ecommerce'],
    ['Promo code bana do mere shop ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Wireframe bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Storyboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye gift card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye gift card bana do, service fee kitni hai?',
      responseText: 'Gift card ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
