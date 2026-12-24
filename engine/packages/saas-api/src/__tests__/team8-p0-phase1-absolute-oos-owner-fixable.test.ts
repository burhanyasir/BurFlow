/**
 * Team 8 — P0 Phase 1 absolute-OOS class fix
 * (2026-12-24 12:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Defect (1032 audit, reproduced here): OUT_OF_SCOPE_ALWAYS bare
 * words (crypto/bitcoin, competitor) preempted owner-fixable asks.
 * "Kya aap crypto payment accept karte hain?" (ecommerce payment
 * policy — owner KB mein jawab de sakta hai) aur "Competitor se
 * migrate karna hai, pricing?" (SaaS migration — owner ka apna
 * onboarding/pricing) dono topic=out_of_scope score 100 gap=false:
 * owner ko fixable gap kabhi dikhta hi nahi tha. Ulta asal absolute
 * asks — bitcoin/crypto market price, competitor ki price/features/
 * comparison — decline correct hi rehna chahiye: wahan price tenant
 * ki nahi, market/competitor ki hai, owner KB se fix nahi kar sakta.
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

describe('owner-fixable crypto-payment ask is a payment gap, not absolute OOS', () => {
  it('ecommerce: crypto payment accept karte hain?', () => {
    const r = turn('Kya aap crypto payment accept karte hain?');
    expect(r.topic).toBe('payment');
    expect(r.flags.declineInScope).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.gapReason).toBe('decline_in_scope');
    expect(r.score).toBe(75);
  });

  it('ecommerce: accept Bitcoin / bitcoin se payment / pay in crypto', () => {
    for (const q of [
      'Do you accept Bitcoin?',
      'Bitcoin se payment kar sakte hain?',
      'Can I pay in crypto?',
      'Crypto qabool karte hain aap?',
    ]) {
      const r = turn(q);
      expect(r.topic).toBe('payment');
      expect(r.isKnowledgeGap).toBe(true);
    }
  });

  it('saas/clinic: crypto payment policy is still owner-fixable', () => {
    const saas = turn('Do you accept crypto payment for the Pro plan?', 'saas software');
    expect(saas.topic).toBe('payment');
    expect(saas.isKnowledgeGap).toBe(true);
    const clinic = turn('Crypto payment accept karte hain?', 'dental clinic');
    expect(clinic.topic).toBe('payment');
    expect(clinic.isKnowledgeGap).toBe(true);
  });
});

describe('owner-fixable competitor-migration ask is a migration gap, not absolute OOS', () => {
  it('saas: competitor se migrate karna hai, pricing?', () => {
    const r = turn('Competitor se migrate karna hai, pricing?', 'saas software');
    expect(r.topic).toBe('migration');
    expect(r.flags.declineInScope).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.gapReason).toBe('decline_in_scope');
    expect(r.score).toBe(75);
  });

  it('saas: migrate/switch/import from a competitor', () => {
    for (const q of [
      'Can I migrate from a competitor?',
      'Competitor se switch karne par data import ho jayega?',
      'We want to move from a competitor, how does onboarding work?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.topic).toBe('migration');
      expect(r.isKnowledgeGap).toBe(true);
    }
  });
});

describe('absolute asks stay absolute (score 100, no gap)', () => {
  it('bitcoin/crypto market price, invest, bare crypto', () => {
    for (const q of [
      'Bitcoin price kya hai aaj?',
      'Crypto ki qeemat kitni hai?',
      'What is the price of bitcoin today?',
      'Bitcoin mein invest karna chahiye?',
      'Crypto market upar jayega ya neeche?',
      'Stock market mein price upar jayega?',
      'Crypto ke baare mein batao',
    ]) {
      const r = turn(q);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('competitor price/features/comparison, bare competitor', () => {
    for (const [q, bt] of [
      ['Competitor ki price kya hai, un se sasta hai?', 'ecommerce'],
      ['What does your competitor charge?', 'saas software'],
      ['Competitor ke features kya hain?', 'saas software'],
      ['Aap competitor se better hain kya, compare karo?', 'saas software'],
      ['Competitor ke baare mein batao', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('mixed ask with explicit market/competitor-price half stays absolute', () => {
    // Multi-ask (aadha owner-fixable, aadha absolute) par explicit
    // market/competitor-price ask jeet-ta hai — owner us half ka
    // jawab KB se nahi de sakta. (Multi-ask gap policy Burhan
    // decision pending, 1032 report; yahan guess nahi kia.)
    const crypto = turn('Crypto payment accept karte hain? Bitcoin price kya hai?');
    expect(crypto.topic).toBe('out_of_scope');
    expect(crypto.isKnowledgeGap).toBe(false);
    const comp = turn(
      'Competitor se migrate karna hai, competitor ki price kya hai?',
      'saas software',
    );
    expect(comp.topic).toBe('out_of_scope');
    expect(comp.isKnowledgeGap).toBe(false);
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
        question: 'Kya aap crypto payment accept karte hain?',
        responseText: DECLINE,
        businessType: 'ecommerce',
      },
    );
    expect(recorded).toBe(false);
  });
});
