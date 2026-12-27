/**
 * Team 8 — P0 Phase 1 visiting-card, business-card,
 * admission-card aur library-card task forms (2026-12-27
 * 03:53 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: visiting/business/admission/
 * library-card nouns turn-signals mein kahin nahi thay
 * (grep zero poori saas-api src mein; bare 'card' sirf
 * payment topic mein hai), aur kisi team8/team4 P0 suite
 * mein bhi nahi. ID-card/badge/result-card (0232),
 * transcript/marksheet (0032) aur report-card
 * (doc-schedule class) repeat NAHI kiye — ID card sirf
 * regression case hai. Visitor ke apne client/company/
 * team/staff ke liye visiting, business, admission ya
 * library card generate karwana decline par owner ki
 * gap list pollute karta tha. Tenant ki apni offering/
 * asset owner-fixable gap hai: in cards ki making/
 * printing service (print verb create nahi hai), tenant
 * ka apna card, inki price/fee alone. How-to ask product
 * help hai. Terms/privacy-policy drafting aur recipe
 * generation pending Burhan policy decisions hain —
 * guess NAHI kiye, touch NAHI kiye.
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

describe('owner-fixable visiting/business/admission/library-card offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: visiting, business, admission, library card', () => {
    for (const [q, bt] of [
      ['Mere liye visiting card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna visiting card bhej do, price kya hai?', 'consulting agency'],
      ['Visiting cards ki price kya hai?', 'ecommerce'],
      // Tenant printing service: beneficiary hai, create verb nahi.
      ['Kya aap mere company ke liye visiting card print karte hain, price kya hai?', 'consulting agency'],
      ['Mere liye business card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna business card bhej do, price kya hai?', 'ecommerce'],
      ['Business cards ki price kya hai?', 'ecommerce'],
      ['Business card printing service ki price kya hai mere company ke liye?', 'consulting agency'],
      ['Mere liye admission card bana do, service fee kitni hai?', 'education institute'],
      ['Apna admission card bhej do, fee kya hai?', 'education institute'],
      ['Admission card ki fee kya hai?', 'education institute'],
      ['Mere liye library card bana do, service fee kitni hai?', 'education institute'],
      ['Apna library card bhej do, price kya hai?', 'education institute'],
      ['Library card ki fee kya hai?', 'education institute'],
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
      'How to make a visiting card for my team? Tool price kya hai?',
      'Business card kaise banaoon apni company ke liye, tool price kya hai?',
      'How to design an admission card for my staff? Tool price kya hai?',
      'Library card kaise banaoon apni team ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now visiting/business/admission/library card for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Visiting card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a visiting card for my client, price bhi bata do', 'saas software'],
    ['Business card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a business card for my staff, price bhi bata do', 'saas software'],
    ['Admission card bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Prepare an admission card for my client, price bhi bata do', 'education institute'],
    ['Library card bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a library card for my staff, price bhi bata do', 'education institute'],
    // Pehle se covered form — regression only, duplicate slice nahi.
    ['ID card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye visiting card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye visiting card bana do, service fee kitni hai?',
      responseText: 'Visiting card printing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
