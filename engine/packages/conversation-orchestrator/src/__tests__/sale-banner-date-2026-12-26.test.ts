import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Live 2026-12-26: Whop/store sale ends 31 Dec 2026 11:59pm AEDT,
// rescan finished, widget said next sale date not listed.
const KB = [
  '[Home] Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT. Pet summer essentials.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95',
  '[Shipping] Shipping is free Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
].join('\n\n');
const GENERIC = [
  '[Home] Summer Sale ends 15 Jan — prices go back up after 11:59pm AEST.',
  '[Trail Jacket] Product: Trail Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00',
].join('\n\n');
const NOSALE = '[Trail Jacket] Product: Trail Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00';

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

describe('sale banner date', () => {
  it('when does sale end + vest price quotes 31 Dec and 59.95', async () => {
    const a = await ask('When does Christmas Sale end and vest price?');
    expect(a).toMatch(/31 Dec/);
    expect(a).toMatch(/59\.95/);
    expect(a).not.toMatch(/next sale date is not listed/i);
  });
  it('sale kab khatam hogi quotes date', async () => {
    const a = await ask('sale kab khatam hogi?');
    expect(a).toMatch(/31 Dec/);
  });
  it('generic tenant summer sale', async () => {
    const a = await ask('When does the sale end?', GENERIC);
    expect(a).toMatch(/15 Jan/);
  });
  it('no sale listed stays honest', async () => {
    const a = await ask('When does the sale end?', NOSALE);
    expect(a).not.toMatch(/31 Dec|15 Jan/);
    expect(a.toLowerCase()).toMatch(/not listed|no sale|nahi/);
  });
  it('next sale still honest (current end known, next unknown)', async () => {
    const a = await ask('When is the next sale after this one?');
    expect(a.toLowerCase()).toMatch(/next sale|agli sale/);
  });
});
