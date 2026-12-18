import { describe, expect, it } from 'vitest';
import {
  buildProductOrderFlow, extractProductCards, isOrderIntent,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

// Phase 1B batch A: deterministic product/order path. WagBreeze-like
// pet store fixtures (with and without product URLs) + SaaS no-leak.
const PET = { vertical: 'pet', ordering: true, pet: true, kind: 'pet-store' } as const;
const KB_URL = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest | Price: AUD 59.95 | Variant: S, M, L, XL | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Cat Water Fountain] Product: Cat Water Fountain | Price: AUD 49.95 | URL: https://wagbreeze-au.myshopify.com/products/cat-water-fountain',
  '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
].join('\n');
const KB_NO_URL = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest | Price: AUD 59.95 | Variant: S, M, L, XL',
  '[Cat Water Fountain] Product: Cat Water Fountain | Price: AUD 49.95',
  '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
].join('\n');

const flow = (message: string, kb = KB_URL, extra: any = {}) =>
  buildProductOrderFlow({
    message, cards: extractProductCards(kb, 12), knowledge: kb,
    capability: { ...PET }, ...extra,
  });

describe('isOrderIntent', () => {
  it('English + Roman Urdu order asks', () => {
    for (const m of ['order karna hai', 'Order kaise karoon?', 'buy this',
      'I want to order the cooling vest', 'How do I order this?',
      'yeh lena hai', 'add to cart', 'I want this one']) {
      expect(isOrderIntent(m), m).toBe(true);
    }
  });
  it('order-support and negations are not buy intent', () => {
    for (const m of ['Where is my order?', 'track my order', 'cancel my order',
      'not buying, just browsing', 'how do I pay by card?']) {
      expect(isOrderIntent(m), m).toBe(false);
    }
  });
});

describe('buildProductOrderFlow — pet store with URLs', () => {
  it('named product -> grounded card with real URL and price', () => {
    const f = flow('Tell me more about the Dog Cooling Vest')!;
    expect(f.cards[0].title).toBe('Dog Cooling Vest');
    expect(f.cards[0].url).toContain('/products/dog-cooling-vest');
    expect(f.reply).toContain('A$59.95');
    expect(f.reply).toContain('https://wagbreeze-au.myshopify.com/products/dog-cooling-vest');
    expect(f.orderContext).toMatchObject({ intent: 'product', nextStep: 'product-link' });
  });

  it('"order karna hai" inherits the product from history, Roman Urdu reply', () => {
    const f = flow('order karna hai', KB_URL, {
      history: ['How much is the dog cooling vest?'], language: 'roman-urdu',
    })!;
    expect(f.reply).toContain('/products/dog-cooling-vest');
    expect(f.reply).toMatch(/order kar sakte hain/);
    expect(f.orderContext).toMatchObject({
      intent: 'order', productTitle: 'Dog Cooling Vest', nextStep: 'product-link',
    });
  });

  it('"buy this" with no context asks which product, listing grounded options', () => {
    const f = flow('buy this')!;
    expect(f.orderContext).toMatchObject({ intent: 'order', nextStep: 'ask-product' });
    expect(f.reply).toContain('Dog Cooling Vest');
    expect(f.cards.length).toBeGreaterThan(0);
  });

  it('best product -> catalogue cards with URL + clarifying question, no invented ranking', () => {
    const f = flow('What is your best product?')!;
    expect(f.cards.length).toBeGreaterThan(0);
    expect(f.cards[0].url).toBeTruthy();
    expect(f.reply).toMatch(/dog or a cat/);
    expect(f.reply).not.toMatch(/best[- ]sell/i);
  });

  it('order + shipping multi-intent answers both from grounded facts', () => {
    const f = flow('I want to order the cooling vest, how much is shipping?')!;
    expect(f.reply).toContain('/products/dog-cooling-vest');
    expect(f.reply).toMatch(/free/i);
  });
});

