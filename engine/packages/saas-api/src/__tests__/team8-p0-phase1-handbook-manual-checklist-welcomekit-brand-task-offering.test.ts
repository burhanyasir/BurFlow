/**
 * Team 8 — P0 Phase 1 handbook/manual, checklist,
 * welcome-kit aur brand-guidelines task forms (2026-12-26
 * 06:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/
 * env/login/checkout/Whop/payment).
 *
 * 04:32 future plan ke examples audit kiye: handbook/
 * manual, checklist, welcome kit aur brand guidelines
 * kisi existing class mein nahi thay (turn-signals grep
 * zero), is liye visitor ke apne client/company/shop/
 * team/staff ke liye ye generate karwana decline par
 * owner ki gap list pollute karta tha (charges/price =
 * pricing topic). Tenant ki apni offering/asset
 * owner-fixable gap hai: handbook/manual writing service,
 * tenant ka apna product manual/checklist/welcome kit
 * (asset), brand-guidelines design service. How-to ask
 * product help hai. Terms/privacy-policy legal-advice
 * policy se adjacent hai aur recipe generation pending
 * decision hai — dono guess NAHI kiye, touch NAHI kiye.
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

describe('owner-fixable handbook/manual/checklist/welcome-kit/brand offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: handbook, manual, checklist, welcome kit, brand guidelines', () => {
    for (const [q, bt] of [
      ['Mere liye handbook likh do, service fee kitni hai?', 'consulting agency'],
      ['Handbook writing service ke charges kya hain?', 'consulting agency'],
      ['Apna product manual bhej do, price kya hai?', 'saas software'],
      ['Mere liye manual bana do, service fee kitni hai?', 'consulting agency'],
      ['Apni checklist bhej do, price kya hai?', 'saas software'],
      ['Mere liye checklist bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna welcome kit bhej do, price kya hai?', 'saas software'],
      ['Welcome kit design service ke charges kya hain?', 'consulting agency'],
      ['Mere liye brand guidelines bana do, design fee kitni hai?', 'consulting agency'],
      ['Brand guidelines design service ki price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write a handbook for my company? Tool price kya hai?',
      'Checklist kaise banaoon apni team ke liye, tool price kya hai?',
      'Brand guidelines kaise banaoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now handbook/manual/checklist/welcome-kit/brand for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Handbook likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an employee handbook for my team, price bhi bata do', 'saas software'],
    ['Manual bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a user manual for my client, price bhi bata do', 'saas software'],
    ['Checklist bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a checklist for my company, price bhi bata do', 'saas software'],
    ['Welcome kit bana do mere staff ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a welcome kit for my company, price bhi bata do', 'saas software'],
    ['Brand guidelines bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design brand guidelines for my client, fee bhi bata do', 'saas software'],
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
        question: 'Mere liye handbook likh do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye handbook likh do, service fee kitni hai?',
      responseText: 'Handbook writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
