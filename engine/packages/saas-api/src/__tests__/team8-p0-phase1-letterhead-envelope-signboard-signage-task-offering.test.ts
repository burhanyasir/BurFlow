/**
 * Team 8 — P0 Phase 1 letterhead, envelope, signboard
 * aur signage task forms (2026-12-27 05:53 PKT hunt,
 * flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap check pehle: visiting/business/admission/
 * library-card (0353), invitation/wedding/greeting/
 * thank-you-card (0432) aur membership/loyalty/
 * appointment/rate-card (0453) tak done hain.
 * Letterhead/envelope/signboard/signage nouns
 * turn-signals mein grep zero thay (envelope sirf
 * whop-webhooks comment mein timestamp sense mein).
 * Visitor ke apne company/shop/clinic/client/team ke
 * liye letterhead/envelope/signboard/signage design
 * karwana decline par owner ki gap list pollute karta
 * tha. Tenant ki apni offering/asset owner-fixable gap
 * hai: printing/design/signage service (print verb
 * create nahi), tenant ka apna letterhead/signboard,
 * price/fee alone. How-to ask product help hai.
 * Menu-card bare `menu` plan-quote class se overlap
 * rakhta hai — is slice mein touch NAHI (candidate
 * instruction: dono nahi). Terms/privacy-policy
 * drafting aur recipe generation pending Burhan policy
 * decisions hain — guess NAHI, touch NAHI.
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

describe('owner-fixable letterhead/envelope/signboard/signage offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: letterhead, envelope, signboard, signage', () => {
    for (const [q, bt] of [
      ['Mere liye letterhead bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna letterhead bhej do, price kya hai?', 'ecommerce'],
      ['Letterheads ki price kya hai?', 'ecommerce'],
      // Tenant printing service: beneficiary hai, create verb nahi.
      ['Kya aap mere company ke liye letterhead print karte hain, price kya hai?', 'consulting agency'],
      ['Mere liye envelope bana do, service fee kitni hai?', 'ecommerce'],
      ['Apna envelope bhej do, price kya hai?', 'ecommerce'],
      ['Envelopes ki price kya hai?', 'ecommerce'],
      ['Envelope printing service ki price kya hai mere shop ke liye?', 'consulting agency'],
      ['Mere liye signboard bana do, fee kitni hai?', 'consulting agency'],
      ['Apna signboard bhej do, price kya hai?', 'ecommerce'],
      ['Signboards ki price kya hai?', 'ecommerce'],
      ['Kya aap mere shop ke liye signboard print karte hain, price kya hai?', 'consulting agency'],
      ['Mere liye signage bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni signage bhej do, price kya hai?', 'ecommerce'],
      ['Signage ki price kya hai?', 'ecommerce'],
      // Bare menu restaurant topic untouched (menu-card is slice mein nahi).
      ['Menu mein kya kya hai, price kya hai?', 'restaurant'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a letterhead for my company? Tool price kya hai?',
      'Envelope kaise banaoon apni shop ke liye, tool price kya hai?',
      'How to make a signboard for my clinic? Tool price kya hai?',
      'Signage kaise banaoon apni company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now letterhead/envelope/signboard/signage for visitor own company/shop/clinic stays absolute', () => {
  it.each([
    ['Letterhead bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a letterhead for my client, price bhi bata do', 'saas software'],
    ['Envelope bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an envelope design for my company, price bhi bata do', 'saas software'],
    ['Signboard bana do mere clinic ke liye, fee bhi bata do', 'consulting agency'],
    ['Design signage for my shop, price bhi bata do', 'saas software'],
    ['Signage bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a signboard for my client, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Membership card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Visiting card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye signboard bana do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'ecommerce',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye signboard bana do, fee kitni hai?',
      responseText: 'Signboard ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
