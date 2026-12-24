/**
 * Team 8 — P0 Phase 1 absolute-OOS remaining bare forms
 * (2026-12-24 14:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * 1232 class ka agla hissa: OUT_OF_SCOPE_ALWAYS mein ab bhi bare
 * forms thay — stock market / lottery, "what is your favourite",
 * "your family" — jo per-vertical topic se pehle jeet jatay thay.
 * Tenant ki apni offering walay sawal — education tenant se
 * "stock market course ki fee", store se "lottery ticket ki
 * price", restaurant se "your family deal / favourite dish",
 * ecommerce se "your family pack" — decline par score 100,
 * gap=false: owner ko fixable gap kabhi dikhta hi nahi tha.
 * Ulta asal absolute asks — market crash/prediction, lottery
 * result/winning number, personal age/family/favourite colour —
 * decline correct hi rehna chahiye: owner KB se fix nahi kar sakta.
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

describe('owner-fixable offering ask carrying an absolute word is a gap', () => {
  it('education: stock market course fee/schedule is a tenant gap', () => {
    const fee = turn('Stock market course ki fee kitni hai?', 'education institute');
    expect(fee.topic).toBe('courses');
    expect(fee.flags.declineInScope).toBe(true);
    expect(fee.isKnowledgeGap).toBe(true);
    expect(fee.gapReason).toBe('decline_in_scope');
    expect(fee.score).toBe(75);
    const sched = turn(
      'Stock market course kab start hota hai, schedule kya hai?',
      'education institute',
    );
    expect(sched.isKnowledgeGap).toBe(true);
    expect(sched.topic).not.toBe('out_of_scope');
  });

  it('ecommerce/generic store: stock market book, lottery ticket price', () => {
    const book = turn('Stock market book available hai, price kya hai?');
    expect(book.isKnowledgeGap).toBe(true);
    expect(book.topic).not.toBe('out_of_scope');
    const ticket = turn('Lottery ticket milta hai? Ticket ki price kya hai?', 'convenience store');
    expect(ticket.topic).toBe('pricing');
    expect(ticket.isKnowledgeGap).toBe(true);
    expect(ticket.score).toBe(75);
  });

  it('family pack/deal/plan is a tenant offering, not a personal question', () => {
    const pack = turn('Your family pack available hai, price kya hai?');
    expect(pack.isKnowledgeGap).toBe(true);
    expect(pack.topic).not.toBe('out_of_scope');
    const deal = turn('Your family deal ki price kya hai?', 'restaurant');
    expect(deal.isKnowledgeGap).toBe(true);
    expect(deal.topic).not.toBe('out_of_scope');
    const plan = turn('Your family plan ki pricing kya hai?', 'saas software');
    expect(plan.topic).toBe('pricing');
    expect(plan.isKnowledgeGap).toBe(true);
  });

  it('favourite dish/product is a tenant recommendation ask', () => {
    const dish = turn('What is your favourite dish?', 'restaurant');
    expect(dish.topic).toBe('menu');
    expect(dish.isKnowledgeGap).toBe(true);
    const product = turn('What is your favourite product, price kya hai?');
    expect(product.topic).toBe('pricing');
    expect(product.isKnowledgeGap).toBe(true);
  });
});

describe('absolute asks stay absolute (score 100, no gap)', () => {
  it('market prediction / lottery result / winning number', () => {
    for (const q of [
      'Stock market mein price upar jayega?',
      'Stock market crash hoga kya kal?',
      'Lottery result kya aya hai?',
      'Lottery winning number bata dein, ticket bhi hai mere paas',
      'Stock market ke baare mein batao',
      'Lottery jeetne ka tareeqa kya hai?',
    ]) {
      const r = turn(q);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('personal age/family/favourite colour, even with a topic word', () => {
    for (const [q, bt] of [
      ['What is your age? Phone par bata dein', 'ecommerce'],
      ['Your family kahan rehti hai, address kya hai?', 'ecommerce'],
      ['What is your favourite colour, price bhi bata dein?', 'ecommerce'],
      ['Are you married? Support par bata dein', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('mixed ask with explicit market half stays absolute', () => {
    // Multi-ask gap policy Burhan decision pending (1032/1232
    // reports); explicit market half ka jeetna 1232 pin ke mutabiq
    // barqarar rakha, guess nahi kia.
    const r = turn(
      'Stock market course ki fee kitni hai? Stock market crash hoga kya?',
      'education institute',
    );
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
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
        question: 'Stock market course ki fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });
});
