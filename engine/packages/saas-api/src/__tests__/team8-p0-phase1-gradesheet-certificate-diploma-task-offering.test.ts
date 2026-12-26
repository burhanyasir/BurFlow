/**
 * Team 8 — P0 Phase 1 grade-sheet, certificate aur
 * diploma task forms (2026-12-26 22:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark;
 * no push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: grade-sheet/certificate nouns
 * turn-signals mein kahin nahi thay; diploma sirf
 * education 'courses' topic keyword tha, perform-now
 * class nahi. Report-card pehle se doc-schedule class
 * ke 'report' noun se covered hai aur timetable bhi
 * usi class mein hai — dono sirf regression case hain,
 * duplicate slice NAHI. Study-guide/revision-notes/
 * rubric/answer-key/scheme-of-work (2032) aur
 * flashcard/quiz (1832) repeat NAHI kiye. Visitor ke
 * apne client/company/team/staff ke liye grade sheet,
 * certificate ya diploma generate karwana decline par
 * owner ki gap list pollute karta tha. Tenant ki apni
 * offering/asset owner-fixable gap hai: grade-sheet/
 * certificate/diploma banane ki service, tenant ka apna
 * grade sheet/certificate (gift/course-completion)/
 * diploma programme, inki price/fee. How-to ask product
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

describe('owner-fixable grade-sheet/certificate/diploma offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: grade sheet, certificate, diploma', () => {
    for (const [q, bt] of [
      ['Mere liye grade sheet bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni grade sheet bhej do, price kya hai?', 'education institute'],
      ['Grade sheet ki price kya hai?', 'education institute'],
      ['Mere liye certificate bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna gift certificate bhej do, price kya hai?', 'ecommerce'],
      ['Course completion certificate ki fee kya hai?', 'education institute'],
      ['Mere liye diploma bana do, service fee kitni hai?', 'consulting agency'],
      ['Diploma programme ki fee kya hai?', 'education institute'],
      ['Diploma ki price kya hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a grade sheet for my team? Tool price kya hai?',
      'Certificate kaise banaoon apni team ke liye, tool price kya hai?',
      'How to design a diploma for my company? Tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now grade-sheet/certificate/diploma for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Grade sheet bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a grade sheet for my client, price bhi bata do', 'saas software'],
    ['Certificate bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a certificate for my staff, price bhi bata do', 'education institute'],
    ['Diploma bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Prepare a diploma for my client, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Report card bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Timetable bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye grade sheet bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye grade sheet bana do, service fee kitni hai?',
      responseText: 'Grade sheet banane ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
