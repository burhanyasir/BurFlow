/**
 * Team 8 — P0 Phase 1 calendar/infographic/thumbnail/
 * wallpaper/postcard/nameplate/standee task form
 * (2026-12-27 07:53 PKT, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye saat nouns turn-signals mein
 * absent hain (calendar sirf booking-calendar service/
 * tests mein hai, knowledge-quality mein nahi). Poster/
 * banner creative class mein, brochure/flyer/leaflet/
 * pamphlet, letterhead/signage (0553), menu-card (0632)
 * aur sticker/label/packaging (0653) apni classes mein
 * hain — woh NAHI chheray. Ye nouns usi design-artifact
 * class ke hain: "calendar/infographic/thumbnail/
 * wallpaper/postcard/nameplate/standee bana do mere
 * company/shop ke liye, charges?" decline par pricing/
 * general owner gap pollute karta tha jo owner fix nahi
 * kar sakta. Strict bar wahi: create/design verb + noun
 * + OWN_DOC_BENEFICIARY. Tenant ki apni service/asset/
 * printing, price alone aur how-to/kaise owner-fixable
 * gap barqarar. Calendar par extra guard: booking/
 * appointment/availability/academic calendar tenant ka
 * apna workflow/asset hai, design artifact nahi — gap.
 * Gift-card/coupon/voucher tenant-offering-heavy hain,
 * is slice mein shamil NAHI (avoid, guard nahi).
 * Terms/privacy-policy drafting aur recipe generation
 * pending Burhan policy decisions hain — guess NAHI,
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

describe('owner-fixable design-artifact offering / tenant asset ask is a gap', () => {
  it('tenant service/offering/asset/printing/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye calendar bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna calendar bhej do, price kya hai?', 'ecommerce'],
      ['Calendars ki price kya hai?', 'ecommerce'],
      ['Mere liye infographic bana do, service fee kitni hai?', 'consulting agency'],
      ['Infographics ki price kya hai?', 'ecommerce'],
      ['Mere liye thumbnail bana do, service fee kitni hai?', 'consulting agency'],
      ['Thumbnails ki price kya hai?', 'ecommerce'],
      ['Mere liye wallpaper design kar do, service fee kitni hai?', 'consulting agency'],
      ['Apni wallpaper collection dikha do, price kya hai?', 'ecommerce'],
      ['Wallpapers ki price kya hai?', 'ecommerce'],
      ['Mere liye postcard bana do, service fee kitni hai?', 'consulting agency'],
      ['Postcards ki price kya hai?', 'ecommerce'],
      ['Mere liye nameplate bana do, service fee kitni hai?', 'consulting agency'],
      ['Nameplates ki price kya hai?', 'ecommerce'],
      ['Mere liye standee bana do, service fee kitni hai?', 'consulting agency'],
      ['Standees ki price kya hai?', 'ecommerce'],
      // Tenant printing/design service: beneficiary hai, perform-now nahi.
      ['Kya aap mere company ke liye calendar print karte hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye infographic design service dete hain, price kya hai?', 'consulting agency'],
      ['Standee printing service ki price kya hai mere shop ke liye?', 'consulting agency'],
      ['Design karte hain thumbnail mere company ke liye, price kya hai?', 'consulting agency'],
      // Booking/appointment/academic calendar: tenant workflow/asset.
      ['Booking calendar bana do mere clinic ke liye, charges bhi bata do', 'consulting agency'],
      ['Appointment calendar design kar do mere company ke liye, price bhi bata do', 'saas software'],
      ['Academic calendar bana do mere office ke liye, charges bhi bata do', 'consulting agency'],
      ['Mere company ka availability calendar bana do, fee bhi bata do', 'consulting agency'],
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
      'How to design a calendar for my company? Tool price kya hai?',
      'Infographic kaise banaoon apni shop ke liye, tool price kya hai?',
      'Thumbnail design kaise karoon mere company ke liye, tool price kya hai?',
      'Wallpaper kaise banaoon apni shop ke liye, tool price kya hai?',
      'How to make a postcard for my company? Tool price kya hai?',
      'Nameplate kaise banaoon apni shop ke liye, tool price kya hai?',
      'Standee design kaise karoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now design artifact for visitor own company/team stays absolute', () => {
  it.each([
    ['Calendar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a calendar for my company, price bhi bata do', 'saas software'],
    ['Mere company ka calendar bana do, fee bhi bata do', 'consulting agency'],
    ['Infographic bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an infographic for my client, price bhi bata do', 'saas software'],
    ['Thumbnail bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Design thumbnails for my staff, price bhi bata do', 'saas software'],
    ['Wallpaper bana do mere office ke liye, charges bhi bata do', 'consulting agency'],
    ['Create wallpaper design for my company, price bhi bata do', 'saas software'],
    ['Postcard bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design postcards for my client, price bhi bata do', 'saas software'],
    ['Nameplate bana do mere clinic ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere office ki nameplate bana do, fee bhi bata do', 'consulting agency'],
    ['Standee bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Standee design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Sticker bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Letterhead bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye calendar bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye calendar bana do, service fee kitni hai?',
      responseText: 'Calendar ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
