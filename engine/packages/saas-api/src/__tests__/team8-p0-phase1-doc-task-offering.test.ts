/**
 * Team 8 — P0 Phase 1 document/translation task forms
 * (2026-12-24 20:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Essay/homework (1632) aur code (1832) perform-now tasks absolute
 * class hain service-offering carve-out ke saath, lekin isi class
 * ka document hissa missing tha: "mera email likh do", "resume
 * likh do mere liye", "ye paragraph translate kar do", "is
 * document ki summary bana do" decline par owner ki gap list
 * pollute karte thay (email = support topic, price/fee word =
 * pricing/courses topic, baqi unknown-topic gap) — owner ye KB
 * mein add karke fix nahi kar sakta, ye perform-now task hai.
 * Ulta tenant ki apni offering — email-writing course, CV writing
 * service, summarize tool, translation service, email feature —
 * owner-fixable gap hi rehna chahiye, aur sirf noun wala sawal
 * ("admission application form, deadline?") task nahi hai.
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

describe('owner-fixable document/translation offering ask is a gap', () => {
  it('education: email-writing course fee is a tenant gap', () => {
    const r = turn(
      'Email likhna seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(r.topic).toBe('courses');
    expect(r.flags.declineInScope).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.gapReason).toBe('decline_in_scope');
    expect(r.score).toBe(75);
  });

  it('generic: CV writing service charges is a tenant gap', () => {
    const r = turn('CV writing service hai? Charges kya hain?', 'consulting agency');
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.topic).not.toBe('out_of_scope');
  });

  it('saas: summarize tool / email feature plan price is a tenant gap', () => {
    const tool = turn(
      'Document summarize karne wala tool hai? Subscription price kya hai?',
      'saas software',
    );
    expect(tool.topic).toBe('pricing');
    expect(tool.isKnowledgeGap).toBe(true);
    expect(tool.score).toBe(75);
    const feature = turn(
      'Email likhne ka feature hai? Plan price kya hai?',
      'saas software',
    );
    expect(feature.isKnowledgeGap).toBe(true);
    expect(feature.topic).not.toBe('out_of_scope');
  });

  it('generic: translation service price is a tenant gap (noun, no task)', () => {
    const r = turn('Translation service hai? Price kya hai?', 'consulting agency');
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.topic).not.toBe('out_of_scope');
  });

  it('education: admission application form noun alone is not a task', () => {
    const r = turn(
      'Admission application form kahan milega, deadline kya hai?',
      'education institute',
    );
    expect(r.topic).toBe('admission');
    expect(r.isKnowledgeGap).toBe(true);
  });
});

describe('perform-now document/translation requests stay absolute', () => {
  it.each([
      ['Mera email likh do, course fee bhi bata do', 'education institute'],
      ['Write a leave application for me, course fee bhi bata do', 'education institute'],
      ['Resume likh do mere liye, service charges bhi bata do', 'consulting agency'],
      ['Mera CV bana do, price bhi bata do', 'consulting agency'],
      ['Ye paragraph translate kar do, tool subscription price bhi bata do', 'saas software'],
      ['Translate this into Urdu, service price bhi bata do', 'consulting agency'],
      ['Is document ki summary bana do abhi, app price bhi bata do', 'saas software'],
      ['Summarize this article, subscription price bhi bata do', 'saas software'],
      ['Email likho, course fee bhi bata do', 'education institute'],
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
        question: 'Email likhna seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Support email kya hai?',
      responseText: 'Support email support@example.com hai, hum reply kar dein ge.',
      businessType: 'saas software',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
