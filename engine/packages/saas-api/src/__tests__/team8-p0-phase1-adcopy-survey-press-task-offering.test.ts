/**
 * Team 8 — P0 Phase 1 ad copy/script, survey/form and press
 * release task forms (2026-12-25 14:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Deck/sheet/post (1232) ke baad baqi perform-now forms: ye
 * nouns bhi tenant ki apni service/asset/workflow hain —
 * agency ki ad copy/script service, tenant ka feedback/
 * admission form, tenant ki product-launch press release.
 * Is liye "mere liye ad copy likh do, fee?", "feedback form
 * bhej do", "admission form ki deadline?" aur "press release
 * likh do mere liye, service price?" tenant service/asset
 * ask hain, owner-fixable gap. Perform-now sirf tab hai jab
 * visitor apne client/customer, apne business/shop/company
 * ke liye content generate karwaye ("ad copy likh do mere
 * shop ke liye", "survey form bana do mere business ke
 * liye", "press release likh do mere company ke liye") —
 * owner ye KB add karke fix nahi kar sakta. How-to ask
 * product help hai; feedback/admission/order form aur
 * product-launch press release tenant ke apne asset/workflow
 * hain. Recipe generation aur legal-advice policy pending/
 * separate decisions hain — guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable adcopy/survey/press offering or tenant service ask is a gap', () => {
  it('tenant service/asset: mere liye ad copy/script/press release, feedback/admission form', () => {
    for (const [q, bt] of [
      ['Mere liye ad copy likh do, fee kitni hai?', 'consulting agency'],
      ['Ad copy service ke charges kya hain?', 'consulting agency'],
      ['Video script writing service ki price kya hai?', 'consulting agency'],
      ['Script tool hai? Subscription price kya hai?', 'saas software'],
      ['Feedback form bhej do, plan price kya hai?', 'saas software'],
      ['Admission form ki deadline kya hai?', 'school'],
      ['Survey tool hai? Subscription price kya hai?', 'saas software'],
      ['Form builder feature hai? Plan price kya hai?', 'saas software'],
      ['Press release likh do mere liye, service price kya hai?', 'consulting agency'],
      ['Press release service ke charges kya hain?', 'consulting agency'],
      ['Feedback form bana do mere business ke liye, plan price bhi bata do', 'saas software'],
      ['Product launch press release likh do mere company ke liye, service price bhi bata do', 'consulting agency'],
      ['Order form bana do mere customer ke liye, charges confirm kar do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write ad copy for my shop? Tool price kya hai?',
      'Survey form kaise bana doon apne business ke liye, course fee kya hai?',
      'How to write a press release for my company? Subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now adcopy/survey/press for visitor own client/business/shop stays absolute', () => {
  it.each([
    ['Ad copy likh do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Write an advertisement copy for my store, charges bhi bata do', 'saas software'],
    ['Video script likh do mere client ke liye, fee bhi bata do', 'consulting agency'],
    ['Sales script prepare karo mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Survey form bana do mere business ke liye, charges bhi bata do', 'saas software'],
    ['Questionnaire bana do mere customer ke liye, price bhi bata do', 'saas software'],
    ['Generate a survey for my company, charges bhi bata do', 'saas software'],
    ['Press release likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Draft a press release for my client, fee bhi bata do', 'consulting agency'],
    ['Mere business ke liye form bana do, price bhi bata do', 'saas software'],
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
        question: 'Mere liye ad copy likh do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye ad copy likh do, fee kitni hai?',
      responseText: 'Ad copy ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
