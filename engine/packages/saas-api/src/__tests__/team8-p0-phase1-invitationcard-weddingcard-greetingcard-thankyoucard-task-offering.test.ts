/**
 * Team 8 — P0 Phase 1 invitation-card, wedding-card,
 * greeting-card aur thank-you-card task forms
 * (2026-12-27 04:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: invitation/wedding/greeting/
 * thank-you-card nouns turn-signals mein kahin nahi thay
 * (grep zero; bare 'card' sirf payment topic mein hai),
 * aur kisi team8/team4 P0 suite mein bhi nahi. Visiting/
 * business/admission/library-card (0353), ID-card/badge/
 * result-card (0232) aur report-card (doc-schedule class)
 * repeat NAHI kiye — visiting card sirf regression case
 * hai. Visitor ke apne client/company/team/staff ke liye
 * invitation, wedding, greeting ya thank-you card
 * generate karwana decline par owner ki gap list pollute
 * karta tha. Tenant ki apni offering/asset owner-fixable
 * gap hai: in cards ki making/printing service (print
 * verb create nahi hai), tenant ka apna card, inki
 * price/fee alone. How-to ask product help hai. Terms/
 * privacy-policy drafting aur recipe generation pending
 * Burhan policy decisions hain — guess NAHI kiye, touch
 * NAHI kiye.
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

describe('owner-fixable invitation/wedding/greeting/thank-you-card offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: invitation, wedding, greeting, thank-you card', () => {
    for (const [q, bt] of [
      ['Mere liye invitation card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna invitation card bhej do, price kya hai?', 'consulting agency'],
      ['Invitation cards ki price kya hai?', 'ecommerce'],
      // Tenant printing service: beneficiary hai, create verb nahi.
      ['Kya aap mere company ke liye invitation card print karte hain, price kya hai?', 'consulting agency'],
      ['Mere liye wedding card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna wedding card bhej do, price kya hai?', 'ecommerce'],
      ['Wedding cards ki price kya hai?', 'ecommerce'],
      ['Wedding card printing service ki price kya hai mere company ke liye?', 'consulting agency'],
      ['Mere liye greeting card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna greeting card bhej do, price kya hai?', 'ecommerce'],
      ['Greeting cards ki price kya hai?', 'ecommerce'],
      ['Mere liye thank-you card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna thank you card bhej do, price kya hai?', 'ecommerce'],
      ['Thank-you cards ki price kya hai?', 'ecommerce'],
      // Bare card payment topic untouched.
      ['Card se payment ho jayegi kya, price kya hai?', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make an invitation card for my team? Tool price kya hai?',
      'Wedding card kaise banaoon apni company ke liye, tool price kya hai?',
      'How to design a greeting card for my staff? Tool price kya hai?',
      'Thank-you card kaise banaoon apni team ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now invitation/wedding/greeting/thank-you card for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Invitation card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an invitation card for my client, price bhi bata do', 'saas software'],
    ['Wedding card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a wedding card for my staff, price bhi bata do', 'saas software'],
    ['Greeting card bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Prepare a greeting card for my client, price bhi bata do', 'ecommerce'],
    ['Thank-you card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a thank you card for my staff, price bhi bata do', 'saas software'],
    // Pehle se covered form — regression only, duplicate slice nahi.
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
        question: 'Mere liye invitation card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye invitation card bana do, service fee kitni hai?',
      responseText: 'Invitation card printing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
