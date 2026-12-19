import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import type { ConversationIntelligenceMemory } from '../conversation-intelligence-types';

// Tenant with its own indexed knowledge, LLM unavailable in test env:
// answers must come from chunks, never generic B2B sales templates.
const KNOWLEDGE = [
  '[Dog Cooling Vest] The Dog Cooling Vest is A$59.95. The 2-pack is A$99.95.',
  '[Shipping] We offer free shipping Australia-wide on all orders. Orders are usually dispatched within 1-3 business days.',
  '[Returns] Wrong-size exchange is available within 30 days of delivery.',
].join('\n');

const provider: any = {
  hasOwnKnowledge: () => true,
  getRelevantKnowledge: async () => KNOWLEDGE,
  getBusinessKnowledge: () => KNOWLEDGE,
  getAvailableTopics: () => [],
  getTopicResponse: () => null,
  resolveTopic: () => null,
};

function legacy(): ConversationIntelligenceMemory {
  return {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  } as ConversationIntelligenceMemory;
}

async function ask(message: string): Promise<string> {
  const out = await processConversationBrain({
    message, responseText: '', legacyMemory: legacy(),
    tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'WagBreeze' },
  } as any);
  return out.responseText;
}

describe('grounded fallback — tenant with knowledge, no LLM', () => {
  it('vest price answered from chunks', async () => {
    const reply = await ask('What is the price of the dog cooling vest?');
    expect(reply).toContain('A$59.95');
    expect(reply).not.toMatch(/team size|professional plan|specific needs/i);
  });

  it('shipping answered from chunks', async () => {
    const reply = await ask('Do you offer shipping to Australia?');
    expect(reply).toMatch(/free shipping Australia-wide/i);
  });

  it('exchange answered from chunks', async () => {
    const reply = await ask('Can I exchange the vest if the size is wrong?');
    expect(reply).toMatch(/exchange/i);
    expect(reply).toContain('30 days');
  });

  it('laptops declined specifically, no plan recommendation', async () => {
    // Absent-offering existence class (2026-12-19): specific honest
    // not-in-catalogue decline replaces the generic canned decline.
    const reply = await ask('Do you sell laptops?');
    expect(reply).toMatch(/laptops/i);
    expect(reply).toMatch(/not in our catalogue|don't have/i);
    expect(reply).not.toMatch(/plan/i);
  });
});
