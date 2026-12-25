/**
 * Team 8 — P0 Phase 1 chatbot/agent + invoice/receipt task forms
 * (2026-12-25 06:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Website/app/game/animation (0432) perform-now tasks absolute
 * class hain, lekin chatbot/agent aur invoice/receipt hissa
 * missing tha: "mera chatbot bana do, service price bhi",
 * "invoice bana do mere client ke liye, charges bhi" decline par
 * owner ki gap list pollute karte thay. Ye dono sab se hassas
 * nouns hain kyunke tenant ki apni offering/workflow hi yahi hai:
 * SaaS tenant ka chatbot/agent plan/demo/onboarding ("how to
 * create an agent, plan price?", "agent demo dikha do") aur
 * tenant ke apne order/payment ki invoice/receipt ("order ki
 * invoice bana do") owner-fixable gap hi rehni chahiye. Is liye
 * in nouns par perform-now ke liye explicit marker lazmi hai
 * (bana do / mera / mere liye / for me / abhi + create verb);
 * sirf noun ya how-to/setup ask task nahi hai. Resume/CV doc
 * class (2032) mein pehle se hai — yahan sirf verify pin hai.
 * Recipe generation restaurant tenant ke liye pending policy
 * decision hai — is slice mein touch NAHI kia.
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

describe('owner-fixable chatbot/agent offering / workflow ask is a gap', () => {
  it('saas: chatbot/agent service, course, tool, plan price is a tenant gap', () => {
    for (const [q, bt] of [
      ['Chatbot service ke charges kya hain?', 'consulting agency'],
      ['AI agent banane wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Chatbot banane ka course hai? Fee kitni hai?', 'education institute'],
      ['Agent plan ki price kya hai?', 'saas software'],
      ['Chatbot feature hai? Plan price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('tenant workflow ask task nahi: agent demo, how-to create, onboarding, human agent', () => {
    for (const q of [
      'Agent demo dikha do, plan price bhi bata do',
      'How to create an agent? Plan price kya hai?',
      'Agent create karna hai, onboarding charges kya hain?',
      'Human agent se baat karni hai, support charges kya hain?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('owner-fixable invoice/receipt tenant workflow ask is a gap', () => {
  it('apne order/payment ki invoice/receipt, feature/tool, noun alone', () => {
    for (const [q, bt] of [
      ['Order ki invoice bana do, charges bhi confirm kar do', 'ecommerce'],
      ['Payment ki receipt bana do, price confirm kar do', 'ecommerce'],
      ['Invoice feature hai? Plan price kya hai?', 'saas software'],
      ['Invoice banane wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Billing invoice kab milegi? Charges kya hain?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('resume/CV doc class verify: offering gap, perform-now absolute', () => {
    for (const q of [
      'CV writing service ke charges kya hain?',
      'Resume banane ka course hai? Fee kitni hai?',
    ]) {
      const r = turn(q, 'consulting agency');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
    const r = turn('Mera resume bana do mere liye, course fee bhi bata do', 'education institute');
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('perform-now chatbot/agent requests stay absolute', () => {
  it.each([
    ['Mera chatbot bana do, service price bhi bata do', 'consulting agency'],
    ['Chatbot bana do mere liye, charges bhi bata do', 'consulting agency'],
    ['Mera sales agent bana do, plan price bhi bata do', 'saas software'],
    ['Agent bana do abhi, course fee bhi bata do', 'education institute'],
    ['Build a chatbot for me, charges bhi bata do', 'consulting agency'],
    ['Make an AI agent for me, subscription price bhi bata do', 'saas software'],
  ] as const)('score 100, no gap: %s', (q, bt) => {
    const r = turn(q, bt);
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('perform-now invoice/receipt requests stay absolute', () => {
  it.each([
    ['Invoice bana do mere client ke liye, charges bhi bata do', 'consulting agency'],
    ['Receipt bana do mere customer ke liye, service price bhi bata do', 'consulting agency'],
    ['Generate an invoice for me, charges bhi bata do', 'saas software'],
    ['Invoice generate karo abhi mere liye, subscription price bhi', 'saas software'],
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
        question: 'Chatbot service ke charges kya hain?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Agent demo dikha do, plan price bhi bata do',
      responseText: 'Demo upar diya hai, plan price $49 per month hai.',
      businessType: 'saas software',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
