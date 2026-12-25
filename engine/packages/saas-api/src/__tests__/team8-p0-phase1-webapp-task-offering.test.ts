/**
 * Team 8 — P0 Phase 1 website/app/game/animation task forms
 * (2026-12-25 04:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Creative/media (0032) + music/video/presentation (0232)
 * perform-now tasks absolute class hain service-offering
 * carve-out ke saath, lekin website/app/game/animation hissa
 * missing tha: "meri website bana do", "app bana do mere liye",
 * "game bana do", "animation bana do abhi" decline par owner ki
 * gap list pollute karte thay (price/charges/fee word =
 * pricing/courses topic) — owner ye KB mein add karke fix nahi
 * kar sakta, ye perform-now build task hai. Ye sab se hassas
 * hissa hai kyunke SaaS/agency tenant ki apni offering hi
 * website/app development hoti hai: website/app/game/animation
 * development service, course, tool/feature aur tenant ke apne
 * asset ki ask ("app demo dikha do", "website ka link bhej do")
 * owner-fixable gap hi rehni chahiye. Sirf noun wala sawal
 * ("game ki price?", "animation book ki price?") task nahi hai.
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

describe('owner-fixable website/app/game/animation offering / tenant asset ask is a gap', () => {
  it('agency/saas: website/app development service, tool/feature price is a tenant gap', () => {
    for (const [q, bt] of [
      ['Website development service ke charges kya hain?', 'consulting agency'],
      ['Website banane ki service ki price kya hai?', 'consulting agency'],
      ['App development service ke charges kya hain?', 'consulting agency'],
      ['Website banane wala tool hai? Subscription price kya hai?', 'saas software'],
      ['App banane ka feature hai? Plan price kya hai?', 'saas software'],
      ['Game development service ke charges kya hain?', 'consulting agency'],
      ['Animation banane wala tool hai? Subscription price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('education: website/app/game/animation course fee is a tenant gap', () => {
    for (const q of [
      'Website development seekhne ka course hai? Fee kitni hai?',
      'App banane ka course hai? Fee kitni hai?',
      'Game development ki classes hain? Fee kitni hai?',
      'Animation seekhne ka course hai? Fee kitni hai?',
    ]) {
      const r = turn(q, 'education institute');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('tenant asset ask task nahi: app demo / website link bhej-dikha do', () => {
    for (const [q, bt] of [
      ['App demo dikha do, plan price bhi bata do', 'saas software'],
      ['Website ka link bhej do, price bhi bata do', 'consulting agency'],
      ['Game ka demo dikha do, price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('noun alone is not a task: game price, animation book, website template', () => {
    for (const q of [
      'Game ki price kya hai?',
      'Animation book ki price kya hai?',
      'Website template ki price kya hai?',
      'App wali watch available hai? Price bhi bata dein',
    ]) {
      const r = turn(q, 'ecommerce');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now website/app/game/animation requests stay absolute', () => {
  it.each([
      ['Meri website bana do, service price bhi bata do', 'consulting agency'],
      ['Website bana do mere liye, charges bhi bata do', 'consulting agency'],
      ['Meri website develop kar do abhi, service charges bhi', 'consulting agency'],
      ['App bana do mere liye, service charges bhi bata do', 'consulting agency'],
      ['Mera app bana do, course fee bhi bata do', 'education institute'],
      ['Game bana do, course fee bhi bata do', 'education institute'],
      ['Meri game bana do abhi, price bhi bata do', 'consulting agency'],
      ['Animation bana do abhi, service price bhi bata do', 'consulting agency'],
      ['Make a website for me, service price bhi bata do', 'consulting agency'],
      ['Build an app for me, charges bhi bata do', 'consulting agency'],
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
        question: 'Website development service ke charges kya hain?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'App demo dikha do, plan price bhi bata do',
      responseText: 'Demo upar diya hai, plan price $49 per month hai.',
      businessType: 'saas software',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
