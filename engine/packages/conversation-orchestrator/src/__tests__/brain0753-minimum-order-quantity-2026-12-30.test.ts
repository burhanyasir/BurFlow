import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0753 (2026-12-30) — a listed minimum order quantity
 * (MOQ) is ignored by the quantity/total binding: beside
 * "Minimum order quantity is 10 units for the Cooling Vest",
 * "Can I order 2 Cooling Vests? How much in total?" answered a
 * plain 2-vest total with no word that 2 is below the listed
 * minimum — the visitor is sold an order the tenant will not
 * accept. Same class on every ordering vertical (wholesale
 * chairs, catering trays): the typed MOQ record must bind to
 * the requested quantity whenever a below-minimum total is
 * quoted. A free-shipping money threshold is not an MOQ, a
 * sibling product's MOQ never leaks onto another product, and
 * an at/above-minimum total stays untouched. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const KB = '[Products] Cooling Vest — A$59.95. Hammock — A$89.95. Minimum order quantity is 10 units for the Cooling Vest.';

describe('brain0753 listed minimum order quantity binds to requested quantity', () => {
  it('below-minimum total names the listed minimum (EN + RU + other vertical)', async () => {
    const en = await ask('Can I order 2 Cooling Vests? How much in total?', KB);
    console.log('moq en =>', en.responseText);
    expect(en.responseText).toMatch(/A\$119\.90/);
    expect(en.responseText).toMatch(/minimum order quantity is 10/i);
    expect(en.responseText).toMatch(/below the (listed )?minimum/i);
    const ru = await ask('2 Cooling Vest ka total kitna hoga?', KB);
    console.log('moq ru =>', ru.responseText);
    expect(ru.responseText).toMatch(/A\$119\.90/);
    expect(ru.responseText).toMatch(/minimum order quantity 10|kam az kam 10/i);
    const wholesale = await ask('How much for 5 Office Chairs in total?',
      '[Products] Office Chair — $120. Wholesale only: minimum order of 50 Office Chairs.',
      { companyName: 'Furniture Co', businessType: 'furniture store' });
    console.log('moq wholesale =>', wholesale.responseText);
    expect(wholesale.responseText).toMatch(/minimum order quantity is 50/i);
    expect(wholesale.responseText).toMatch(/below the (listed )?minimum/i);
  });

  it('guards: at/above minimum, sibling product, free-shipping threshold untouched', async () => {
    const above = await ask('How much for 12 Cooling Vests in total?', KB);
    console.log('moq above =>', above.responseText);
    expect(above.responseText).toMatch(/A\$719\.40/);
    expect(above.responseText).not.toMatch(/below the (listed )?minimum/i);
    const sibling = await ask('How much for 2 Hammocks in total?', KB);
    console.log('moq sibling =>', sibling.responseText);
    expect(sibling.responseText).toMatch(/A\$179\.90/);
    expect(sibling.responseText).not.toMatch(/minimum order quantity is 10/i);
    const ship = await ask('How much for 2 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95. Free shipping on orders over A$100. Minimum order for free shipping is A$100.');
    console.log('moq ship-threshold =>', ship.responseText);
    expect(ship.responseText).toMatch(/A\$119\.90/);
    expect(ship.responseText).not.toMatch(/below the (listed )?minimum/i);
    const plain = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95. Hammock — A$89.95.');
    expect(plain.responseText).toMatch(/A\$179\.85/);
    expect(plain.responseText).not.toMatch(/minimum/i);
  });
});
