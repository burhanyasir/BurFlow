import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain1053 (2026-12-30) — a listed spend-threshold free
 * gift ("Free gift on orders over A$150") never binds to the
 * quoted basket total: "3 Cooling Vests total, and do I get
 * the free gift?" answered only "A$179.85 in total", the gift
 * half silently dropped (EN + RU, named gift too). Same class
 * on every tenant listing a threshold gift. The typed
 * threshold record must conclude from the quoted total:
 * above the threshold the gift is confirmed, below it the
 * shortfall is named honestly, "over" stays strict while
 * "or more" includes the threshold itself. A free-shipping
 * threshold is not a gift, and a plain total ask with no gift
 * question stays untouched. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const GIFT_KB = '[Products] Cooling Vest — A$59.95. Hammock — A$89.95. Free gift on orders over A$150.';

describe('brain1053 spend-threshold free gift binds to quoted total', () => {
  it('concludes the gift above the threshold (EN + RU + named gift + or-more)', async () => {
    const en = await ask('How much for 3 Cooling Vests in total, and do I get the free gift?', GIFT_KB);
    console.log('gift en =>', en.responseText);
    expect(en.responseText).toMatch(/A\$179\.85/);
    expect(en.responseText).toMatch(/free gift/i);
    expect(en.responseText).toMatch(/qualif|you (?:get|receive)|included/i);

    const ru = await ask('3 Cooling Vests ka total kitna hoga, aur free gift milega?', GIFT_KB);
    console.log('gift ru =>', ru.responseText);
    expect(ru.responseText).toMatch(/A\$179\.85/);
    expect(ru.responseText).toMatch(/free gift milega/i);

    const named = await ask('How much for 3 Cooling Vests in total, and do I get the free Bandana?',
      '[Products] Cooling Vest — A$59.95. Free Bandana on orders over A$150.');
    console.log('gift named =>', named.responseText);
    expect(named.responseText).toMatch(/free Bandana/i);
    expect(named.responseText).toMatch(/qualif|you (?:get|receive)|included/i);

    const furniture = await ask('How much for 2 Office Chairs in total, and do I get the free gift?',
      '[Products] Office Chair — $100. Spend $200 or more and receive a free gift.',
      { companyName: 'Furniture Co', businessType: 'furniture store' });
    console.log('gift or-more at threshold =>', furniture.responseText);
    expect(furniture.responseText).toMatch(/\$200\.00/);
    expect(furniture.responseText).toMatch(/free gift/i);
    expect(furniture.responseText).toMatch(/qualif|you (?:get|receive)|included/i);
  });

  it('below the threshold (and exactly at a strict "over") names the shortfall honestly', async () => {
    const below = await ask('How much for 2 Cooling Vests in total, and do I get the free gift?', GIFT_KB);
    console.log('gift below =>', below.responseText);
    expect(below.responseText).toMatch(/A\$119\.90/);
    expect(below.responseText).toMatch(/free gift/i);
    expect(below.responseText).toMatch(/not yet|does not (?:reach|qualify)|below/i);
    expect(below.responseText).toMatch(/A\$150/);

    const exact = await ask('How much for 2 Office Chairs in total, and do I get the free gift?',
      '[Products] Office Chair — $100. Free gift on orders over $200.',
      { companyName: 'Furniture Co', businessType: 'furniture store' });
    console.log('gift exact-over =>', exact.responseText);
    expect(exact.responseText).toMatch(/not yet|does not (?:reach|qualify)|below|over \$200/i);
    expect(exact.responseText).not.toMatch(/you (?:get|receive) the free gift/i);
  });

  it('guards: plain total, free-shipping threshold and no-gift KB untouched', async () => {
    const plain = await ask('How much for 3 Cooling Vests in total?', GIFT_KB);
    console.log('gift plain =>', plain.responseText);
    expect(plain.responseText).toMatch(/A\$179\.85/);
    expect(plain.responseText).not.toMatch(/free gift/i);

    const shipping = await ask('How much for 3 Cooling Vests in total, and do I get free shipping?',
      '[Products] Cooling Vest — A$59.95. Free shipping on orders over A$100.');
    console.log('gift shipping =>', shipping.responseText);
    expect(shipping.responseText).not.toMatch(/free gift/i);

    const noGift = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95. Hammock — A$89.95.');
    expect(noGift.responseText).toMatch(/A\$179\.85/);
    expect(noGift.responseText).not.toMatch(/gift/i);
  });
});
