import { describe, expect, it } from 'vitest';
import { resolveFollowUpQuery } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

/**
 * Session/memory hunt 2026-12-19 P1-2 + P1-3: pronoun/bare price
 * follow-ups ("uska price?", "its price?", "yeh kitne ka hai?",
 * bare "price?") never borrowed the product anchor, and a product
 * the BOT introduced was invisible to deterministic memory (history
 * was visitor messages only). Typed free text, generic core: the
 * anchor comes from the conversation, prices only from tenant KB.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS / 2-Pack\nPrice: AUD 99.95',
  'Product: Cat Water Fountain\nPrice: AUD 49.95',
  'Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n');
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const CANNED = /don't have that in the details|temporarily unavailable|which product/i;

function askBrain(message: string, turns: Array<{ message: string; response: string }>) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => STORE_KB,
    getBusinessKnowledge: () => STORE_KB,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: turns.map((t) => ({ ...t, polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() })),
    persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: STORE,
  } as any) as Promise<any>;
}

describe('resolveFollowUpQuery price/pronoun triggers (P1-2 unit)', () => {
  const hist = ['How much is the dog cooling vest?'];
  it.each(['uska price?', 'its price?', 'yeh kitne ka hai?', 'price?', 'how much?', 'iski qeemat?'])(
    '"%s" borrows the named product', (q) => {
      const out = resolveFollowUpQuery(q, hist);
      expect(out.toLowerCase()).toContain('cooling vest');
    });
  it('a follow-up naming its own product does not borrow the old one', () => {
    const out = resolveFollowUpQuery('bandana price?', hist);
    expect(out.toLowerCase()).not.toContain('cooling vest');
  });
  it('no history: unchanged (generic branch asks which product)', () => {
    expect(resolveFollowUpQuery('price?', [])).toBe('price?');
  });
});

describe('typed pronoun price follow-ups in the brain (P1-2)', () => {
  const vestTurn = [{ message: 'dog cooling vest hai?', response: 'Ji, Dog Cooling Vest available hai.' }];
  it.each(['uska price?', 'its price?', 'yeh kitne ka hai?', 'price?'])(
    '"%s" after vest mention answers the vest price', async (q) => {
      const out = await askBrain(q, vestTurn);
      expect(out.responseText).toContain('59.95');
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('bare "price?" with no context lists only KB prices and asks which one, invents nothing', async () => {
    // Main's bare-price list (PR #169/#170/#172/#174): grounded catalogue
    // prices + "which one", never a canned decline or an invented price.
    const out = await askBrain('price?', []);
    expect(out.responseText).toMatch(/which one/i);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toContain('49.95');
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).not.toMatch(/temporarily unavailable|don't have that in the details/i);
  });
  it('topic switch: bandana ask after vest history quotes bandana, not vest', async () => {
    const out = await askBrain('bandana price?', vestTurn);
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).not.toContain('59.95');
  });
});

describe('bot-introduced product anchor (P1-3)', () => {
  // Visitor never named the vest; the bot introduced it.
  const botTurn = [{
    message: 'garmi ke liye kuch hai dog ke liye?',
    response: 'Ji, Dog Cooling Vest — Wet, Wring & Wear garmi mein dog ko thanda rakhta hai. Price AUD 59.95 hai.',
  }];
  it('"uska price?" resolves to the bot-introduced vest', async () => {
    const out = await askBrain('uska price?', botTurn);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('"aur 3 ka?" totals the bot-introduced vest (2-pack + single)', async () => {
    const out = await askBrain('aur 3 ka?', botTurn);
    expect(out.responseText).toContain('159.90');
    expect(out.responseText).not.toMatch(CANNED);
  });
});
