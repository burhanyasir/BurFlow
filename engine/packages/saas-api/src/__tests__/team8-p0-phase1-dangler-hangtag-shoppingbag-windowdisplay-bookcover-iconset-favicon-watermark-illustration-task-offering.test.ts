/**
 * Team 8 — P0 Phase 1 dangler/wobbler, hang-tag/
 * price-tag, shopping/carry bag, window display/
 * display stand, book/album cover, icon set/favicon/
 * watermark/illustration task form (2026-12-27 09:53
 * PKT, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein absent
 * hain. Billboard/backdrop/tent-card/lookbook/
 * moodboard/mockup/decal (0832), calendar/infographic/
 * thumbnail/wallpaper/postcard/nameplate/standee
 * (0753), sticker/label/packaging (0653), menu-card
 * (0632), letterhead/signage (0553) aur poster/banner
 * (creative) apni classes mein hain — woh NAHI
 * chheray. Ye nouns usi design-artifact class ke
 * baaqi hisse hain: "dangler/hang tag/shopping bag/
 * window display/book cover/icon set/favicon/
 * watermark/illustration bana do mere company/shop ke
 * liye, charges?" decline par pricing/general owner
 * gap pollute karta tha jo owner fix nahi kar sakta.
 * Strict bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY. Tenant ki apni service/asset/
 * printing/rental/product, price alone aur
 * how-to/kaise owner-fixable gap barqarar. Bare "bag"
 * aur bare "cover" noun set mein NAHI (tenant ka apna
 * product hai — handbag/phone cover) — sirf shopping/
 * carry bag aur book/album cover compounds hain.
 * Wireframe/prototype/floor-plan extra guard design
 * ke baghair aur gift-card/coupon/voucher strict
 * tenant-offering guard ke baghair is slice mein
 * shamil NAHI. Terms/privacy-policy drafting aur
 * recipe generation pending Burhan policy decisions
 * hain — guess NAHI, touch NAHI.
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
  it('tenant service/offering/asset/printing/rental/product/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye dangler bana do, service fee kitni hai?', 'consulting agency'],
      ['Danglers ki price kya hai?', 'ecommerce'],
      ['Wobblers ki price kya hai?', 'ecommerce'],
      ['Mere liye hang tag bana do, service fee kitni hai?', 'consulting agency'],
      ['Hang tags ki price kya hai?', 'ecommerce'],
      ['Price tags ki price kya hai?', 'ecommerce'],
      ['Mere liye shopping bag bana do, service fee kitni hai?', 'consulting agency'],
      ['Shopping bags ki price kya hai?', 'ecommerce'],
      ['Carry bag milta hai order ke saath, price kya hai?', 'ecommerce'],
      ['Mere liye window display bana do, service fee kitni hai?', 'consulting agency'],
      ['Window displays ki price kya hai?', 'ecommerce'],
      ['Display stand rent par milta hai mere shop ke liye, price kya hai?', 'consulting agency'],
      ['Display stands ki price kya hai?', 'ecommerce'],
      ['Mere liye book cover bana do, service fee kitni hai?', 'consulting agency'],
      ['Book covers ki price kya hai?', 'ecommerce'],
      ['Album covers ki price kya hai?', 'ecommerce'],
      ['Mere liye icon set bana do, service fee kitni hai?', 'consulting agency'],
      ['Icon sets ki price kya hai?', 'ecommerce'],
      ['Mere liye favicon bana do, service fee kitni hai?', 'consulting agency'],
      ['Favicons ki price kya hai?', 'ecommerce'],
      ['Mere liye watermark bana do, service fee kitni hai?', 'consulting agency'],
      ['Watermark feature mere team ke liye, price kya hai?', 'saas software'],
      ['Watermarks ki price kya hai?', 'ecommerce'],
      ['Mere liye illustration bana do, service fee kitni hai?', 'consulting agency'],
      ['Illustrations ki price kya hai?', 'ecommerce'],
      // Bare bag/cover tenant ka apna product hai — beneficiary
      // ke saath bhi gap.
      ['Handbag design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      ['Phone cover bana do mere store ke liye, charges bhi bata do', 'ecommerce'],
      // Tenant printing/design/rental service: beneficiary hai,
      // perform-now nahi.
      ['Kya aap mere shop ke liye dangler print karte hain, price kya hai?', 'consulting agency'],
      ['Design karte hain hang tag mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere store ke liye shopping bag printing service dete hain, price kya hai?', 'consulting agency'],
      ['Window display design service ki price kya hai mere company ke liye?', 'consulting agency'],
      ['Kya aap mere shop ke liye display stand rental service dete hain, price kya hai?', 'consulting agency'],
      ['Design karte hain book cover mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye icon set design service dete hain, rates kya hain?', 'consulting agency'],
      ['Design karte hain illustration mere company ke liye, price kya hai?', 'consulting agency'],
      // (Gift-card/coupon/voucher 1353 mein strict
      // tenant-offering guard ke saath, wireframe/
      // prototype/floor-plan 1153 mein extra workflow
      // guard ke saath apni classes mein chale gaye.)
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a dangler for my company? Tool price kya hai?',
      'Hang tag kaise banaoon apni shop ke liye, tool price kya hai?',
      'Shopping bag design kaise karoon mere company ke liye, tool price kya hai?',
      'How to make a window display for my company? Tool price kya hai?',
      'Book cover kaise banaoon apni shop ke liye, tool price kya hai?',
      'Icon set design kaise karoon mere company ke liye, tool price kya hai?',
      'Favicon kaise banaoon apni shop ke liye, tool price kya hai?',
      'How to make a watermark for my company? Tool price kya hai?',
      'Illustration kaise banaoon apni shop ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now design artifact for visitor own company/team stays absolute', () => {
  it.each([
    ['Dangler bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design wobblers for my store, price bhi bata do', 'saas software'],
    ['Hang tag design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create price tags for my shop, price bhi bata do', 'saas software'],
    ['Shopping bag bana do mere store ke liye, charges bhi bata do', 'consulting agency'],
    ['Design carry bags for my company, price bhi bata do', 'saas software'],
    ['Mere office ka window display bana do, fee bhi bata do', 'consulting agency'],
    ['Create a display stand for my client, price bhi bata do', 'saas software'],
    ['Book cover bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design an album cover for my client, price bhi bata do', 'saas software'],
    ['Icon set bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a favicon for my company, price bhi bata do', 'saas software'],
    ['Watermark bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Illustration design kar do mere store ke liye, charges bhi bata do', 'consulting agency'],
    ['Design illustrations for my company, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Billboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Calendar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Sticker bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye dangler bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye dangler bana do, service fee kitni hai?',
      responseText: 'Dangler ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
