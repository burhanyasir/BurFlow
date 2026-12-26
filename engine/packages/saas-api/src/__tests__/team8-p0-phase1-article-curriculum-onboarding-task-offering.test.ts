/**
 * Team 8 — P0 Phase 1 article, course-outline/curriculum/
 * syllabus aur onboarding-doc task forms (2026-12-26 04:32
 * PKT supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop/
 * payment).
 *
 * 02:32 future plan ke examples audit kiye: proposal-
 * template pehle se covered hai (proposal noun 1032 doc/
 * schedule class mein hai, "proposal template bana do mere
 * company ke liye" wahi pakadta hai) — duplicate slice NAHI
 * banaya. Asal leak: plain article/blog article (blog post
 * 1232 mein hai, article nahi), course outline/curriculum/
 * syllabus aur onboarding doc/document/guide kisi class
 * mein nahi thay, is liye visitor ke apne client/company/
 * shop/team ke liye ye generate karwana decline par owner
 * ki gap list pollute karta tha (charges/price = pricing
 * topic). Tenant ki apni offering owner-fixable gap hai:
 * article writing service, curriculum/course-outline design
 * service, tenant ka apna syllabus/onboarding document
 * (asset), onboarding-doc service. How-to ask product help
 * hai. Terms/privacy-policy legal-advice policy se adjacent
 * hai aur recipe generation pending decision hai — dono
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

describe('owner-fixable article/curriculum/onboarding offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: article, curriculum, onboarding doc', () => {
    for (const [q, bt] of [
      ['Mere liye article likh do, writing fee kitni hai?', 'consulting agency'],
      ['Article writing service ke charges kya hain?', 'consulting agency'],
      ['Mere liye course outline bana do, training fee kitni hai?', 'education institute'],
      ['Curriculum design service ki price kya hai?', 'consulting agency'],
      ['Apna syllabus bhej do, course fee kya hai?', 'education institute'],
      ['Mere liye onboarding document bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna onboarding guide bhej do, price kya hai?', 'saas software'],
      // Proposal-template pehle se covered form hai — tenant
      // asset ask phir bhi gap rehna chahiye (regression).
      ['Apna proposal template bhej do, price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write an article for my company? Tool price kya hai?',
      'Curriculum kaise banaoon apni team ke liye, course fee kya hai?',
      'Onboarding document kaise banaoon apne staff ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now article/curriculum/onboarding for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Article likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a blog article for my client, price bhi bata do', 'saas software'],
    ['Mere shop ke liye article likh do, fee bhi bata do', 'consulting agency'],
    ['Course outline bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a curriculum for my company, price bhi bata do', 'saas software'],
    ['Syllabus bana do mere client ke liye, fee bhi bata do', 'consulting agency'],
    ['Onboarding document bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Create an onboarding guide for my company, price bhi bata do', 'saas software'],
    ['Mere staff ke liye onboarding doc bana do, fee bhi bata do', 'consulting agency'],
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
        question: 'Mere liye article likh do, writing fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye article likh do, writing fee kitni hai?',
      responseText: 'Article writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
