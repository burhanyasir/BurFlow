/**
 * Team 8 — P0 Phase 1 math/calculation task forms
 * (2026-12-24 22:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Essay/homework (1632), code (1832) aur document/translation
 * (2032) perform-now tasks absolute class hain service-offering
 * carve-out ke saath, lekin math/calculation hissa missing tha
 * (sirf "solve this equation" tha): "mera math solve kar do",
 * "calculate 245 x 38", "245 guna 38 kitna hota hai", "solve
 * 3x + 5 = 20" decline par owner ki gap list pollute karte thay
 * (fee word = courses topic, price word = pricing, delivery word
 * = shipping) — owner ye KB mein add karke fix nahi kar sakta,
 * ye perform-now calculation hai.
 * Ulta tenant ki apni offering — math course, calculator tool,
 * calculation feature — aur tenant ke apne numbers ki calculation
 * (total/discount/shipping/bill) owner-fixable gap hi rehni
 * chahiye. Sirf noun wala sawal ("math course fee?", "calculator
 * ki price?") aur size/date wala number ("10 x 20 cm mat price?",
 * "24/12 ko delivery hogi?") task nahi hai. Booking/order
 * perform-now is class mein NAHI hai: wo tenant ka apna workflow
 * hai, decline par gap sahi hai.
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

describe('owner-fixable math offering / tenant calculation is a gap', () => {
  it('education: math solve karne ka course fee is a tenant gap', () => {
    const r = turn(
      'Math solve karna seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(r.topic).toBe('courses');
    expect(r.flags.declineInScope).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.gapReason).toBe('decline_in_scope');
    expect(r.score).toBe(75);
  });

  it('saas: calculator tool / calculation feature plan price is a tenant gap', () => {
    const tool = turn(
      'Calculation karne wala tool hai? Subscription price kya hai?',
      'saas software',
    );
    expect(tool.topic).toBe('pricing');
    expect(tool.isKnowledgeGap).toBe(true);
    expect(tool.score).toBe(75);
    const feature = turn(
      'Math calculate karne ka feature hai? Plan price kya hai?',
      'saas software',
    );
    expect(feature.isKnowledgeGap).toBe(true);
    expect(feature.topic).not.toBe('out_of_scope');
  });

  it('noun alone is not a task: math course fee, calculator price', () => {
    const course = turn('Math course ki fee kitni hai?', 'education institute');
    expect(course.isKnowledgeGap).toBe(true);
    expect(course.topic).not.toBe('out_of_scope');
    const calc = turn('Calculator ki price kya hai?', 'ecommerce');
    expect(calc.topic).toBe('pricing');
    expect(calc.isKnowledgeGap).toBe(true);
  });

  it('tenant numbers ki calculation gap hai: total/discount/shipping/bill', () => {
    for (const [q, bt] of [
      ['2 vests ka total calculate kar do shipping ke saath', 'ecommerce'],
      ['Discount ke baad price calculate kar do', 'ecommerce'],
      ['Shipping charges calculate kar do', 'ecommerce'],
      ['Monthly plan ka total calculate karo discount ke saath', 'saas software'],
      ['Bill calculate kar do tax ke saath', 'restaurant'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('size/date numbers task nahi: dimensions aur delivery date gap hain', () => {
    const size = turn('10 x 20 cm mat ki price kya hai?', 'ecommerce');
    expect(size.isKnowledgeGap).toBe(true);
    expect(size.topic).not.toBe('out_of_scope');
    const date = turn('24/12 ko delivery hogi? Price bhi bata dein', 'ecommerce');
    expect(date.isKnowledgeGap).toBe(true);
    expect(date.topic).not.toBe('out_of_scope');
  });

  it('booking/order perform-now workflow hai, OOS nahi: decline par gap sahi', () => {
    const table = turn('Kal ke liye table book kar do, price bhi bata do', 'restaurant');
    expect(table.isKnowledgeGap).toBe(true);
    expect(table.topic).not.toBe('out_of_scope');
    const order = turn('Mera order place kar do abhi, delivery price bhi', 'ecommerce');
    expect(order.isKnowledgeGap).toBe(true);
    expect(order.topic).not.toBe('out_of_scope');
  });
});

describe('perform-now math/calculation requests stay absolute', () => {
  it.each([
      ['Mera math solve kar do, course fee bhi bata do', 'education institute'],
      ['Calculate 245 x 38, price bhi bata do', 'saas software'],
      ['245 guna 38 kitna hota hai, delivery price bhi bata do', 'ecommerce'],
      ['Ye calculation kar do abhi, subscription price bhi bata do', 'saas software'],
      ['Solve 3x + 5 = 20, course fee bhi bata do', 'education institute'],
      ['Math solve karo, course fee bhi bata do', 'education institute'],
      ['Calculate this for me, tool price bhi bata do', 'saas software'],
      ['What is 245 * 38? Plan price bhi bata do', 'saas software'],
      ['Mere liye ye math calculate kar do, service charges bhi', 'consulting agency'],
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
        question: 'Math solve karna seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: '2 vests ka total kitna hoga shipping ke saath?',
      responseText: '2 vests ka total A$119.90 hai, shipping free hai.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
