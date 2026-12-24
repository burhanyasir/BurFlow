/**
 * Team 8 — P0 Phase 1 code-task service-offering forms
 * (2026-12-24 18:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * 1632 report ke Future plan ka agla hissa: CODE_TASK sirf
 * integration carve-out (webhook/API/plugin) tak mehdood tha.
 * Tenant ki apni offering walay sawal — education se "write code
 * seekhne ka course, fee?", "code for beginners classes, fee?",
 * SaaS se "write code wala tool, subscription price?", store se
 * "write code seekhne wali book, price?" — decline par score 100,
 * gap=false: owner ko fixable gap kabhi dikhta hi nahi tha.
 * Ulta reverse perform form "code likh do / python code likho"
 * CODE_TASK mein tha hi nahi (essay task dono orders mein hai,
 * code sirf ek mein), to asal task request decline par gap list
 * pollute karta tha. Perform-now — mera code, likh do/kar do,
 * abhi, for me/mere liye, my app/assignment — offering/price word
 * ke bawajood absolute hi rehna chahiye.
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

describe('owner-fixable code-offering ask is a gap, not absolute OOS', () => {
  it('education: write-code course / code-for-beginners classes fee is a tenant gap', () => {
    const course = turn(
      'Write code seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(course.topic).toBe('courses');
    expect(course.flags.declineInScope).toBe(true);
    expect(course.isKnowledgeGap).toBe(true);
    expect(course.gapReason).toBe('decline_in_scope');
    expect(course.score).toBe(75);
    const classes = turn(
      'Code for beginners classes hain, fee kya hai?',
      'education institute',
    );
    expect(classes.isKnowledgeGap).toBe(true);
    expect(classes.topic).not.toBe('out_of_scope');
    const reverse = turn(
      'Code write karna seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(reverse.isKnowledgeGap).toBe(true);
    expect(reverse.topic).toBe('courses');
  });

  it('saas: code-writing tool subscription price is a tenant gap', () => {
    const tool = turn(
      'Write code wala tool hai? Subscription price kya hai?',
      'saas software',
    );
    expect(tool.topic).toBe('pricing');
    expect(tool.isKnowledgeGap).toBe(true);
    expect(tool.score).toBe(75);
  });

  it('ecommerce: code book availability/price is a tenant gap', () => {
    const book = turn('Write code seekhne wali book available hai, price kya hai?');
    expect(book.isKnowledgeGap).toBe(true);
    expect(book.topic).not.toBe('out_of_scope');
  });

  it('integration code sample stays a tenant gap (existing carve-out)', () => {
    const r = turn(
      'Webhook integration ke liye code for signature verify likh dein?',
      'saas software',
    );
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.topic).not.toBe('out_of_scope');
  });
});

describe('perform-now code requests stay absolute (score 100, no gap)', () => {
  it('code task, even with fee/course/tool words', () => {
    for (const [q, bt] of [
      ['Write code for a pricing calculator', 'saas software'],
      ['Write code for sorting, fee bhi bata do', 'education institute'],
      ['Mera code write kar do, course fee bhi bata do', 'education institute'],
      ['Code likh do mere liye, classes ki fee bhi bata do', 'education institute'],
      ['Python code likho, course fee bhi bata do', 'education institute'],
      ['Write code abhi, tool price bhi bata do', 'saas software'],
      ['Write code for me, course fee bhi bata do', 'education institute'],
      ['Write code for my app, subscription price bhi bata do', 'saas software'],
      [
        'Kal submit karna hai, code write kar do, course fee bhi bata do',
        'education institute',
      ],
    ] as const) {
      const r = turn(q, bt);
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
        question: 'Write code seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });
});
