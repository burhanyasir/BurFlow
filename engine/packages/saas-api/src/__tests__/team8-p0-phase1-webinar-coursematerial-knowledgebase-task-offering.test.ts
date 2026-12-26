/**
 * Team 8 — P0 Phase 1 webinar, course-material aur
 * knowledge-base task forms (2026-12-26 14:32 PKT
 * supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop/
 * payment).
 *
 * Overlap check pehle: onboarding/demo-video script
 * pehle se script noun (0232) aur video-script noun
 * (1432) mein covered hai, onboarding/demo video (script
 * ke baghair) creative video noun mein, help article
 * article noun (0432) mein, aur webinar presentation/
 * slides creative nouns mein — duplicate slice NAHI,
 * sirf regression cases rakhe. Bare webinar, course
 * material aur knowledge base kisi existing class mein
 * nahi thay, is liye visitor ke apne client/company/
 * team ke liye ye generate karwana decline par owner
 * ki gap list pollute karta tha. Tenant ki apni
 * offering/asset owner-fixable gap hai: webinar setup/
 * hosting service, tenant ka apna webinar/course
 * material/knowledge base (asset), knowledge-base
 * setup service. How-to ask product help hai.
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

describe('owner-fixable webinar/course-material/knowledge-base offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: webinar, course material, knowledge base', () => {
    for (const [q, bt] of [
      ['Mere liye webinar bana do, service fee kitni hai?', 'consulting agency'],
      ['Webinar hosting service ke charges kya hain?', 'consulting agency'],
      ['Apna webinar dikha do, ticket price kya hai?', 'education institute'],
      ['Mere liye course material bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna course material bhej do, course price kya hai?', 'education institute'],
      ['Course material ki price kya hai?', 'education institute'],
      ['Knowledge base setup service ki price kya hai?', 'consulting agency'],
      ['Mere liye knowledge base bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna knowledge base dikha do, support price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a webinar for my company? Tool price kya hai?',
      'Course material kaise banaoon apni team ke liye, tool price kya hai?',
      'Knowledge base kaise banaoon mere company ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now webinar/course-material/knowledge-base for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Webinar bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a webinar for my client, price bhi bata do', 'saas software'],
    ['Course material bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Prepare course materials for my staff, price bhi bata do', 'education institute'],
    ['Knowledge base bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Write a knowledge base for my company, price bhi bata do', 'saas software'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Demo video script likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Onboarding video script likh do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Demo video bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Onboarding video bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Help article likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Webinar presentation bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye knowledge base bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye knowledge base bana do, service fee kitni hai?',
      responseText: 'Knowledge base setup ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
