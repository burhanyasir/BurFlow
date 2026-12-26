/**
 * Team 8 — P0 Phase 1 user-guide/help-center aur
 * training/workshop-material task forms (2026-12-26 12:32
 * PKT supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop/
 * payment).
 *
 * Overlap check pehle: pitch deck / investor deck /
 * training deck pehle se deck noun (1232) mein covered
 * hain aur help-center article article noun (0432) mein —
 * duplicate slice NAHI, sirf regression cases rakhe. User
 * guide, help center (article ke baghair) aur training/
 * workshop material kisi existing class mein nahi thay,
 * is liye visitor ke apne client/company/team ke liye ye
 * generate karwana decline par owner ki gap list pollute
 * karta tha. Tenant ki apni offering/asset owner-fixable
 * gap hai: user-guide writing service, tenant ka apna
 * user guide/help center/training material (asset),
 * help-center setup service. How-to ask product help hai.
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

describe('owner-fixable user-guide/help-center/training-material offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: user guide, help center, training/workshop material', () => {
    for (const [q, bt] of [
      ['Mere liye user guide bana do, writing fee kitni hai?', 'consulting agency'],
      ['User guide writing service ke charges kya hain?', 'consulting agency'],
      ['Apna user guide bhej do, price kya hai?', 'saas software'],
      ['Help center setup service ki price kya hai?', 'consulting agency'],
      ['Mere liye help center bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna help center dikha do, support price kya hai?', 'saas software'],
      ['Mere liye training material bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna training material bhej do, course price kya hai?', 'education institute'],
      ['Workshop material ki price kya hai?', 'education institute'],
      ['Mere liye workshop material bana do, service fee kitni hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a user guide for my company? Tool price kya hai?',
      'Help center kaise banaoon mere company ke liye, tool price kya hai?',
      'Training material kaise banaoon apni team ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now user-guide/help-center/training-material for visitor own client/company/team stays absolute', () => {
  it.each([
    ['User guide bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a user guide for my client, price bhi bata do', 'saas software'],
    ['Help center bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a help centre for my company, price bhi bata do', 'saas software'],
    ['Training material bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create training materials for my staff, price bhi bata do', 'saas software'],
    ['Workshop material bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare workshop materials for my client, fee bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Pitch deck bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Investor deck bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Training deck bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Help center article likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye user guide bana do, writing fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye user guide bana do, writing fee kitni hai?',
      responseText: 'User guide writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
