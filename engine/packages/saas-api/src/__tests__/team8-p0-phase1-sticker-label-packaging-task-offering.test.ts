/**
 * Team 8 — P0 Phase 1 sticker/label/packaging task form
 * (2026-12-27 06:53 PKT, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: sticker/packaging turn-signals mein
 * absent hain, label sirf ek comment mein hai. Poster/
 * banner creative class mein, brochure/flyer/leaflet/
 * pamphlet apni class mein, letterhead/envelope/signboard/
 * signage (0553) aur menu-card (0632) apni classes mein
 * hain — woh NAHI chheray. Sticker/label/packaging usi
 * printed-design-artifact class ke hain: "sticker bana do
 * mere company ke liye, charges?" decline par pricing/
 * general owner gap pollute karta tha jo owner fix nahi
 * kar sakta. Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY. Tenant ki apni sticker/label/
 * packaging service/asset/printing, price alone aur
 * how-to/kaise owner-fixable gap barqarar. Terms/privacy-
 * policy drafting aur recipe generation pending Burhan
 * policy decisions hain — guess NAHI, touch NAHI.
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

describe('owner-fixable sticker/label/packaging offering / tenant asset ask is a gap', () => {
  it('tenant service/offering/asset/printing: sticker, label, packaging', () => {
    for (const [q, bt] of [
      ['Mere liye sticker bana do, service fee kitni hai?', 'consulting agency'],
      ['Apne stickers bhej do, price kya hai?', 'ecommerce'],
      ['Stickers ki price kya hai?', 'ecommerce'],
      ['Mere liye label design kar do, service fee kitni hai?', 'consulting agency'],
      ['Product ke label par kya likha hai, price kya hai?', 'ecommerce'],
      ['Labels ki price kya hai?', 'ecommerce'],
      ['Mere liye packaging bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni packaging dikha do, price kya hai?', 'ecommerce'],
      // Tenant printing/design service: beneficiary hai, perform-now nahi.
      ['Kya aap mere company ke liye sticker print karte hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye label design service dete hain, price kya hai?', 'consulting agency'],
      ['Packaging printing service ki price kya hai mere shop ke liye?', 'consulting agency'],
      ['Design karte hain sticker mere company ke liye, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a sticker for my company? Tool price kya hai?',
      'Label kaise banaoon apni shop ke liye, tool price kya hai?',
      'Packaging design kaise karoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now sticker/label/packaging for visitor own company/team stays absolute', () => {
  it.each([
    ['Sticker bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a sticker for my company, price bhi bata do', 'saas software'],
    ['Stickers bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Label bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design labels for my staff, price bhi bata do', 'saas software'],
    ['Mere company ka label bana do, fee bhi bata do', 'consulting agency'],
    ['Packaging bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create packaging design for my client, price bhi bata do', 'saas software'],
    ['Packaging design kar do mere office ke liye, charges bhi bata do', 'consulting agency'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Letterhead bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Menu card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Poster bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye sticker bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye sticker bana do, service fee kitni hai?',
      responseText: 'Sticker ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
