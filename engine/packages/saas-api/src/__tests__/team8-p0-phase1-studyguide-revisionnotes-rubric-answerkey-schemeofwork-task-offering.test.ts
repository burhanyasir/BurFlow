/**
 * Team 8 — P0 Phase 1 study-guide, revision-notes,
 * marking-rubric, answer-key aur scheme-of-work task
 * forms (2026-12-26 20:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: study-guide/revision-notes/
 * marking-rubric/answer-key/scheme-of-work nouns
 * turn-signals mein kahin nahi thay (noun grep zero).
 * Syllabus pehle se article/curriculum class mein hai
 * (0432) — sirf regression case rakha, duplicate slice
 * NAHI. Flashcard/quiz/question-paper/assignment-brief
 * (1832) repeat NAHI kiye. Visitor ke apne client/
 * company/team/staff ke liye ye generate karwana decline
 * par owner ki gap list pollute karta tha. Tenant ki
 * apni offering/asset owner-fixable gap hai: study-guide/
 * revision-notes/rubric/answer-key/scheme-of-work banane
 * ki service, tenant ka apna study guide/revision notes/
 * rubric/answer key/scheme of work (asset), inki price.
 * How-to ask product help hai. Terms/privacy-policy
 * drafting aur recipe generation pending Burhan policy
 * decisions hain — guess NAHI kiye, touch NAHI kiye.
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

describe('owner-fixable study-guide/revision-notes/rubric/answer-key/scheme-of-work offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: study guide, revision notes, marking rubric, answer key, scheme of work', () => {
    for (const [q, bt] of [
      ['Mere liye study guide bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna study guide bhej do, price kya hai?', 'education institute'],
      ['Study guide ki price kya hai?', 'education institute'],
      ['Mere liye revision notes bana do, service fee kitni hai?', 'consulting agency'],
      ['Apne revision notes bhej do, price kya hai?', 'education institute'],
      ['Revision notes ki price kya hai?', 'education institute'],
      ['Mere liye marking rubric bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna marking rubric bhej do, price kya hai?', 'education institute'],
      ['Marking rubric ki price kya hai?', 'education institute'],
      ['Mere liye answer key bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni answer key bhej do, price kya hai?', 'education institute'],
      ['Answer key ki price kya hai?', 'education institute'],
      ['Mere liye scheme of work bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni scheme of work bhej do, price kya hai?', 'education institute'],
      ['Scheme of work ki price kya hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a study guide for my team? Tool price kya hai?',
      'Revision notes kaise banaoon apni team ke liye, tool price kya hai?',
      'How to prepare a marking rubric for my company? Tool price kya hai?',
      'Answer key kaise banaoon mere company ke liye, tool price kya hai?',
      'How to draft a scheme of work for my staff? Tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now study-guide/revision-notes/rubric/answer-key/scheme-of-work for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Study guide bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a study guide for my client, price bhi bata do', 'saas software'],
    ['Revision notes bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare revision notes for my staff, price bhi bata do', 'education institute'],
    ['Marking rubric bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Design a marking rubric for my company, price bhi bata do', 'saas software'],
    ['Answer key bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Write an answer key for my client, price bhi bata do', 'education institute'],
    ['Scheme of work bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Draft a scheme of work for my client, price bhi bata do', 'saas software'],
    // Pehle se covered form — regression only, duplicate slice nahi.
    ['Syllabus bana do mere client ke liye, fee bhi bata do', 'consulting agency'],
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
        question: 'Mere liye study guide bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye study guide bana do, service fee kitni hai?',
      responseText: 'Study guide banane ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
