/**
 * Team 8 — P0 Phase 1 storyboard, splash screen,
 * color/colour palette, mascot, emoji set, meme,
 * jingle aur voiceover task form (2026-12-27 10:32
 * PKT, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein absent
 * hain (storyboard/splash screen/color palette/mascot/
 * emoji set/meme/jingle/voiceover sab 0 hits).
 * Dangler/hang-tag/shopping-bag/window-display/
 * book-cover/icon-set/favicon/watermark/illustration
 * (0953), billboard/backdrop/tent-card/lookbook/
 * moodboard/mockup/decal (0832), calendar/infographic/
 * thumbnail/wallpaper/postcard/nameplate/standee
 * (0753), sticker/label/packaging (0653), menu-card
 * (0632), letterhead/signage (0553) aur poster/banner
 * (creative) apni classes mein hain — woh NAHI
 * chheray. Ye nouns usi design-artifact class ke
 * baaqi hisse hain: "storyboard/splash screen/color
 * palette/mascot/emoji set/meme/jingle/voiceover bana
 * do mere company/shop ke liye, charges?" decline par
 * pricing/general owner gap pollute karta tha jo owner
 * fix nahi kar sakta. Strict bar wahi: create/design
 * verb + noun + OWN_DOC_BENEFICIARY. Tenant ki apni
 * service/asset/feature/product, price alone aur
 * how-to/kaise owner-fixable gap barqarar. Bare
 * "palette" (makeup palette tenant ka product), bare
 * "screen" aur bare "voice" noun set mein NAHI — sirf
 * color/colour palette, splash screen aur voiceover
 * compounds hain. Trophy/mug/t-shirt/lanyard tenant-
 * product-heavy hain, is slice mein NAHI.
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
  it('tenant service/offering/asset/feature/product/price alone', () => {
    for (const [q, bt] of [
      ['Mere liye storyboard bana do, service fee kitni hai?', 'consulting agency'],
      ['Storyboards ki price kya hai?', 'ecommerce'],
      ['Mere liye splash screen bana do, service fee kitni hai?', 'consulting agency'],
      ['Splash screens ki price kya hai?', 'ecommerce'],
      ['Splash screen feature mere team ke liye, price kya hai?', 'saas software'],
      ['Mere liye color palette bana do, service fee kitni hai?', 'consulting agency'],
      ['Colour palettes ki price kya hai?', 'ecommerce'],
      ['Mere liye mascot bana do, service fee kitni hai?', 'consulting agency'],
      ['Mascots ki price kya hai?', 'ecommerce'],
      ['Mere liye emoji set bana do, service fee kitni hai?', 'consulting agency'],
      ['Emoji sets ki price kya hai?', 'ecommerce'],
      ['Mere liye meme bana do, service fee kitni hai?', 'consulting agency'],
      ['Memes ki price kya hai?', 'ecommerce'],
      ['Mere liye jingle bana do, service fee kitni hai?', 'consulting agency'],
      ['Jingles ki price kya hai?', 'ecommerce'],
      ['Mere liye voiceover bana do, service fee kitni hai?', 'consulting agency'],
      ['Voiceovers ki price kya hai?', 'ecommerce'],
      // Bare palette/screen/voice tenant ka apna product/
      // feature hai — beneficiary ke saath bhi gap.
      ['Makeup palette design kar do mere shop ke liye, price bhi bata do', 'ecommerce'],
      ['Phone screen bana do mere store ke liye, charges bhi bata do', 'ecommerce'],
      // Tenant design/production/recording service:
      // beneficiary hai, perform-now nahi.
      ['Design karte hain storyboard mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye splash screen design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere store ke liye mascot design service dete hain, price kya hai?', 'consulting agency'],
      ['Design karte hain emoji set mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye meme design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye jingle production service dete hain, rates kya hain?', 'consulting agency'],
      ['Record karte hain voiceover mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye voiceover recording service dete hain, price kya hai?', 'consulting agency'],
      // Trophy/mug/t-shirt/lanyard tenant-product-heavy —
      // is slice se bahar.
      ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Mug bana do mere shop ke liye, price bhi bata do', 'ecommerce'],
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
      'How to make a storyboard for my company? Tool price kya hai?',
      'Splash screen kaise banaoon apni shop ke liye, tool price kya hai?',
      'Color palette design kaise karoon mere company ke liye, tool price kya hai?',
      'How to design a mascot for my company? Tool price kya hai?',
      'Emoji set kaise banaoon apni shop ke liye, tool price kya hai?',
      'Meme kaise banaoon mere company ke liye, tool price kya hai?',
      'How to make a jingle for my company? Tool price kya hai?',
      'Voiceover kaise banaoon apni shop ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now design artifact for visitor own company/team stays absolute', () => {
  it.each([
    ['Storyboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design storyboards for my store, price bhi bata do', 'saas software'],
    ['Splash screen bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a splash screen for my client, price bhi bata do', 'saas software'],
    ['Color palette design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design colour palettes for my store, price bhi bata do', 'saas software'],
    ['Mascot bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a mascot for my client, price bhi bata do', 'saas software'],
    ['Emoji set bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create emoji sets for my company, price bhi bata do', 'saas software'],
    ['Meme bana do mere store ke liye, charges bhi bata do', 'consulting agency'],
    ['Design memes for my company, price bhi bata do', 'saas software'],
    ['Mere office ka jingle bana do, fee bhi bata do', 'consulting agency'],
    ['Create a jingle for my client, price bhi bata do', 'saas software'],
    ['Voiceover bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design voiceovers for my store, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Dangler bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Billboard bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Calendar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye storyboard bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye storyboard bana do, service fee kitni hai?',
      responseText: 'Storyboard ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
