/**
 * Team 8 — P0 Phase 1 music/video/presentation task forms
 * (2026-12-25 02:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Creative/media (0032) perform-now tasks absolute class hain
 * service-offering carve-out ke saath, lekin music/video/
 * presentation hissa missing tha: "mera song compose kar do",
 * "video edit kar do", "presentation bana do", "slides bana do"
 * decline par owner ki gap list pollute karte thay (fee/charges/
 * price word = courses/pricing topic) — owner ye KB mein add
 * karke fix nahi kar sakta, ye perform-now media task hai.
 * Ulta tenant ki apni offering — music production course, video
 * editing service, video tool/feature, presentation course — aur
 * tenant ke apne asset ki ask ("product ki video bhej do", "demo
 * video dikha do", "presentation bhej do") owner-fixable gap hi
 * rehni chahiye. Sirf noun wala sawal ("music book ki price?",
 * "presentation template ki price?") task nahi hai. Recipe
 * generation restaurant tenant ke liye pending policy decision
 * hai — is slice mein touch NAHI kia.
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

describe('owner-fixable media offering / tenant asset ask is a gap', () => {
  it('education: music production / presentation course fee is a tenant gap', () => {
    const music = turn(
      'Music production seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(music.topic).toBe('courses');
    expect(music.flags.declineInScope).toBe(true);
    expect(music.isKnowledgeGap).toBe(true);
    expect(music.gapReason).toBe('decline_in_scope');
    expect(music.score).toBe(75);
    for (const q of [
      'Song compose karne ka course hai? Fee kitni hai?',
      'Presentation banane ka course hai? Fee kitni hai?',
      'Video editing seekhne ki classes hain? Fee kitni hai?',
    ]) {
      const r = turn(q, 'education institute');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('agency/saas: video editing service, video tool/feature price is a tenant gap', () => {
    for (const [q, bt] of [
      ['Video editing service ke charges kya hain?', 'consulting agency'],
      ['Presentation design service ki price kya hai?', 'consulting agency'],
      ['Video edit karne wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Video upload karne ka feature hai? Plan price kya hai?', 'saas software'],
      ['Compose song wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Music production service ke charges kya hain?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('tenant asset ask task nahi: video/presentation bhej-dikha do', () => {
    for (const [q, bt] of [
      ['Product ki video bhej do, price bhi bata do', 'ecommerce'],
      ['Demo video dikha do, plan price bhi bata do', 'saas software'],
      ['Course ki presentation bhej dein, fee bhi bata dein', 'education institute'],
      ['Apni shop ki reel dikha do, address bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('noun alone is not a task: music book, presentation template, video course material', () => {
    for (const q of [
      'Music book ki price kya hai?',
      'Presentation template ki price kya hai?',
      'Song wali ringtone available hai? Price bhi bata dein',
    ]) {
      const r = turn(q, 'ecommerce');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now music/video/presentation requests stay absolute', () => {
  it.each([
      ['Mera song compose kar do, course fee bhi bata do', 'education institute'],
      ['Music bana do mere liye, service charges bhi bata do', 'consulting agency'],
      ['Meri video edit kar do abhi, service charges bhi', 'consulting agency'],
      ['Video bana do, tool price bhi bata do', 'saas software'],
      ['Ek reel bana do, price bhi bata do', 'consulting agency'],
      ['Presentation bana do mere liye, service price bhi bata do', 'consulting agency'],
      ['Slides bana do, course fee bhi bata do', 'education institute'],
      ['Compose a song for me, course fee bhi bata do', 'education institute'],
      ['Gaana bana do, charges bhi bata do', 'consulting agency'],
      ['Make a presentation for me, service price bhi bata do', 'consulting agency'],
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
        question: 'Music production seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Product ki video bhej do, price bhi bata do',
      responseText: 'Vest ki video upar di hai, price A$59.95 hai, shipping free hai.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
