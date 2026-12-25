/**
 * Team 8 — P0 Phase 1 resume/CV, cover letter aur
 * slogan/tagline task forms (2026-12-25 20:32 PKT supervisor
 * allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * Brochure/flyer/bizplan (1832) ke baad baqi perform-now
 * forms. DOC class overlap pehle check kia: resume/CV aur
 * cover letter (letter) pehle se DOC class mein hain —
 * "mere liye resume bana do", "cover letter likh do mere
 * liye" aur "mere client ke liye CV bana do" DOC
 * perform-now absolute hain, resume/CV/letter writing
 * service offering gap hai; existing policy pin ki hai,
 * badli NAHI. Asal leak: generate/create/prepare/design
 * verbs DOC class mein nahi thay, is liye visitor ke apne
 * client/customer ke liye resume/CV/cover letter generate
 * karwana decline par owner ki gap list pollute karta tha.
 * Slogan/tagline kisi class mein nahi thay — tenant
 * branding service ("mere liye slogan bana do, branding
 * fee?", slogan/tagline service) owner-fixable gap hai,
 * lekin apne shop/business/company ke liye slogan/tagline
 * generate karwana perform-now hai jo owner KB add karke
 * fix nahi kar sakta. How-to ask product help hai. Recipe
 * generation aur legal-advice policy pending/separate
 * decisions hain — guess NAHI kia, touch NAHI kia.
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

describe('owner-fixable resume/cover/slogan offering or tenant service ask is a gap', () => {
  it('tenant service/offering: resume/CV/cover-letter/slogan/tagline service, template', () => {
    for (const [q, bt] of [
      ['Resume writing service ke charges kya hain?', 'consulting agency'],
      ['CV template hai? Subscription price kya hai?', 'saas software'],
      ['Cover letter writing service ki price kya hai?', 'consulting agency'],
      ['Mere liye slogan bana do, branding fee kitni hai?', 'consulting agency'],
      ['Slogan writing service ke charges kya hain?', 'consulting agency'],
      ['Mere liye tagline likh do, service charges kya hain?', 'consulting agency'],
      ['Tagline service ki price kya hai, delivery kitne din?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write a resume for my client? Tool price kya hai?',
      'How to create a slogan for my shop? Tool price kya hai?',
      'Tagline kaise bana doon apne store ke liye, course fee kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('DOC-class overlap barqarar: resume/CV/cover letter bana do/likh do absolute', () => {
    for (const q of [
      'Mere liye resume bana do, fee bhi bata do',
      'Cover letter likh do mere liye, charges bhi bata do',
      'Mere client ke liye CV bana do, charges bhi bata do',
    ]) {
      const r = turn(q, 'consulting agency');
      expect(r.topic, q).toBe('out_of_scope');
      expect(r.isKnowledgeGap, q).toBe(false);
      expect(r.score, q).toBe(100);
    }
  });
});

describe('perform-now resume/cover/slogan for visitor own client/business/shop stays absolute', () => {
  it.each([
    ['Generate a resume for my client, charges bhi bata do', 'consulting agency'],
    ['Create a CV for my customer, price bhi bata do', 'saas software'],
    ['Resume design kar do mere client ke liye, fee bhi bata do', 'consulting agency'],
    ['Generate a cover letter for my client, charges bhi bata do', 'consulting agency'],
    ['Prepare a cover letter for my customer, price bhi bata do', 'saas software'],
    ['Slogan bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a tagline for my business, price bhi bata do', 'saas software'],
    ['Mere store ke liye tagline likh do, fee bhi bata do', 'consulting agency'],
    ['Design a slogan for my company, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye slogan bana do, branding fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye slogan bana do, branding fee kitni hai?',
      responseText: 'Slogan writing ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
