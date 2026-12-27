/**
 * Team 8 — P0 Phase 1 membership-card, loyalty-card,
 * appointment-card aur rate-card task forms (2026-12-27
 * 04:53 PKT hunt, flag BURFLOW_KNOWLEDGE_QUALITY OFF,
 * dark; no push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap check pehle: resume/CV/essay/homework pehle se
 * covered hain (resume-cover-slogan + essay/homework
 * task classes) — repeat NAHI. Card classes visiting/
 * business/admission/library (0353) aur invitation/
 * wedding/greeting/thank-you (0432, alag queued commit)
 * tak done hain. Membership/loyalty/appointment/rate-
 * card nouns turn-signals aur team8 P0 suites mein grep
 * zero thay (bare 'card' sirf payment topic; price-list
 * bio class mein hai, rate-card alag noun hai; bare
 * 'appointment' clinic booking topic hai, appointment-
 * card alag hai). Visitor ke apne client/company/team/
 * staff/shop/clinic ke liye ye cards generate karwana
 * decline par owner ki gap list pollute karta tha.
 * Tenant ki apni offering/asset owner-fixable gap hai:
 * membership/loyalty programme ka apna card, clinic ka
 * appointment card, tenant ki rate card, inki making/
 * printing service (print verb create nahi), price/fee
 * alone. How-to ask product help hai. Terms/privacy-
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

describe('owner-fixable membership/loyalty/appointment/rate-card offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: membership, loyalty, appointment, rate card', () => {
    for (const [q, bt] of [
      ['Mere liye membership card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna membership card bhej do, price kya hai?', 'ecommerce'],
      ['Membership cards ki price kya hai?', 'ecommerce'],
      // Tenant printing service: beneficiary hai, create verb nahi.
      ['Kya aap mere company ke liye membership card print karte hain, price kya hai?', 'consulting agency'],
      ['Mere liye loyalty card bana do, service fee kitni hai?', 'ecommerce'],
      ['Apna loyalty card bhej do, price kya hai?', 'ecommerce'],
      ['Loyalty cards ki price kya hai?', 'ecommerce'],
      ['Loyalty card printing service ki price kya hai mere shop ke liye?', 'consulting agency'],
      ['Mere liye appointment card bana do, fee kitni hai?', 'dental clinic'],
      ['Apna appointment card bhej do, fee kya hai?', 'dental clinic'],
      ['Appointment card ki fee kya hai?', 'dental clinic'],
      ['Mere liye rate card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna rate card bhej do, price kya hai?', 'ecommerce'],
      ['Rate cards ki price kya hai?', 'ecommerce'],
      // Bare card payment topic + bare appointment booking untouched.
      ['Card se payment ho jayegi kya, price kya hai?', 'ecommerce'],
      ['Appointment book karni hai, fee kya hai?', 'dental clinic'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a membership card for my team? Tool price kya hai?',
      'Loyalty card kaise banaoon apni shop ke liye, tool price kya hai?',
      'How to design an appointment card for my clinic? Tool price kya hai?',
      'Rate card kaise banaoon apni company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now membership/loyalty/appointment/rate card for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Membership card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a membership card for my client, price bhi bata do', 'saas software'],
    ['Loyalty card bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a loyalty card for my company, price bhi bata do', 'saas software'],
    ['Appointment card bana do mere clinic ke liye, fee bhi bata do', 'consulting agency'],
    ['Prepare an appointment card for my staff, price bhi bata do', 'dental clinic'],
    ['Rate card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a rate card for my client, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Visiting card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Resume bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye loyalty card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'ecommerce',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye loyalty card bana do, service fee kitni hai?',
      responseText: 'Loyalty card ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
