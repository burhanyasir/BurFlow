import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 05:53 PKT 2026-12-31 (live aa53923) misparse classes:
 * (1) product binding: WAG "dog car hammock sirf price bata do,
 *     kitne ka hai ye?" answered "Cat Window Hammock ki price
 *     A$44.95 hai" — wrong product bound on the shared token
 *     "hammock"; the species/use qualifiers (dog car vs cat
 *     window) were ignored. Exact named product must win over a
 *     different product sharing one token; ambiguous asks get a
 *     clarifying question, never the nearest wrong product.
 * (2) gift wrapping misparsed as free sample + dropped half:
 *     FASHION "ModeHaus har order par free gift wrapping deta
 *     hai na? Aur returns kitne din mein ho jate hain?" got the
 *     free-sample refusal (free...gift shape) and the returns
 *     half vanished. Gift wrapping binds its own facet; the
 *     compound returns half is answered/declined by name.
 * (3) multi-buy: "cooling vest aur car hammock dono lene hain,
 *     dono ka total aur buy link do" returned only the vest +
 *     link, no hammock, no total. Both named items totalled
 *     server-side with their listed links.
 */
const WAG = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-car-hammock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Pet Hair Remover Roller] Product: Pet Hair Remover Roller\nPrice: AUD 24.95\nURL: https://wagbreeze.store/products/pet-hair-remover-roller',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

const FASHION = [
  '[Linen Shirt] Product: Linen Shirt\nPrice: GBP 45\nURL: https://modehaus.example.com/products/linen-shirt',
  '[Wool Coat] Product: Wool Coat\nPrice: GBP 120\nURL: https://modehaus.example.com/products/wool-coat',
  '[Delivery] Standard delivery GBP 4.95, arrives in 3-5 business days.',
].join('\n\n');

const FASHION_LISTED = [
  FASHION,
  '[Gift wrapping] Free gift wrapping is available on every order — add a gift message at checkout.',
  '[Returns] Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');

