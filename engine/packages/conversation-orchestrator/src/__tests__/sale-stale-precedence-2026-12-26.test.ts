import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Live PR232 2026-12-26: rescan 20 updated, KB holds BOTH stale
// "ends 22 December" copy and new banner Sale policy record
// "ends 31 Dec". Widget quoted stale 22 Dec; compound price+sale
// bound 2-pack + toy = A$139.90; 3 vests declined instead of
// pack+single A$159.90.
const KB = [
  '[Old page] Christmas Sale ends 22 December — prices go back up after 11:59pm AEDT.',
  '[Home] Sale policy: Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest (2-Pack)\nPrice: AUD 99.95\nVariant: S / 2-Pack | Price: AUD 99.95',
  '[Christmas Plush Toy 3-Pack] Product: Christmas Plush Squeaky Toy 3-Pack\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95',
  '[Shipping] Shipping is free Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
].join('\n\n');
// Stale AFTER new (retrieval order must not matter)
const KB_REVERSED = KB.split('\n\n').reverse().join('\n\n');
// Generic tenant, extended sale, no Sale policy label
const GENERIC = [
  '[Home] Summer Sale ends 10 January.',
  '[Home] Summer Sale ends 20 Jan — prices go back up after 11:59pm AEST.',
  '[Trail Jacket] Product: Trail Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00',
].join('\n\n');

async function ask(message: string, dump = KB) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const r: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'Shop', businessType: 'ecommerce', industry: 'E-commerce' } } as any);
  return String(r?.response ?? r?.message ?? r?.responseText ?? r ?? '');
}

describe('stale sale precedence', () => {
  it('newest sale end wins over stale 22 Dec', async () => {
    const a = await ask('When does Christmas Sale end and vest price?');
    expect(a).toMatch(/31 Dec/);
    expect(a).not.toMatch(/22 Dec/);
    expect(a).toMatch(/59\.95/);
    expect(a).not.toMatch(/139\.90|99\.95|39\.95/);
  });
  it('order-independent: stale last still loses', async () => {
    const a = await ask('sale kab khatam hogi?', KB_REVERSED);
    expect(a).toMatch(/31 Dec/);
    expect(a).not.toMatch(/22 Dec/);
  });
  it('generic extended sale: latest date wins', async () => {
    const a = await ask('When does the sale end?', GENERIC);
    expect(a).toMatch(/20 Jan/);
    expect(a).not.toMatch(/10 Jan/);
  });
  it('compound price+sale binds single vest, no toy total', async () => {
    const a = await ask('vest price kya hai aur sale kab khatam hogi?');
    expect(a).toMatch(/59\.95/);
    expect(a).toMatch(/31 Dec/);
    expect(a).not.toMatch(/139\.90/);
  });
  it('3 vests = 2-pack + single 159.90, not declined', async () => {
    const a = await ask('How much for 3 vests?');
    expect(a).toMatch(/159\.90/);
    expect(a.toLowerCase()).not.toMatch(/not listed|temporarily unavailable/);
  });
});
