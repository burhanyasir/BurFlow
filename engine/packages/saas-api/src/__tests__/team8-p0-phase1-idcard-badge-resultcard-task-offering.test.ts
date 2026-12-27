/**
 * Team 8 — P0 Phase 1 ID-card, badge aur result-card
 * task forms (2026-12-27 02:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark;
 * no push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: id-card/badge/result-card nouns
 * turn-signals mein kahin nahi thay (grep zero; 'card'
 * sirf payment topic mein hai, badge sirf summary-window
 * suite ke per-chat badge mein), aur kisi team8/team4
 * P0 suite mein bhi nahi. Transcript/marksheet/
 * attendance-register (0032), grade-sheet/certificate/
 * diploma (2232) aur report-card (doc-schedule class)
 * repeat NAHI kiye — report-card sirf regression case
 * hai. Visitor ke apne client/company/team/staff ke
 * liye ID card, badge ya result card generate karwana
 * decline par owner ki gap list pollute karta tha.
 * Tenant ki apni offering/asset owner-fixable gap hai:
 * ID-card/badge/result-card banane/printing ki service,
 * tenant ka apna ID card/badge, inki price/fee. How-to
 * ask product help hai. Terms/privacy-policy drafting
 * aur recipe generation pending Burhan policy decisions
 * hain — guess NAHI kiye, touch NAHI kiye.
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

describe('owner-fixable ID-card/badge/result-card offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: ID card, badge, result card', () => {
    for (const [q, bt] of [
      ['Mere liye ID card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna ID card bhej do, price kya hai?', 'education institute'],
      ['ID cards ki price kya hai?', 'ecommerce'],
      ['Mere liye badge bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna badge bhej do, price kya hai?', 'ecommerce'],
      ['Badges ki price kya hai?', 'ecommerce'],
      ['Mere liye result card bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna result card bhej do, price kya hai?', 'education institute'],
      ['Result card ki fee kya hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make an ID card for my team? Tool price kya hai?',
      'Badge kaise banaoon apni team ke liye, tool price kya hai?',
      'How to design a result card for my company? Tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now ID-card/badge/result-card for visitor own client/company/team stays absolute', () => {
  it.each([
    ['ID card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an ID card for my client, price bhi bata do', 'saas software'],
    ['Badge bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a badge for my staff, price bhi bata do', 'saas software'],
    ['Result card bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Prepare a result card for my client, price bhi bata do', 'education institute'],
    // Pehle se covered form — regression only, duplicate slice nahi.
    ['Report card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye ID card bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye ID card bana do, service fee kitni hai?',
      responseText: 'ID card banane ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
