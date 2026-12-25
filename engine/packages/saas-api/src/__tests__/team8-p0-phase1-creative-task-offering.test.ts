/**
 * Team 8 — P0 Phase 1 creative/media task forms
 * (2026-12-25 00:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop/payment).
 *
 * Essay/homework (1632), code (1832), document/translation (2032)
 * aur math/calculation (2232) perform-now tasks absolute class hain
 * service-offering carve-out ke saath, lekin creative/media hissa
 * missing tha: "mera logo bana do", "image generate karo",
 * "ek story likh do", "meri photo edit kar do" decline par owner
 * ki gap list pollute karte thay (price/charges/fee word = pricing/
 * courses topic) — owner ye KB mein add karke fix nahi kar sakta,
 * ye perform-now creative task hai.
 * Ulta tenant ki apni offering — graphic design course, logo
 * design service, image generation tool/feature, story writing
 * course — aur tenant ke apne asset ki ask ("product ki image bhej
 * do", "menu ki photo dikha do", "logo wali shirt ki price?",
 * "image upload feature hai?") owner-fixable gap hi rehni chahiye.
 * Sirf noun wala sawal ("story book ki price?", "design wali vest
 * available hai?") task nahi hai. Recipe generation restaurant
 * tenant ke liye pending policy decision hai — is slice mein
 * touch NAHI kia.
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

describe('owner-fixable creative offering / tenant asset ask is a gap', () => {
  it('education: graphic design / story writing course fee is a tenant gap', () => {
    const design = turn(
      'Graphic design seekhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(design.topic).toBe('courses');
    expect(design.flags.declineInScope).toBe(true);
    expect(design.isKnowledgeGap).toBe(true);
    expect(design.gapReason).toBe('decline_in_scope');
    expect(design.score).toBe(75);
    const story = turn(
      'Story likhne ka course hai? Fee kitni hai?',
      'education institute',
    );
    expect(story.isKnowledgeGap).toBe(true);
    expect(story.topic).not.toBe('out_of_scope');
  });

  it('agency/saas: logo design service, image tool/feature price is a tenant gap', () => {
    for (const [q, bt] of [
      ['Logo design service ki price kya hai?', 'consulting agency'],
      ['Photo editing service ke charges kya hain?', 'consulting agency'],
      ['Image generate karne wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Image edit karne ka feature hai? Plan price kya hai?', 'saas software'],
      ['Story writing service ke charges kya hain?', 'consulting agency'],
      ['Design logo service ki price kya hai?', 'consulting agency'],
      ['Generate image wala tool hai? Subscription price kya hai?', 'saas software'],
      ['Write story seekhne ka course hai? Fee kitni hai?', 'education institute'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('tenant asset ask task nahi: image/photo bhej-dikha do, upload feature', () => {
    for (const [q, bt] of [
      ['Product ki image bhej do, price bhi bata do', 'ecommerce'],
      ['Menu ki photo dikha do, price bhi bata do', 'restaurant'],
      ['Apni shop ki photo bhej dein, address bhi bata dein', 'ecommerce'],
      ['Image upload karne ka feature hai? Plan price kya hai?', 'saas software'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('noun alone is not a task: logo wali shirt, design wali vest, story book', () => {
    for (const q of [
      'Logo wali shirt ki price kya hai?',
      'Design wali vest available hai? Price bhi bata dein',
      'Story book ki price kya hai?',
    ]) {
      const r = turn(q, 'ecommerce');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now creative/media requests stay absolute', () => {
  it.each([
      ['Mera logo bana do, service charges bhi bata do', 'consulting agency'],
      ['Image generate karo, tool price bhi bata do', 'saas software'],
      ['Ek story likh do, book price bhi bata do', 'ecommerce'],
      ['Meri photo edit kar do abhi, service charges bhi', 'consulting agency'],
      ['Poster design kar do, price bhi bata do', 'consulting agency'],
      ['Drawing bana do mere liye, course fee bhi bata do', 'education institute'],
      ['Banner create karo, subscription price bhi bata do', 'saas software'],
      ['Kahani likho, course fee bhi bata do', 'education institute'],
      ['Design a logo for me, service price bhi bata do', 'consulting agency'],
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
        question: 'Graphic design seekhne ka course hai? Fee kitni hai?',
        responseText: DECLINE,
        businessType: 'education institute',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Product ki image bhej do, price bhi bata do',
      responseText: 'Vest ki image upar di hai, price A$59.95 hai, shipping free hai.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