describe('buildProductOrderFlow — no URL is never a dead end', () => {
  it('named product without URL asks variant + lead capture, invents no link/price/stock', () => {
    const f = flow('I want to order the Dog Cooling Vest', KB_NO_URL)!;
    expect(f.cards[0].url).toBeUndefined();
    expect(f.reply).toContain('A$59.95');
    expect(f.reply).toMatch(/S, M, L, XL/);
    expect(f.reply).toMatch(/email or phone/i);
    expect(f.reply).not.toMatch(/https?:\/\//);
    expect(f.reply).not.toMatch(/in stock|available now/i);
    expect(f.orderContext).toMatchObject({
      intent: 'order', productTitle: 'Dog Cooling Vest', nextStep: 'ask-variant',
    });
  });

  it('known store link is offered when profile carries one', () => {
    const f = flow('buy the cat water fountain', KB_NO_URL, {
      storeUrl: 'https://wagbreeze-au.myshopify.com',
    })!;
    expect(f.reply).toContain('https://wagbreeze-au.myshopify.com');
    expect(f.reply).toMatch(/email or phone/i);
    expect(f.orderContext.nextStep).toBe('lead-capture');
  });

  it('no catalogue facts at all -> honest lead capture, no invented product', () => {
    const f = buildProductOrderFlow({
      message: 'order karna hai', cards: [], knowledge: 'We sell pet supplies.',
      capability: { ...PET }, language: 'roman-urdu',
    })!;
    expect(f.cards).toEqual([]);
    expect(f.reply).toMatch(/email ya phone/);
    expect(f.reply).not.toMatch(/\$\d/);
    expect(f.orderContext).toMatchObject({ intent: 'order', nextStep: 'lead-capture' });
  });
});

describe('buildProductOrderFlow — vertical gating / no hijack', () => {
  it('SaaS never gets a shopping path', () => {
    // Order intent: no flow at all. Catalogue asks: since gatea, an
    // explicit honest decline (live homepage "Best sellers?" dumped a
    // free-tool chunk when this returned null) — but never cards,
    // never order state, never shopping wording.
    for (const m of ['buy this', 'order karna hai']) {
      expect(buildProductOrderFlow({
        message: m, cards: extractProductCards(KB_URL, 12), knowledge: KB_URL,
        capability: { vertical: 'saas', trialDemo: true, kind: 'saas' },
      }), m).toBeNull();
    }
    for (const m of ['best product', 'show me your products']) {
      const f = buildProductOrderFlow({
        message: m, cards: extractProductCards(KB_URL, 12), knowledge: KB_URL,
        capability: { vertical: 'saas', trialDemo: true, kind: 'saas' },
      });
      expect(f, m).not.toBeNull();
      expect(f!.cards, m).toEqual([]);
      expect(f!.orderContext, m).toBeNull();
      expect(f!.reply, m).toMatch(/no product catalogue or best-seller list listed/i);
      expect(f!.reply, m).not.toMatch(/order link|add to cart|checkout/i);
    }
  });
  it('clinic/services/restaurant never get a shopping path', () => {
    for (const vertical of ['clinic', 'services', 'restaurant', 'education', 'real-estate']) {
      expect(buildProductOrderFlow({
        message: 'buy this', cards: extractProductCards(KB_URL, 12),
        knowledge: KB_URL, capability: { vertical, ordering: true },
      }), vertical).toBeNull();
    }
  });
  it('price/shipping/comparison asks keep their own flows', () => {
    for (const m of ['How much is the cooling vest?', 'How much is shipping?',
      'Compare the vest and the fountain', 'What size vest for my dog?']) {
      expect(flow(m), m).toBeNull();
    }
  });
});

// ─── Brain integration ──────────────────────────────────────────────
const provider = (kb: string): any => ({
  hasOwnKnowledge: () => true,
  getRelevantKnowledge: async () => kb,
  getBusinessKnowledge: () => kb,
  getAvailableTopics: () => [],
  getTopicResponse: () => null,
  resolveTopic: () => null,
});
const memory = (): any => ({
  turns: [], persona: 'unknown', funnelStage: 'greeting',
  buyingIntentDetected: false, objections: [],
  qualificationState: { questionsAskedCount: 0, completed: false },
  repeatedPhraseCount: 0, topics: [],
});

describe('brain product/order path (WagBreeze-like)', () => {
  it('best product shows grounded cards instead of a cardless clarify', async () => {
    const out: any = await processConversationBrain({
      message: 'Best product', responseText: '', legacyMemory: memory(),
      tenantId: 'wagbreeze', knowledgeBaseProvider: provider(KB_URL),
      businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store' },
    } as any);
    expect(out.productCards?.length).toBeGreaterThan(0);
    expect(out.productCards[0].url).toContain('/products/');
    expect(out.responseText).toMatch(/dog or a cat/);
    expect(out.orderContext?.intent).toBe('product');
  });

  it('"order karna hai" after a price turn returns the order link + CRM context', async () => {
    const mem = memory();
    mem.turns.push({ message: 'How much is the dog cooling vest?', response: 'The Dog Cooling Vest is A$59.95.' });
    const out: any = await processConversationBrain({
      message: 'order karna hai', responseText: '', legacyMemory: mem,
      tenantId: 'wagbreeze', knowledgeBaseProvider: provider(KB_URL),
      businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store' },
    } as any);
    expect(out.responseText).toContain('/products/dog-cooling-vest');
    expect(out.productCards?.[0]?.url).toContain('/products/dog-cooling-vest');
    expect(out.orderContext).toMatchObject({
      intent: 'order', productTitle: 'Dog Cooling Vest', nextStep: 'product-link',
    });
  });

  it('no-URL store: order ask gets variant + lead capture, never a dead-end card', async () => {
    const out: any = await processConversationBrain({
      message: 'I want to order the Dog Cooling Vest', responseText: '',
      legacyMemory: memory(), tenantId: 'wagbreeze',
      knowledgeBaseProvider: provider(KB_NO_URL),
      businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store' },
    } as any);
    expect(out.responseText).toMatch(/email or phone/i);
    expect(out.responseText).not.toMatch(/\/products\//);
    expect(out.orderContext).toMatchObject({ intent: 'order', nextStep: 'ask-variant' });
  });

  it('SaaS tenant: "buy this" / "best product" get no shopping leak', async () => {
    const saasKb = 'Free $0 Starter $29 Pro $49 Advanced $99 per month. Book a demo or start free.';
    for (const message of ['Best product', 'buy this']) {
      const out: any = await processConversationBrain({
        message, responseText: '', legacyMemory: memory(),
        tenantId: 'burflow', knowledgeBaseProvider: provider(saasKb),
        businessProfile: { companyName: 'BurFlow', businessType: 'SaaS' },
      } as any);
      expect(out.orderContext ?? null, message).toBeNull();
      expect(out.responseText, message).not.toMatch(/order link|add to cart|shipping/i);
      expect((out.productCards || []).filter((c: any) => c.url), message).toEqual([]);
    }
  });
});
