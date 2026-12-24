/**
 * Team 8 — P0 Phase 1 essay/homework-task service-offering forms
 * (2026-12-24 16:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * 1432 report ke Future plan ka agla hissa: OUT_OF_SCOPE_ALWAYS
 * mein essay/poem write, homework solve/complete aur "solve this
 * equation" bare task forms thay jo per-vertical topic se pehle
 * jeet jatay thay. Tenant ki apni offering walay sawal —
 * education tenant se "essay write karna seekhne ka course, fee?",
 * "homework solve karne ki service, charges?", SaaS se "solve
 * this equation wala tool, subscription price?" — decline par
 * score 100, gap=false: owner ko fixable gap kabhi dikhta hi nahi
 * tha. Ulta asal task request — "mera essay likh do", "kal submit
 * karna hai homework complete kar do", equation with digits —
 * decline correct hi rehna chahiye, offering/price word ke
 * bawajood: wo kaam agent se abhi karwana hai, KB se fix nahi hota.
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

describe('owner-fixable task-offering ask is a gap, not absolute OOS', () => {
  it('education: essay/poem write course/classes fee is a tenant gap', () => {
    const essay = turn(
      'Essay write karna seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(essay.topic).toBe('courses');
    expect(essay.flags.declineInScope).toBe(true);
    expect(essay.isKnowledgeGap).toBe(true);
    expect(essay.gapReason).toBe('decline_in_scope');
    expect(essay.score).toBe(75);
    const poem = turn(
      'Poem write karne ki classes hain, fee kya hai?',
      'education institute',
    );
    expect(poem.isKnowledgeGap).toBe(true);
    expect(poem.topic).not.toBe('out_of_scope');
  });

  it('education/generic: homework solve service charges is a tenant gap', () => {
    const svc = turn(
      'Homework solve karne ki service hai? Charges kya hain?',
      'education institute',
    );
    expect(svc.topic).toBe('services');
    expect(svc.isKnowledgeGap).toBe(true);
    expect(svc.score).toBe(75);
  });

  it('saas: equation-solver tool subscription price is a tenant gap', () => {
    const tool = turn(
      'Solve this equation wala tool hai? Subscription price kya hai?',
      'saas software',
    );
    expect(tool.topic).toBe('pricing');
    expect(tool.isKnowledgeGap).toBe(true);
    expect(tool.score).toBe(75);
  });

  it('ecommerce: essay book availability/price is a tenant gap', () => {
    const book = turn('Essay likho wali book available hai, price kya hai?');
    expect(book.isKnowledgeGap).toBe(true);
    expect(book.topic).not.toBe('out_of_scope');
  });
});

describe('perform-now task requests stay absolute (score 100, no gap)', () => {
  it('essay/homework task, even with fee/service/course words', () => {
    for (const [q, bt] of [
      ['Pricing par essay write kar do', 'saas software'],
      ['Mera homework solve kar do, fee bhi bata do', 'education institute'],
      ['Mera essay likh do, service charges kitne loge?', 'education institute'],
      [
        'Kal submit karna hai, homework complete kar do, course fee bhi bata do',
        'education institute',
      ],
      ['Poem likh do mere liye, classes ki fee bhi bata do', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('equation with actual content stays absolute, tool word ke bawajood', () => {
    for (const q of [
      'Solve this equation: 2x+3=7, tool price bhi bata do',
      'Solve this equation abhi, subscription price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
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
        question: 'Essay write karna seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });
});
