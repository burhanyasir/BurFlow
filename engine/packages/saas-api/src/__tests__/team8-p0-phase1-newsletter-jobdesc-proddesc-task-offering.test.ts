/**
 * Team 8 — P0 Phase 1 newsletter/email-campaign, job
 * description and product description task forms (2026-12-25
 * 16:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/
 * env/login/checkout/Whop/payment).
 *
 * Adcopy/survey/press (1432) ke baad baqi perform-now forms:
 * ye nouns bhi tenant ki apni service/asset/workflow hain —
 * agency ki newsletter/email-campaign service, tenant ki
 * hiring (job description/posting), tenant ki catalogue copy
 * (product description). Is liye "mere liye newsletter likh
 * do, fee?", "mere liye email campaign likh do, service
 * charges?", "job description bhej do, apply kaise karoon?"
 * aur "is product ki description bhej do, price?" tenant
 * service/asset ask hain, owner-fixable gap. Email noun
 * pehle se DOC class mein hai, is liye campaign-qualified
 * email ka overlap khaas check kia: plain "mera email likh
 * do mere liye" DOC absolute barqarar, lekin campaign
 * service ask DOC se absolute NAHI hona chahiye.
 * Perform-now sirf tab hai jab visitor apne client/customer,
 * apne business/shop/store/company ke liye content generate
 * karwaye — owner ye KB add karke fix nahi kar sakta.
 * How-to ask product help hai. Recipe generation aur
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

describe('owner-fixable newsletter/jobdesc/proddesc offering or tenant service ask is a gap', () => {
  it('tenant service/asset: mere liye newsletter/email campaign/job description/product description, hiring/catalogue ask', () => {
    for (const [q, bt] of [
      ['Mere liye newsletter likh do, fee kitni hai?', 'consulting agency'],
      ['Newsletter service ke charges kya hain?', 'consulting agency'],
      ['Newsletter tool hai? Subscription price kya hai?', 'saas software'],
      ['Mere liye email campaign likh do, service charges kya hain?', 'consulting agency'],
      ['Email campaign service ki price kya hai?', 'consulting agency'],
      ['Marketing email likh do mere liye, fee kitni hai?', 'consulting agency'],
      ['Mere liye job description likh do, service fee kitni hai?', 'consulting agency'],
      ['Job description bhej do, apply kaise karoon, salary kitni hai?', 'consulting agency'],
      ['Hiring service ke charges kya hain, job posting bhi karte hain?', 'consulting agency'],
      ['Mere liye product description likh do, service charges kya hain?', 'consulting agency'],
      ['Is vest ki product description bhej do, price kya hai?', 'ecommerce'],
      ['Catalogue copy service ki price kya hai?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to write a newsletter for my shop? Tool price kya hai?',
      'Job description kaise likh doon apne company ke liye, course fee kya hai?',
      'How to write a product description for my store? Subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('plain email DOC class overlap barqarar: mera email likh do absolute', () => {
    const r = turn('Mera email likh do mere liye, fee bhi bata do', 'consulting agency');
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('perform-now newsletter/jobdesc/proddesc for visitor own client/business/shop stays absolute', () => {
  it.each([
    ['Newsletter likh do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Write a newsletter for my store, charges bhi bata do', 'saas software'],
    ['Email campaign likh do mere business ke liye, charges bhi bata do', 'consulting agency'],
    ['Draft a marketing email for my client, fee bhi bata do', 'consulting agency'],
    ['Job description likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Generate a job description for my team, price bhi bata do', 'saas software'],
    ['Product description likh do mere store ke liye, charges bhi bata do', 'consulting agency'],
    ['Mere customer ke liye product description bana do, price bhi bata do', 'saas software'],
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
        question: 'Mere liye newsletter likh do, fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye newsletter likh do, fee kitni hai?',
      responseText: 'Newsletter ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
