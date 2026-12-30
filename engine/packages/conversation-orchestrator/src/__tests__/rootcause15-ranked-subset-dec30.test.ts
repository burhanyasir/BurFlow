import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Live PR #255 shape: ranked retrieval returns a subset
 * (bundle + hammock records), dump cache cold/empty
 * (async warm timed out on cold instance), vest single
 * record exists in tenant KB but not in this turn's pool.
 * Exact turns must not bind the bundle for "buy cooling
 * vest" nor declare the vest "not listed" in a basket.
 * Targeted retrieval by named product/segment is the
 * rescue (same pattern as pack retrieval).
 */
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle\nVariant: Default | Price: AUD 74.90';
const HAMMOCK = '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95';
const VEST = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95';
const DOG_HAMMOCK = '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95';
const SHIPPING = '[Shipping] Free shipping Australia-wide.';

function ask(message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    // Ranked subset: bundle/hammock only for the raw ask;
    // a targeted product query finds the vest record.
    getRelevantKnowledge: async (q: string) => {
      const s = String(q).toLowerCase();
      if (/vest/.test(s) && /price|single|product/.test(s)) return `${VEST}\n\n${SHIPPING}`;
      if (/hammock/.test(s) && /price|product/.test(s)) return `${HAMMOCK}\n\n${DOG_HAMMOCK}\n\n${SHIPPING}`;
      return `${BUNDLE}\n\n${HAMMOCK}\n\n${SHIPPING}`;
    },
    getBusinessKnowledge: () => '',
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 'wagbreeze',
    knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store' },
  } as any) as Promise<any>;
}

describe('rootcause15 ranked subset, dump cold', () => {
  it('buy cooling vest never binds bundle', async () => {
    const out = await ask('buy cooling vest');
    console.log('BUY', out.responseText);
    expect(out.responseText).not.toContain('74.90');
    expect(out.responseText).toContain('59.95');
  }, 30000);
  it('mixed basket never declares vest not listed', async () => {
    const out = await ask('2 vest aur 1 hammock ka total kitna hoga?');
    console.log('MIXED', out.responseText);
    expect(out.responseText).not.toMatch(/vest yahan listed nahi/i);
    expect(out.responseText).toMatch(/144\.90/);
  }, 30000);
});
