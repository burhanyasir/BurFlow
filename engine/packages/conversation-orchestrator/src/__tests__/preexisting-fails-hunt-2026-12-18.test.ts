import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { deterministicDecline } from '../tenant-grounding';
import { buildComparisonAnswer } from '../advanced-sales';
import { buildCapabilityAnswer } from '../capability-sales';

// 2026-12-18 19:53 diagnosis (15 pre-existing fails) + new-hunt fixes.
const LIVE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95',
  'Product: Cooling Bandana\nPrice: AUD 24.95',
  '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\n1 team member\nStarter $29/month\n5 team members\nPro $49/month\n20 team members\nAdvanced $99/month\n50 team members\n[Features] BurFlow scans your website and learns your offers.';

describe('pet-price decline guard evidence shapes', () => {
  it('AUD next-line record evidences vest price', () => {
    expect(deterministicDecline('How much is the cooling vest?', LIVE_KB)).toBeNull();
  });
  it('bandana price evidenced (was ask-list only)', () => {
    expect(deterministicDecline('How much is the bandana?', LIVE_KB)).toBeNull();
  });
  it('bare Price: number evidences', () => {
    expect(deterministicDecline('cooling vest price?',
      'Product: Dog Cooling Vest\nPrice: 59.95')).toBeNull();
  });
  it('homepage KB with no pet product still declines', () => {
    expect(deterministicDecline('dog cooling vest price?', SAAS_KB))
      .toMatch(/don't have that product/i);
  });
});

function askBrain(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'E-commerce' };

describe('hunt fixes through the brain', () => {
  it('emoji-only is a greeting, not a decline', async () => {
    const out = await askBrain('👋', LIVE_KB, STORE);
    expect(out.responseText).toMatch(/hi|help/i);
    expect(out.responseText).not.toMatch(/don't have/i);
  });
  it('punctuation-only is a greeting prompt', async () => {
    const out = await askBrain('...', LIVE_KB, STORE);
    expect(out.responseText).toMatch(/hi|help|here/i);
    expect(out.responseText).not.toMatch(/don't have/i);
  });
  it('typo price ask answers', async () => {
    const out = await askBrain('prce of vest', LIVE_KB, STORE);
    expect(out.responseText).toContain('59.95');
  });
  it('typo shipping ask answers free shipping', async () => {
    const out = await askBrain('shiping cost?', LIVE_KB, STORE);
    expect(out.responseText).toMatch(/free/i);
  });
});

describe('comparison misfires', () => {
  it('Starter vs Pro compares own plans, no competitor template', () => {
    const kb = '[Pricing] Starter $29/month\n3,000 conversations/mo\n5 team members\n5 knowledge bases\nPro $49/month\n10,000 conversations/mo\n20 team members\n20 knowledge bases\nAdvanced analytics';
    const r = buildCapabilityAnswer('Starter vs Pro difference?', kb)!;
    expect(r).toContain('Starter $29/mo');
    expect(r).toContain('Pro $49/mo');
    expect(r).not.toMatch(/other tools/i);
  });
  it('vest vs bandana compares the two singles, not the bundle', () => {
    const cards: any[] = [
      { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95' },
      { title: 'Cooling Bandana', price: 'A$24.95' },
      { title: 'Cooling Vest + Cooling Bandana Bundle', price: 'A$74.90' },
    ];
    const r = buildComparisonAnswer(cards, 'en', 'vest vs bandana which is better?')!;
    expect(r).toContain('59.95');
    expect(r).toContain('24.95');
    expect(r).not.toContain('74.90');
    expect(r).not.toMatch(/which other product/i);
  });
});
