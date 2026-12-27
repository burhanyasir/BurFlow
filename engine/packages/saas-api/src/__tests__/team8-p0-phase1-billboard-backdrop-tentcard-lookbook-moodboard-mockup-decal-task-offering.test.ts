/**
 * Team 8 — P0 Phase 1 billboard/hoarding/backdrop/
 * tent-card/lookbook/moodboard/mockup/decal task form
 * (2026-12-27 08:32 PKT, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein absent
 * hain. Calendar/infographic/thumbnail/wallpaper/
 * postcard/nameplate/standee (0753), sticker/label/
 * packaging (0653), menu-card (0632), letterhead/
 * signage (0553) aur poster/banner (creative) apni
 * classes mein hain — woh NAHI chheray. Ye nouns usi
 * design-artifact class ke baaqi hisse hain:
 * "billboard/backdrop/tent card/lookbook/moodboard/
 * mockup/decal bana do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 * Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY. Tenant ki apni service/asset/
 * printing/rental/advertising, price alone aur
 * how-to/kaise owner-fixable gap barqarar.
 * Gift-card/coupon/voucher tenant-offering-heavy hain,
 * strict guard design ke baghair is slice mein shamil
 * NAHI. Terms/privacy-policy drafting aur recipe
 * generation pending Burhan policy decisions hain —
 * guess NAHI, touch NAHI.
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

describe('owner-fixable design-artifact offering / tenant asset ask is a gap', () => {
  it('tenant service/offering/asset/printing/rental/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye billboard bana do, service fee kitni hai?', 'consulting agency'],
      ['Billboards ki price kya hai?', 'ecommerce'],
      ['Hoarding lagane ki service mere company ke liye, rates kya hain?', 'consulting agency'],
      ['Mere liye backdrop bana do, service fee kitni hai?', 'consulting agency'],
      ['Backdrop rent par milta hai mere shop ke liye, price kya hai?', 'consulting agency'],
      ['Backdrops ki price kya hai?', 'ecommerce'],
      ['Mere liye tent card bana do, service fee kitni hai?', 'consulting agency'],
      ['Tent cards ki price kya hai?', 'ecommerce'],
      ['Mere liye lookbook bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna lookbook bhej do, price kya hai?', 'ecommerce'],
      ['Lookbooks ki price kya hai?', 'ecommerce'],
      ['Mere liye moodboard bana do, service fee kitni hai?', 'consulting agency'],
      ['Mood boards ki price kya hai?', 'ecommerce'],
      ['Mere liye mockup bana do, service fee kitni hai?', 'consulting agency'],
      ['Mockup create karne wala tool mere team ke liye, price kya hai?', 'saas software'],
      ['Mockups ki price kya hai?', 'ecommerce'],
      ['Mere liye decal bana do, service fee kitni hai?', 'consulting agency'],
      ['Decals ki price kya hai?', 'ecommerce'],
      // Tenant printing/design/advertising service: beneficiary hai,
      // perform-now nahi.
      ['Kya aap mere company ke liye billboard advertising service dete hain, rates kya hain?', 'consulting agency'],
      ['Design karte hain backdrop mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye tent card print karte hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere store ke liye lookbook design service dete hain, price kya hai?', 'consulting agency'],
      ['Moodboard design service ki price kya hai mere company ke liye?', 'consulting agency'],
      ['Design karte hain mockup mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye decal print karte hain, price kya hai?', 'consulting agency'],
      // (Gift-card/coupon/voucher 1353 mein strict
      // tenant-offering guard ke saath apni class mein
      // chale gaye.)
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a billboard for my company? Tool price kya hai?',
      'Backdrop kaise banaoon apni shop ke liye, tool price kya hai?',
      'Tent card design kaise karoon mere company ke liye, tool price kya hai?',
      'Lookbook kaise banaoon apni shop ke liye, tool price kya hai?',
      'How to make a moodboard for my company? Tool price kya hai?',
      'Mockup kaise banaoon apni shop ke liye, tool price kya hai?',
      'Decal design kaise karoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now design artifact for visitor own company/team stays absolute', () => {
  it.each([
    ['Billboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a billboard for my company, price bhi bata do', 'saas software'],
    ['Hoarding design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Backdrop bana do mere office ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a backdrop for my client, price bhi bata do', 'saas software'],
    ['Mere office ka backdrop bana do, fee bhi bata do', 'consulting agency'],
    ['Tent card bana do mere restaurant ke liye, charges bhi bata do', 'consulting agency'],
    ['Design tent cards for my shop, price bhi bata do', 'saas software'],
    ['Lookbook bana do mere store ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a lookbook for my client, price bhi bata do', 'saas software'],
    ['Moodboard bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a mood board for my company, price bhi bata do', 'saas software'],
    ['Mockup bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create mockups for my client, price bhi bata do', 'saas software'],
    ['Decal bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design decals for my store, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Calendar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Sticker bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye billboard bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye billboard bana do, service fee kitni hai?',
      responseText: 'Billboard ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
