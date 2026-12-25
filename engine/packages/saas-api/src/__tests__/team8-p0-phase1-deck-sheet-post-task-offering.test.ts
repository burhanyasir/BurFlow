/**
 * Team 8 — P0 Phase 1 pitch deck, spreadsheet/budget and social
 * post/caption task forms (2026-12-25 12:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Report/schedule/contract (1032) ke baad baqi perform-now
 * forms: ye nouns bhi tenant ki apni service/asset hain —
 * agency ka pitch deck, tenant ki pricing spreadsheet, content
 * agency ki social post/caption service. Is liye "mere liye
 * pitch deck bana do, fee?", "demo deck bhej do", "pricing
 * spreadsheet bhej do", "mere liye budget bana do, charges?"
 * aur "caption likh do mere liye, service price?" tenant
 * service/asset ask hain, owner-fixable gap. Perform-now sirf
 * tab hai jab visitor apne client/customer, apne business/
 * shop/company ke liye content generate karwaye ("pitch deck
 * bana do mere client ke liye", "budget spreadsheet bana do
 * mere business ke liye", "caption likh do mere shop ke
 * liye") — owner ye KB add karke fix nahi kar sakta. How-to
 * ask product help hai; demo/product deck aur pricing sheet
 * tenant ke apne asset hain. Recipe generation aur
 * legal-advice policy pending/separate decisions hain —
 * guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable deck/spreadsheet/post offering or tenant service ask is a gap', () => {
  it('tenant service/asset: mere liye deck/budget/caption, demo deck, pricing sheet', () => {
    for (const [q, bt] of [
      ['Mere liye pitch deck bana do, fee kitni hai?', 'consulting agency'],
      ['Demo deck bhej do, plan price kya hai?', 'saas software'],
      ['Pitch deck service ke charges kya hain?', 'consulting agency'],
      ['Deck template ki price kya hai?', 'saas software'],
      ['Pricing spreadsheet bhej do, charges confirm kar do', 'ecommerce'],
      ['Mere liye budget bana do, charges kya hain?', 'consulting agency'],
      ['Spreadsheet tool hai? Subscription price kya hai?', 'saas software'],
      ['Budget app ki price kya hai?', 'saas software'],
      ['Caption likh do mere liye, service price kya hai?', 'consulting agency'],
      ['Social post service ke charges kya hain?', 'consulting agency'],
      ['Caption tool hai? Plan price kya hai?', 'saas software'],
      ['Mera budget kam hai, price confirm kar do', 'ecommerce'],
      ['Demo deck bana do mere client ke liye, plan price bhi bata do', 'saas software'],
      ['Pricing spreadsheet bana do mere order ke liye, charges confirm kar do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a pitch deck for my client? Tool price kya hai?',
      'Budget spreadsheet kaise bana doon apne business ke liye, course fee kya hai?',
      'How to write a caption for my shop? Subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now deck/spreadsheet/post for visitor own client/business/shop stays absolute', () => {
  it.each([
    ['Pitch deck bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Deck prepare karo mere boss ke liye, fee bhi bata do', 'consulting agency'],
    ['Make a pitch for my customer, charges bhi bata do', 'saas software'],
    ['Budget spreadsheet bana do mere business ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere company ke liye budget bana do, price bhi bata do', 'saas software'],
    ['Generate a spreadsheet for my team, charges bhi bata do', 'saas software'],
    ['Caption likh do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Social post likh do mere business ke liye, service price bhi bata do', 'consulting agency'],
    ['Write an instagram post for my store, charges bhi bata do', 'saas software'],
    ['Blog post draft karo mere company ke liye, fee bhi bata do', 'consulting agency'],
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
        question: 'Mere liye pitch deck bana do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye pitch deck bana do, fee kitni hai?',
      responseText: 'Pitch deck ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
