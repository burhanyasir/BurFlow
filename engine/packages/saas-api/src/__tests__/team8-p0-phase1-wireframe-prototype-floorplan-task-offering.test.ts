/**
 * Team 8 — P0 Phase 1 wireframe, prototype aur
 * floor-plan task form (2026-12-27 11:53 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein sirf
 * comments mein hain ("extra guard design pending"),
 * kisi noun regex mein NAHI. Storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832),
 * calendar/etc (0753), sticker/label/packaging (0653),
 * menu-card (0632), letterhead/signage (0553) aur
 * poster/banner (creative) apni classes mein hain —
 * woh NAHI chheray. "Wireframe/prototype/floor plan
 * bana do mere company/shop/office ke liye, charges?"
 * decline par pricing/general owner gap pollute karta
 * tha jo owner fix nahi kar sakta.
 *
 * Extra guard (is slice ki shart): SaaS tenant ka apna
 * product workflow/feature/tool/template aur
 * architecture/real-estate tenant ki apni listing/
 * property asset owner-fixable gap barqarar hai, chahe
 * create verb + beneficiary dono hon — "prototype
 * testing workflow create kar do mere team ke liye",
 * "wireframe template bana do mere team ke liye" aur
 * "is listing ka floor plan design kar do mere client
 * ke liye" absolute NAHI. Explicit design/architecture
 * service offering ask bhi gap hai. Strict bar wahi:
 * create/design verb + noun + OWN_DOC_BENEFICIARY.
 * Tenant ki apni service/asset/feature, price alone
 * aur how-to/kaise gap barqarar. Bare "plan" aur bare
 * "floor" noun set mein NAHI (flooring tenant ka apna
 * product hai) — sirf floor-plan compound hai.
 * Gift-card/coupon/voucher strict tenant-offering
 * guard ke baghair is slice mein shamil NAHI (tenant
 * ki apni offering/order workflow hai). Trophy/mug/
 * t-shirt/lanyard tenant-product-heavy, bahar.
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

describe('owner-fixable wireframe/prototype/floor-plan offering / tenant workflow ask is a gap', () => {
  it('tenant service/offering/asset/feature/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye wireframe bana do, service fee kitni hai?', 'consulting agency'],
      ['Wireframes ki price kya hai?', 'ecommerce'],
      ['Mere liye prototype bana do, service fee kitni hai?', 'consulting agency'],
      ['Prototypes ki price kya hai?', 'ecommerce'],
      ['Mere liye floor plan bana do, service fee kitni hai?', 'consulting agency'],
      ['Floor plans ki price kya hai?', 'ecommerce'],
      // Bare floor tenant ka apna product hai —
      // beneficiary ke saath bhi gap.
      ['Floor design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      // Tenant design/architecture service: beneficiary
      // hai, perform-now nahi.
      ['Design karte hain wireframe mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye prototype design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye floor plan architecture service dete hain, price kya hai?', 'consulting agency'],
      ['Draw karte hain floor plan mere company ke liye, charges kya hain?', 'consulting agency'],
      // Extra guard: SaaS tenant ka apna product
      // workflow/feature/tool/template — create verb +
      // beneficiary ke bawajood gap.
      ['Prototype testing workflow create kar do mere team ke liye, price kya hai?', 'saas software'],
      ['Wireframe template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Wireframe feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Prototype approval workflow design kar do mere team ke liye, rates kya hain?', 'saas software'],
      // Extra guard: architecture/real-estate tenant ki
      // apni listing/property asset.
      ['Is listing ka floor plan design kar do mere client ke liye, price bhi bata do', 'consulting agency'],
      ['Is property ka floor-plan bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
      // (Gift-card/coupon/voucher 1353 mein strict
      // tenant-offering guard ke saath apni class mein
      // chale gaye.)
      // Trophy/mug tenant-product-heavy — bahar.
      ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a wireframe for my company? Tool price kya hai?',
      'Prototype kaise banaoon apni shop ke liye, tool price kya hai?',
      'Floor plan design kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now wireframe/prototype/floor-plan for visitor own company/team stays absolute', () => {
  it.each([
    ['Wireframe bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design wireframes for my store, price bhi bata do', 'saas software'],
    ['Prototype design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a prototype for my client, price bhi bata do', 'saas software'],
    ['Floor plan bana do mere office ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere office ka floor plan bana do, fee bhi bata do', 'consulting agency'],
    ['Design floor plans for my company, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Storyboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Dangler bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye wireframe bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye wireframe bana do, service fee kitni hai?',
      responseText: 'Wireframe ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