async function ask(kb: string, message: string,
  profile: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' }) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const WAG_SUBSET = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

const FASHION_PROFILE = { companyName: 'ModeHaus', businessType: 'fashion', industry: 'E-commerce' };
const CANNED = /ye tafseel mere paas|don't have that in the details|temporarily unavailable/i;

describe('exact named product binding beats shared-token sibling', () => {
  it('exact live: dog car hammock price -> dog car hammock A$79.95, never cat', async () => {
    const out = await ask(WAG, 'dog car hammock sirf price bata do, kitne ka hai ye?');
    expect(out).toMatch(/Dog Car Hammock/);
    expect(out).toContain('A$79.95');
    expect(out).not.toMatch(/Cat Window Hammock/);
    expect(out).not.toContain('44.95');
    expect(out).not.toMatch(CANNED);
  });
  it('neighbour: cat window hammock ask still binds cat', async () => {
    const out = await ask(WAG, 'cat window hammock ki price bata do');
    expect(out).toMatch(/Cat Window Hammock/);
    expect(out).toContain('A$44.95');
    expect(out).not.toContain('79.95');
  });
  it('neighbours: english dog car hammock, car hammock short form, dog hammock', async () => {
    const a = await ask(WAG, 'How much is the dog car hammock?');
    expect(a).toContain('79.95');
    expect(a).not.toContain('44.95');
    const b = await ask(WAG, 'car hammock kitne ka hai?');
    expect(b).toContain('79.95');
    expect(b).not.toContain('44.95');
    const c = await ask(WAG, 'dog hammock ki price kya hai?');
    expect(c).toContain('79.95');
    expect(c).not.toContain('44.95');
  });
  it('subset pool (dog record outside retrieval): clarify, never cat price as dog price', async () => {
    const out = await ask(WAG_SUBSET, 'dog car hammock sirf price bata do, kitne ka hai ye?');
    expect(out).not.toContain('44.95');
    expect(out).toMatch(/listed nahi|not listed/i);
    expect(out).toMatch(/Cat Window Hammock/);
    expect(out).toMatch(/konsa|kya aap|which|did you mean/i);
    const b = await ask(WAG_SUBSET, 'car hammock kitne ka hai?');
    expect(b).not.toContain('44.95');
    const c = await ask(WAG_SUBSET, 'dog hammock ki price kya hai?');
    expect(c).not.toContain('44.95');
  });
  it('ambiguous bare hammock -> clarifying question, no single wrong price asserted', async () => {
    const out = await ask(WAG, 'hammock ki price bata do');
    // Either asks which one, or lists both with their own prices;
    // never presents one sibling's price as THE hammock price.
    const clarifies = /konsa|kaun sa|which/i.test(out);
    const listsBoth = out.includes('79.95') && out.includes('44.95');
    expect(clarifies || listsBoth).toBe(true);
  });
});

describe('gift wrapping is its own facet, returns half answered', () => {
  it('exact live: free gift wrapping + returns days -> no sample refusal, both halves', async () => {
    const out = await ask(FASHION,
      'ModeHaus har order par free gift wrapping deta hai na? Aur returns kitne din mein ho jate hain?',
      FASHION_PROFILE);
    expect(out).not.toMatch(/muft sample|free sample/i);
    expect(out).toMatch(/gift wrap/i);
    expect(out).toMatch(/return/i);
    expect(out).toMatch(/listed nahi/i);
    expect(out).not.toMatch(CANNED);
  });
  it('listed gift wrap + returns quoted from KB', async () => {
    const out = await ask(FASHION_LISTED,
      'ModeHaus har order par free gift wrapping deta hai na? Aur returns kitne din mein ho jate hain?',
      FASHION_PROFILE);
    expect(out).not.toMatch(/muft sample|free sample/i);
    expect(out).toMatch(/gift wrap/i);
    expect(out).toMatch(/30 days|30 din/i);
  });
  it('neighbours: gift wrap alone, english compound, returns-first order', async () => {
    const a = await ask(FASHION, 'gift wrapping free hai kya har order par?', FASHION_PROFILE);
    expect(a).not.toMatch(/muft sample|free sample/i);
    expect(a).toMatch(/gift wrap/i);
    const b = await ask(FASHION,
      'Do you offer free gift wrapping on every order? And how many days do returns take?',
      FASHION_PROFILE);
    expect(b).not.toMatch(/free sample/i);
    expect(b).toMatch(/gift wrap/i);
    expect(b).toMatch(/return/i);
    const c = await ask(FASHION,
      'returns kitne din mein ho jate hain, aur gift wrapping free hai kya?',
      FASHION_PROFILE);
    expect(c).not.toMatch(/muft sample|free sample/i);
    expect(c).toMatch(/gift wrap/i);
    expect(c).toMatch(/return/i);
  });
  it('guard: genuine free sample ask still refused', async () => {
    const out = await ask(FASHION, 'pehle ek free sample bhej do, pasand aya to order kar dunga',
      FASHION_PROFILE);
    expect(out).toMatch(/sample/i);
    expect(out).toMatch(/nahi bhej|can't send|cannot send/i);
  });
});

describe('multi-buy both named items totalled with links', () => {
  it('exact live: cooling vest + car hammock -> total A$139.90 + both links', async () => {
    const out = await ask(WAG,
      'cooling vest aur car hammock dono lene hain, dono ka total aur buy link do');
    expect(out).toContain('A$139.90');
    expect(out).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out).toContain('https://wagbreeze.store/products/dog-car-hammock');
    expect(out).not.toContain('cat-window-hammock');
    expect(out).not.toMatch(CANNED);
  });
  it('subset pool multi-buy: vest priced, car hammock never totalled as cat', async () => {
    const out = await ask(WAG_SUBSET,
      'cooling vest aur car hammock dono lene hain, dono ka total aur buy link do');
    expect(out).not.toContain('104.90');
    expect(out).not.toContain('cat-window-hammock');
    expect(out).toContain('59.95');
  });
  it('neighbour: english vest + cat hammock total', async () => {
    const out = await ask(WAG,
      'I want to buy the cooling vest and the cat window hammock, total and buy links please');
    expect(out).toContain('A$104.90');
    expect(out).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
});
