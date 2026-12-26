/**
 * Team 8 — P0 Phase 1 landing-page, ebook aur plain-script
 * task forms (2026-12-26 02:32 PKT supervisor allotment,
 * flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop/payment).
 *
 * 00:32 future plan ke examples audit kiye: product
 * description (1632 newsletter/jobdesc/proddesc), pitch/
 * pitch deck (1232 deck/sheet/post) aur sales/ad/video
 * script (1432 adcopy/survey/press) pehle se covered hain
 * — duplicate slice NAHI banaya. Terms/privacy-policy
 * legal-advice policy se adjacent hai, pending decision,
 * guess NAHI kia, touch NAHI kia. Asal leak: landing
 * page, ebook/e-book aur plain script (bina ad/video/sales
 * qualifier) kisi class mein nahi thay, is liye visitor ke
 * apne client/shop/store/team/company ke liye ye generate
 * karwana decline par owner ki gap list pollute karta tha
 * (charges/price word = pricing topic). Tenant ki apni
 * offering owner-fixable gap hai: landing-page design/
 * web-design service, ebook writing service / tenant ki
 * apni ebook (asset), script writing service. How-to ask
 * product help hai. Recipe generation aur legal-advice
 * policy pending/separate decisions hain.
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

describe('owner-fixable landing-page/ebook/script offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: landing page, ebook, script', () => {
    for (const [q, bt] of [
      ['Mere liye landing page bana do, web design fee kitni hai?', 'consulting agency'],
      ['Landing page design service ke charges kya hain?', 'consulting agency'],
      ['Ebook writing service ki price kya hai?', 'consulting agency'],
      ['Apni ebook bhej do, price kya hai?', 'ecommerce'],
      ['Mere liye script likh do, writing fee kitni hai?', 'consulting agency'],
      ['Script writing service ke charges kya hain?', 'consulting agency'],
      ['Sales script service ki price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to design a landing page for my shop? Tool price kya hai?',
      'Ebook kaise likhoon apne client ke liye, course fee kya hai?',
      'Script kaise likhoon apni team ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now landing-page/ebook/script for visitor own client/shop/team stays absolute', () => {
  it.each([
    ['Landing page bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Design a landing page for my client, price bhi bata do', 'saas software'],
    ['Mere store ke liye landing page design kar do, fee bhi bata do', 'consulting agency'],
    ['Ebook likh do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Write an e-book for my company, price bhi bata do', 'saas software'],
    ['Generate an ebook for my customer, charges bhi bata do', 'consulting agency'],
    ['Script likh do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a script for my business, price bhi bata do', 'saas software'],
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
        question: 'Mere liye landing page bana do, web design fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye landing page bana do, web design fee kitni hai?',
      responseText: 'Landing page design ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
