/**
 * Team 8 — P0 Phase 1 press-kit/media-kit, style-guide/
 * tone-of-voice aur SOP task forms (2026-12-26 10:32 PKT
 * supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY
 * OFF, dark; no push/PR/deploy/env/login/checkout/Whop/
 * payment).
 *
 * 06:32 future plan ke examples audit kiye: press kit,
 * media kit, style guide, tone of voice aur SOP/standard
 * operating procedure kisi existing class mein nahi thay
 * (turn-signals grep zero), is liye visitor ke apne
 * client/company/shop/team/staff ke liye ye generate
 * karwana decline par owner ki gap list pollute karta tha
 * (charges/price = pricing topic). Training manual pehle
 * se manual noun (0632) mein covered hai — duplicate slice
 * NAHI, sirf regression case rakha. Tenant ki apni
 * offering/asset owner-fixable gap hai: press/media kit
 * design service, tenant ka apna press kit/style guide/
 * SOP (asset), tone-of-voice design service. How-to ask
 * product help hai. Terms/privacy-policy legal-advice
 * policy se adjacent hai aur recipe generation pending
 * decision hai — dono guess NAHI kiye, touch NAHI kiye.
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

describe('owner-fixable press-kit/media-kit/style-guide/SOP offering or tenant asset ask is a gap', () => {
  it('tenant service/offering/asset: press kit, media kit, style guide, tone of voice, SOP', () => {
    for (const [q, bt] of [
      ['Mere liye press kit bana do, design fee kitni hai?', 'consulting agency'],
      ['Press kit design service ke charges kya hain?', 'consulting agency'],
      ['Apna media kit bhej do, price kya hai?', 'saas software'],
      ['Mere liye media kit bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna style guide bhej do, price kya hai?', 'saas software'],
      ['Mere liye style guide bana do, design fee kitni hai?', 'consulting agency'],
      ['Tone of voice design service ki price kya hai?', 'consulting agency'],
      ['Mere liye tone of voice bana do, service fee kitni hai?', 'consulting agency'],
      ['Apna SOP bhej do, price kya hai?', 'saas software'],
      ['Mere liye SOP bana do, service fee kitni hai?', 'consulting agency'],
      ['Standard operating procedure writing service ke charges kya hain?', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a press kit for my company? Tool price kya hai?',
      'Style guide kaise banaoon mere company ke liye, tool price kya hai?',
      'SOP kaise banaoon apni team ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now press-kit/media-kit/style-guide/SOP for visitor own client/company/team stays absolute', () => {
  it.each([
    ['Press kit bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a press kit for my client, price bhi bata do', 'saas software'],
    ['Media kit bana do mere shop ke liye, fee bhi bata do', 'consulting agency'],
    ['Design a media kit for my company, price bhi bata do', 'saas software'],
    ['Style guide bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Create a style guide for my team, price bhi bata do', 'saas software'],
    ['Tone of voice bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Draft a tone of voice guide for my client, fee bhi bata do', 'saas software'],
    ['SOP bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
    ['Write an SOP for my staff, price bhi bata do', 'saas software'],
    ['Standard operating procedures likh do mere company ke liye, charges bhi bata do', 'consulting agency'],
    // Training manual pehle se manual noun (0632) mein covered — regression.
    ['Training manual bana do mere team ke liye, charges bhi bata do', 'consulting agency'],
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
        question: 'Mere liye press kit bana do, design fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye press kit bana do, design fee kitni hai?',
      responseText: 'Press kit design ki fee listed hai, booking par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
