import { describe, expect, it } from 'vitest';
import { pickCurrentSaleEnd } from '../advanced-sales';

// Burhan order 2026-12-30: sale auto-extends every week. The KB
// anchor stays the first period's end; answer time rolls it.
const ROLLING_KB = [
  '[Home] Sale policy: Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT.',
  'Sale ends at: 2027-01-07T23:59:00+11:00',
  'Sale timezone: Australia/Sydney',
  'Sale auto-extends: weekly',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
].join('\n\n');
const FIXED_KB = [
  '[Home] Sale policy: Christmas Sale ends 31 Dec 2026 — 11:59pm AEDT.',
  'Sale ends at: 2026-12-31T23:59:00+11:00',
  'Sale timezone: Australia/Sydney',
].join('\n\n');

describe('pickCurrentSaleEnd weekly auto-extend', () => {
  it('before the anchor, quotes the anchor period', () => {
    const pick = pickCurrentSaleEnd(ROLLING_KB, new Date('2027-01-03T10:00:00+11:00'));
    expect(pick?.status).toBe('active');
    expect(pick?.date).toMatch(/7 Jan 2027/);
    expect(pick?.autoExtend).toBe('weekly');
  });
  it('past the anchor, rolls to the current period and stays active', () => {
    const pick = pickCurrentSaleEnd(ROLLING_KB, new Date('2027-01-20T10:00:00+11:00'));
    expect(pick?.status).toBe('active');
    expect(pick?.date).toMatch(/21 Jan 2027/);
    expect(pick?.time).toMatch(/11:59pm AEDT/);
    expect(pick?.disclosure).toMatch(/extended week to week/);
    expect(pick?.disclosure).toMatch(/not a final deadline/);
  });
  it('stale 22 Dec copy never beats the rolling typed record', () => {
    const kb = `[Old page] Christmas Sale ends 22 December — 11:59pm AEDT.\n\n${ROLLING_KB}`;
    const pick = pickCurrentSaleEnd(kb, new Date('2027-01-20T10:00:00+11:00'));
    expect(pick?.date).toMatch(/21 Jan 2027/);
    expect(pick?.date).not.toMatch(/22 Dec/);
  });
  it('fixed sale still ends (no opt-in, no roll)', () => {
    const pick = pickCurrentSaleEnd(FIXED_KB, new Date('2027-01-03T10:00:00+11:00'));
    expect(pick?.status).toBe('ended');
    expect(pick?.autoExtend).toBeNull();
    expect(pick?.date).toMatch(/31 Dec/);
  });
  it('human banner phrase alone (pre-structured KB) also rolls', () => {
    const kb = '[Home] Sale policy: Summer Sale ends 7 Jan 2027, extended week to week — 11:59pm AEDT.';
    const pick = pickCurrentSaleEnd(kb, new Date('2027-01-20T10:00:00+11:00'));
    expect(pick?.status).toBe('active');
    expect(pick?.date).toMatch(/21 Jan 2027/);
  });
  it('hard cap ends a rolling sale', () => {
    const kb = `${ROLLING_KB}\nSale auto-extends until: 2027-01-21T23:59:00+11:00`;
    const pick = pickCurrentSaleEnd(kb, new Date('2027-01-25T10:00:00+11:00'));
    expect(pick?.status).toBe('ended');
    expect(pick?.date).toMatch(/21 Jan 2027/);
  });
});

import { processConversationBrain } from '../conversation-brain';

describe('typed sale ask on a rolling sale (chip/typed parity path)', () => {
  async function ask(message: string) {
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => ROLLING_KB,
      getBusinessKnowledge: () => ROLLING_KB,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const r: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'Shop', businessType: 'ecommerce', industry: 'E-commerce' } } as any);
    return String(r?.response ?? r?.message ?? r?.responseText ?? r ?? '');
  }
  it('when does the sale end: current period + weekly disclosure, no countdown', async () => {
    const a = await ask('When does the sale end?');
    expect(a).toMatch(/7 Jan 2027/);
    expect(a).toMatch(/week to week/);
    expect(a).not.toMatch(/hurry|countdown|last chance/i);
  });
  it('sale kab khatam hogi: roman-urdu disclosure', async () => {
    const a = await ask('sale kab khatam hogi?');
    expect(a).toMatch(/7 Jan 2027/);
    expect(a).toMatch(/week to week/);
  });
});
