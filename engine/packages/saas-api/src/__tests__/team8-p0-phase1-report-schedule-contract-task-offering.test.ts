/**
 * Team 8 — P0 Phase 1 report/proposal, schedule/roster,
 * contract/agreement task forms (2026-12-25 10:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Plan/quotation (0832) ke baad baqi perform-now forms: ye nouns
 * bhi tenant ki apni service/workflow hain — clinic ki lab
 * report, agency ka proposal, clinic/gym/education ka schedule,
 * har tenant ka apna contract/agreement. Is liye "mere liye
 * report bana do, fee?", "mujhe proposal bhej do", "appointment
 * schedule kar do", "mere liye contract bana do, fee?" (legal
 * tenant) tenant service/workflow ask hain, owner-fixable gap.
 * Perform-now sirf tab hai jab visitor apne client/customer,
 * apne staff/employees/team ya apne business ke liye content
 * generate karwaye ("report bana do mere client ke liye",
 * "roster bana do mere staff ke liye", "contract draft karo
 * mere business ke liye") — owner ye KB add karke fix nahi kar
 * sakta. How-to ask product help hai; staff training/class
 * schedule tenant ki apni delivery hai. Legal-advice policy is
 * slice se alag hai — advice ask touch NAHI kia. Recipe
 * generation restaurant tenant ke liye pending policy decision
 * hai — guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable report/proposal/schedule/contract offering or tenant service ask is a gap', () => {
  it('tenant service/workflow: mere liye report/proposal/schedule/contract bana do', () => {
    for (const [q, bt] of [
      ['Mere liye report bana do, fee kitni hai?', 'consulting agency'],
      ['Meri lab report bhej do, charges kya hain?', 'clinic'],
      ['Report service ke charges kya hain?', 'consulting agency'],
      ['Mujhe proposal bhej do, price confirm kar do', 'consulting agency'],
      ['Mere liye proposal bana do, charges kya hain?', 'consulting agency'],
      ['Proposal tool hai? Subscription price kya hai?', 'saas software'],
      ['Appointment schedule kar do mere liye, fee confirm kar do', 'clinic'],
      ['Class schedule bhej do, course fee kya hai?', 'education'],
      ['Mere liye schedule bana do, fee kitni hai?', 'gym'],
      ['Scheduling feature hai? Plan price kya hai?', 'saas software'],
      ['Roster app ki price kya hai?', 'saas software'],
      ['Mere staff ke liye training schedule bana do, course fee kya hai?', 'education'],
      ['Mere liye contract bana do, fee kitni hai?', 'legal'],
      ['Mujhe agreement bhej do, charges confirm kar do', 'ecommerce'],
      ['Contract sign karna hai, process aur fee kya hai?', 'legal'],
      ['Contract template ki price kya hai?', 'saas software'],
      ['Agreement bana do mere order ke liye, charges confirm kar do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a report for my client? Tool price kya hai?',
      'Roster kaise bana doon apne staff ke liye, course fee kya hai?',
      'How to draft a contract for my business? Subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now report/proposal/schedule/contract for visitor own client/staff/business stays absolute', () => {
  it.each([
    ['Report bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Proposal likh do mere client ke liye, service price bhi bata do', 'consulting agency'],
    ['Generate a proposal for my customer, charges bhi bata do', 'saas software'],
    ['Mere boss ke liye report prepare karo, fee bhi bata do', 'consulting agency'],
    ['Roster bana do mere staff ke liye, charges bhi bata do', 'saas software'],
    ['Mere employees ka schedule bana do, price bhi bata do', 'saas software'],
    ['Make a timetable for my team, charges bhi bata do', 'education'],
    ['Contract bana do mere client ke liye, charges bhi bata do', 'legal'],
    ['Agreement draft karo mere business ke liye, fee bhi bata do', 'legal'],
    ['Draft a contract for my company, charges bhi bata do', 'saas software'],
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
        question: 'Mere liye report bana do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye report bana do, fee kitni hai?',
      responseText: 'Report ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
