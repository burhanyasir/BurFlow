import { describe, it, expect, vi } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import type { ConversationIntelligenceMemory } from '../conversation-intelligence-types';

// ONE BRAIN (Phase 2 batch A): callers that already produced the reply
// deterministically (rapport repair, pipeline enrichment) must not burn
// an LLM generation whose text is discarded.
const legacyMemory: ConversationIntelligenceMemory = {
  turns: [],
  persona: 'unknown',
  funnelStage: 'greeting',
  buyingIntentDetected: false,
  objections: [],
  qualificationState: { questionsAskedCount: 0, completed: false },
  repeatedPhraseCount: 0,
  topics: [],
};

describe('scoringOnly brain mode', () => {
  it('returns caller reply verbatim, no retrieval, store starters for a store profile', async () => {
    const getRelevantKnowledge = vi.fn(async () => { throw new Error('retrieval must not run'); });
    const getBusinessKnowledge = vi.fn(() => { throw new Error('retrieval must not run'); });
    const out = await processConversationBrain({
      message: 'This is ridiculous, nobody is helping me',
      responseText: 'I understand your frustration. Let me try a different approach.',
      legacyMemory,
      tenantId: 'wagbreeze-like',
      scoringOnly: true,
      businessProfile: {
        companyName: 'WagBreeze',
        domain: 'wagbreeze-au.myshopify.com',
      } as any,
      knowledgeBaseProvider: { getRelevantKnowledge, getBusinessKnowledge } as any,
    });
    expect(out.responseText).toBe('I understand your frustration. Let me try a different approach.');
    expect(getRelevantKnowledge).not.toHaveBeenCalled();
    expect(getBusinessKnowledge).not.toHaveBeenCalled();
    expect(out.ciResult).toBeDefined();
    expect(out.plan).toBeDefined();
    // Store tenant: no SaaS funnel chips.
    const labels = [...out.suggestedOptions, ...out.quickReplies.map((q: any) => q.label)].join(' ');
    expect(labels).not.toMatch(/start free|book a demo|pricing plan/i);
    expect(out.suggestedOptions.length).toBeGreaterThan(0);
    expect(out.legacyMemory.turns[out.legacyMemory.turns.length - 1].response)
      .toBe('I understand your frustration. Let me try a different approach.');
  });

  it('homepage SaaS profile keeps SaaS starters', async () => {
    const out = await processConversationBrain({
      message: 'can you explain that again',
      responseText: 'Let me try to clarify.',
      legacyMemory,
      tenantId: 'homepage',
      scoringOnly: true,
      businessProfile: { companyName: 'BurFlow' } as any,
    });
    expect(out.responseText).toBe('Let me try to clarify.');
    expect(out.suggestedOptions.length).toBeGreaterThan(0);
  });
});
