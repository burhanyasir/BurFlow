import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 06:53 PKT 2026-12-31 (live aa53923) HOME languages-count:
 * "BurFlow kitni languages support karta hai, Urdu aur Arabic
 * bhi hai kya?" -> spurious compatibility decline + plans dump
 * prefixed the correct 26-languages answer. Three facet
 * triggers misread the language ask: compat "support karta"
 * branch, included-vs-extra "does it include" shape, and the
 * kitni-price clause binder. Language support is its own
 * facet; platform compatibility / included-charge / named
 * price asks keep their shapes (guards below).
 */
const HOME_KB = [
  'BurFlow is an autonomous AI sales agent for websites.',
  'Features: visitor behaviour tracking, lead capture, booking, order help, dashboard analytics.',
  'Widget supports 26 languages including English, German, French, Spanish, Italian, Dutch, Arabic and Urdu, and the agent replies in the customer language; Roman Urdu and Hindi are understood too.',
  'Plans: Free $0, Starter $29, Pro $49, Advanced $99 per month.',
  'For full AI-powered generation at scale, BurFlow plans start at $0.',
  'Embed variants are provided for HTML, React, WordPress, Shopify and Webflow.',
].join('\n');

async function ask(message: string) {
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => HOME_KB, getBusinessKnowledge: () => HOME_KB,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'BurFlow', businessType: 'saas' } } as any);
  return out.responseText as string;
}

const SPURIOUS = /compatibility|kis ke saath chalega|included in the price|extra charge|ki price yahan listed nahi|plans start at/i;

describe('0653 HOME languages-count: clean 26 + Urdu/Arabic', () => {
  it('exact live Q', async () => {
    const out = await ask('BurFlow kitni languages support karta hai, Urdu aur Arabic bhi hai kya?');
    expect(out).toMatch(/26 languages/);
    expect(out).toMatch(/Urdu/);
    expect(out).toMatch(/Arabic/);
    expect(out).not.toMatch(SPURIOUS);
  });

  it('EN neighbour', async () => {
    const out = await ask('How many languages does BurFlow support, and does it include Urdu and Arabic?');
    expect(out).toMatch(/26 languages/);
    expect(out).toMatch(/Urdu/);
    expect(out).toMatch(/Arabic/);
    expect(out).not.toMatch(SPURIOUS);
  });

  it('guard: platform compatibility ask still answered as compatibility', async () => {
    const out = await ask('BurFlow Shopify ke saath compatible hai kya?');
    expect(out).toMatch(/Shopify/);
    expect(out).not.toMatch(/26 languages/);
  });

  it('guard: support-platform ask still binds, no languages dump', async () => {
    const out = await ask('Kya BurFlow WordPress support karta hai?');
    expect(out).toMatch(/WordPress/);
    expect(out).not.toMatch(/26 languages/);
  });

  it('guard: languages + plan price compound keeps price half', async () => {
    const out = await ask('Kitni languages support karta hai, aur Pro plan ki price kya hai?');
    expect(out).toMatch(/26 languages/);
    expect(out).toMatch(/\$49/);
    expect(out).not.toMatch(/compatibility|kis ke saath chalega/i);
  });
});
