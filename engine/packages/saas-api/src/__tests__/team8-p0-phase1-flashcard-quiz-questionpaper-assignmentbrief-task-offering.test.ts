/**
 * Team 8 — P0 Phase 1 flashcard, quiz, question-paper
 * (exam paper) aur assignment-brief task forms
 * (2026-12-26 18:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: flashcard/quiz/question-paper/
 * assignment-brief nouns turn-signals mein kahin nahi
 * thay (noun grep zero) — 16:32 future plan ka agla
 * hissa. Homework/essay pehle se task class mein hain,
 * sirf regression case rakha. Visitor ke apne client/
 * company/team/staff ke liye ye generate karwana decline
 * par owner ki gap list pollute karta tha. Tenant ki
 * apni offering/asset owner-fixable gap hai: flashcard/
 * quiz/question-paper/assignment-brief banane ki service,
 * tenant ka apna quiz/question paper/assignment brief
 * (asset), quiz entry/price. How-to ask product help
 * hai. Terms/privacy-policy drafting aur recipe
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

describe('owner-fixable flashcard/quiz/question-paper/assignment-brief offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: flashcards, quiz, question paper, assignment brief', () => {
    for (const [q, bt] of [
      ['Mere liye flashcards bana do, service fee kitni hai?', 'consulting agency'],
      ['Apne flashcards bhej do, price kya hai?', 'education institute'],
      ['Flashcards ki price kya hai?', 'education institute'],
      ['Mere liye quiz bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna quiz bhej do, entry fee kya hai?', 'education institute'],
      ['Quiz ki price kya hai?', 'education institute'],
      ['Mere liye question paper bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna question paper bhej do, price kya hai?', 'education institute'],
      ['Question paper ki price kya hai?', 'education institute'],
      ['Mere liye assignment brief bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna assignment brief bhej do, price kya hai?', 'education institute'],
      ['Assignment brief ki price kya hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make flashcards for my team? Tool price kya hai?',
      'Quiz kaise banaoon apni team ke liye, tool price kya hai?',
      'How to prepare a question paper for my company? Tool price kya hai?',
      'Assignment brief kaise banaoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now flashcard/quiz/question-paper/assignment-brief for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Flashcards bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create flashcards for my client, price bhi bata do', 'saas software'],
    ['Quiz bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare a quiz for my staff, price bhi bata do', 'education institute'],
    ['Question paper bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a question paper for my company, price bhi bata do', 'saas software'],
    ['Exam paper bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Assignment brief bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Draft an assignment brief for my client, price bhi bata do', 'saas software'],
    // Pehle se covered form — regression only, duplicate slice nahi.
    ['Mera homework solve kar do, fee bhi bata do', 'education institute'],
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
        question: 'Mere liye quiz bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye quiz bana do, service fee kitni hai?',
      responseText: 'Quiz banane ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
