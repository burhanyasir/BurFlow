/**
 * Team 8 — P0 Phase 1 lesson-plan, workbook, tutorial aur
 * seminar task forms (2026-12-26 16:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Overlap check pehle: tutorial video creative video noun
 * mein, seminar presentation/slides creative nouns mein,
 * workshop material 1232 class mein, aur course outline
 * article/curriculum class mein pehle se covered hain —
 * duplicate slice NAHI, sirf regression cases rakhe. Bare
 * lesson plan, workbook, tutorial (video ke baghair) aur
 * seminar kisi existing class mein nahi thay (turn-signals
 * noun grep), is liye visitor ke apne client/company/
 * team/staff ke liye ye generate karwana decline par owner
 * ki gap list pollute karta tha. Tenant ki apni
 * offering/asset owner-fixable gap hai: lesson-plan/
 * workbook/tutorial banane ki service, tenant ka apna
 * lesson plan/workbook/tutorial/seminar (asset), seminar
 * ticket/booking. How-to ask product help hai.
 * Terms/privacy-policy drafting aur recipe generation
 * pending Burhan policy decisions hain — guess NAHI
 * kiye, touch NAHI kiye.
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

describe('owner-fixable lesson-plan/workbook/tutorial/seminar offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: lesson plan, workbook, tutorial, seminar', () => {
    for (const [q, bt] of [
      ['Mere liye lesson plan bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna lesson plan bhej do, course price kya hai?', 'education institute'],
      ['Lesson plan ki price kya hai?', 'education institute'],
      ['Mere liye workbook bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna workbook dikha do, price kya hai?', 'education institute'],
      ['Workbook ki price kya hai?', 'education institute'],
      ['Mere liye tutorial bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna tutorial bhej do, course price kya hai?', 'education institute'],
      ['Tutorial ki price kya hai?', 'saas software'],
      ['Mere liye seminar bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna seminar dikha do, ticket price kya hai?', 'education institute'],
      ['Seminar ki ticket price kya hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a lesson plan for my team? Tool price kya hai?',
      'Workbook kaise banaoon apni team ke liye, tool price kya hai?',
      'Tutorial kaise banaoon mere company ke liye, tool price kya hai?',
      'How to prepare a seminar for my company? Tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now lesson-plan/workbook/tutorial/seminar for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Lesson plan bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare a lesson plan for my staff, price bhi bata do', 'education institute'],
    ['Workbook bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a workbook for my client, price bhi bata do', 'saas software'],
    ['Tutorial bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a tutorial for my company, price bhi bata do', 'saas software'],
    ['Seminar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare a seminar for my client, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Tutorial video bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Seminar presentation bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Workshop material bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Course outline bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye workbook bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye workbook bana do, service fee kitni hai?',
      responseText: 'Workbook banane ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
