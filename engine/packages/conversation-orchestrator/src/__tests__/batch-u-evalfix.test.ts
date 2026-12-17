import { describe, it, expect } from 'vitest';
import {
  buildQuantityAnswer, extractProductCards, dynamicChips, ProductCard,
} from '../advanced-sales';
import {
  resolveCapabilityProfile, canonicalBusinessType,
  fallbackSuggestedOptions, deterministicDecline, OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

// Batch U: live eval failures 2026-12-17 — named 2-pack bound to the
// previous turn's product, start-free invented a no-signup process,
// conflicting business-type aliases leaked salon chips, and weak
// lead-capture declines for guarantee/competitor asks.

const POOL_NO_VEST: ProductCard[] = [
  { title: 'Cooling Vest + Cooling Bandana Bundle', price: 'A$74.90' },
  { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', compareAtPrice: 'A$39.95' },
];
const FULL_POOL: ProductCard[] = [
  ...POOL_NO_VEST,
  { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95' },
  { title: 'Dog Cooling Vest 2-Pack', price: 'A$99.95' },
];

describe('named 2-pack binds to the named product, never history', () => {
  it('vest 2-pack with no vest card in pool declines instead of quoting bandana', () => {
    expect(buildQuantityAnswer(
      'How much is the vest 2-pack?', POOL_NO_VEST, 'en',
      ['How much is the cooling bandana?'], { requirePack: true })).toBeNull();
  });
  it('bare 2-pack follow-up still borrows the previous product', () => {
    const a = buildQuantityAnswer(
      'How much is the 2-pack?', POOL_NO_VEST, 'en',
      ['How much is the cooling bandana?'], { requirePack: true })!;
    expect(a).toContain('Cooling Bandana 2-Pack');
    expect(a).toContain('A$24.95');
  });
  it('vest 2-pack with the vest pack in pool quotes A$99.95', () => {
    const a = buildQuantityAnswer(
      'How much is the vest 2-pack?', FULL_POOL, 'en',
      ['How much is the cooling bandana?'], { requirePack: true })!;
    expect(a).toContain('Dog Cooling Vest 2-Pack');
    expect(a).toContain('A$99.95');
    expect(a).not.toContain('24.95');
  });
  it('bare Price line takes the catalogue dominant currency (A$, not $)', () => {
    const kb = [
      'Product: Dog Cooling Vest',
      'Price: 59.95',
      'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
      'Vest A$59.95, 2-pack A$99.95, bandana A$24.95. US$10 gift card.',
    ].join('\n');
    expect(extractProductCards(kb, 4)[0].price).toBe('A$59.95');
  });
});

const WAG_PROFILE = {
  companyName: 'WagBreeze', business_type: 'ecommerce',
  businessType: 'salon', domain: 'wagbreeze-au.myshopify.com',
};
const WAG_KB = 'Dog cooling vest A$59.95. Cat water fountain A$49.95. '
  + 'Add to cart. Free shipping Australia-wide. Returns within 30 days. Size chart.';
const HOME_PROFILE = {
  companyName: 'BurFlow', business_type: 'ecommerce',
  industry: 'SaaS', domain: 'bur-flow.vercel.app',
};
const HOME_KB = 'Pricing plans: Free $0/month, Starter $29/month, Pro $49/month, '
  + 'Advanced $99/month. Dashboard, integrations and api. Book a demo.';

describe('conflicting business-type fields resolve once, everywhere', () => {
  it('WagBreeze ecommerce+salon is the pet store, never salon services', () => {
    const cap = resolveCapabilityProfile(WAG_PROFILE, WAG_KB);
    expect(cap.vertical).toBe('pet');
    expect(cap.booking).toBe(false);
    expect(canonicalBusinessType(WAG_PROFILE, WAG_KB)).toBe('pet');
    const starters = fallbackSuggestedOptions(WAG_PROFILE, WAG_KB).join(' ');
    expect(starters).not.toMatch(/appointment|view services|get a quote/i);
    const chips = dynamicChips({
      message: 'How much is the vest?', history: [], language: 'en', capability: cap,
    }).map((c) => `${c.label} ${c.payload}`).join(' ');
    expect(chips).not.toMatch(/appointment|view services|get a quote/i);
  });
  it('WagBreeze without knowledge still cannot flip to salon', () => {
    const cap = resolveCapabilityProfile(WAG_PROFILE);
    expect(cap.vertical).toBe('ecommerce');
    expect(cap.starters.join(' ')).not.toMatch(/appointment|quote/i);
  });
  it('homepage ecommerce+SaaS industry is SaaS on every surface', () => {
    const cap = resolveCapabilityProfile(HOME_PROFILE, HOME_KB);
    expect(cap.vertical).toBe('saas');
    expect(cap.trialDemo).toBe(true);
    expect(canonicalBusinessType(HOME_PROFILE, HOME_KB)).toBe('saas');
    expect(fallbackSuggestedOptions(HOME_PROFILE, HOME_KB).join(' '))
      .not.toMatch(/shipping|returns/i);
  });
  it('conflicting specifics resolve by knowledge, else field order', () => {
    expect(resolveCapabilityProfile(
      { business_type: 'clinic', businessType: 'restaurant' },
      'Our menu and chef specials. Make a reservation. Dining room open.',
    ).vertical).toBe('restaurant');
    expect(resolveCapabilityProfile(
      { business_type: 'clinic', businessType: 'restaurant' },
    ).vertical).toBe('clinic');
  });
});

function brainAsk(profile: any, kb: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile,
  } as any);
}

describe('start-free intent gives the honest sign-up path', () => {
  it.each(['start free / sign up', 'How do I start free?', 'I want to sign up', 'Can I start free?'])(
    '%s', async (q) => {
      const out: any = await brainAsk(HOME_PROFILE, HOME_KB, q);
      expect(out.responseText).toMatch(/free plan \(\$0\)/i);
      expect(out.responseText).toMatch(/account is required/i);
      expect(out.responseText).toContain('/signup');
      expect(out.responseText).not.toMatch(/without any sign-?up|no sign-?up required|just visit/i);
      expect(out.cta.label).toMatch(/start free/i);
      expect(out.cta.link).toBe('/signup');
      expect(`${out.cta.label} ${out.cta.link}`).not.toMatch(/demo/i);
    });
});

describe('guarantee/competitor/off-topic declines are specific, not lead capture', () => {
  it('competitor ask declines without inventing superiority', () => {
    const reply = deterministicDecline('Why choose you over competitors?', WAG_KB, 'en')!;
    expect(reply).toMatch(/can't speak for other businesses/i);
    expect(reply).not.toMatch(/email or phone/i);
  });
  it('money-back guarantee not listed declines specifically', () => {
    const reply = deterministicDecline('Do you offer a money-back guarantee?', WAG_KB, 'en')!;
    expect(reply).toMatch(/don't have a guarantee like that listed/i);
    expect(reply).not.toMatch(/email or phone/i);
  });
  it('listed guarantee answers grounded instead of declining', () => {
    expect(deterministicDecline('Do you offer a money-back guarantee?',
      `${WAG_KB} 30-day money-back guarantee on every order.`, 'en')).toBeNull();
  });
  it('comparing own products is not a competitor decline', () => {
    expect(deterministicDecline('Vest vs bandana — which is better?', WAG_KB, 'en')).toBeNull();
  });
  it('out-of-knowledge reply keeps the handoff offer, asks no email/phone first', () => {
    expect(OUT_OF_KNOWLEDGE_REPLY).toMatch(/connect you with the team/i);
    expect(OUT_OF_KNOWLEDGE_REPLY).not.toMatch(/email or phone/i);
  });
});
