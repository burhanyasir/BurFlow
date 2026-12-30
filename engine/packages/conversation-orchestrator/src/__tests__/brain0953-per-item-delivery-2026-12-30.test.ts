import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0953 (2026-12-30) — a listed per-item delivery charge
 * ("Delivery A$10 per item") is charged once per order in the
 * delivered grand total: 3 Cooling Vests at A$59.95 answered
 * A$179.85 + A$10 = A$189.85, never the A$209.85 the visitor
 * actually pays (residual named in hunt-0853-brain). Same class
 * on every ordering vertical listing per-item/per-unit delivery.
 * The typed per-item delivery record must bind charge x quantity
 * in the grand-total equation; a per-order or flat charge, a
 * single item, and a plain total ask stay untouched. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const VEST_KB = '[Products] Cooling Vest — A$59.95. Hammock — A$89.95. [Shipping] Delivery is A$10 per item.';

describe('brain0953 listed per-item delivery binds charge x quantity', () => {
  it('multiplies the per-item charge by quantity (EN + RU + furniture per-unit)', async () => {
    const en = await ask('How much for 3 Cooling Vests in total including delivery?', VEST_KB);
    console.log('per-item en =>', en.responseText);
    expect(en.responseText).toMatch(/A\$179\.85/);
    expect(en.responseText).toMatch(/A\$209\.85/);
    expect(en.responseText).not.toMatch(/A\$189\.85/);

    const ru = await ask('3 Cooling Vests ka total delivery ke sath kitna hoga?', VEST_KB);
    console.log('per-item ru =>', ru.responseText);
    expect(ru.responseText).toMatch(/A\$209\.85/);
    expect(ru.responseText).not.toMatch(/A\$189\.85/);

    const furn = await ask('How much for 2 Office Chairs in total including delivery?',
      '[Products] Office Chair — $100. Office Desk — $200. [Shipping] Delivery charge is $15 per unit.',
      { companyName: 'Furniture Co', businessType: 'furniture store' });
    console.log('per-unit furniture =>', furn.responseText);
    expect(furn.responseText).toMatch(/\$230\.00/);
    expect(furn.responseText).not.toMatch(/\$215\.00/);

    const basket = await ask('How much for 2 Cooling Vests and 1 Hammock in total including delivery?', VEST_KB);
    console.log('per-item basket =>', basket.responseText);
    expect(basket.responseText).toMatch(/A\$239\.85/);
    expect(basket.responseText).not.toMatch(/A\$219\.85/);
  });

  it('guards: per-order, flat, single item and plain total untouched', async () => {
    const perOrder = await ask('How much for 3 Cooling Vests in total including delivery?',
      '[Products] Cooling Vest — A$59.95. [Shipping] Delivery is A$10 per order.');
    console.log('per-order =>', perOrder.responseText);
    expect(perOrder.responseText).toMatch(/A\$189\.85/);
    expect(perOrder.responseText).not.toMatch(/A\$209\.85/);

    const flat = await ask('How much for 3 Cooling Vests in total including delivery?',
      '[Products] Cooling Vest — A$59.95. [Shipping] Delivery charge is A$10.');
    console.log('flat =>', flat.responseText);
    expect(flat.responseText).toMatch(/A\$189\.85/);
    expect(flat.responseText).not.toMatch(/A\$209\.85/);

    const single = await ask('How much for 1 Cooling Vest in total including delivery?', VEST_KB);
    console.log('single =>', single.responseText);
    expect(single.responseText).toMatch(/A\$69\.95/);

    const sibling = await ask('How much for 2 Office Chairs in total including delivery?',
      '[Products] Office Chair — $100. [Shipping] Delivery charge is $15. Assembly service is $49 per item.',
      { companyName: 'Furniture Co', businessType: 'furniture store' });
    console.log('sibling per-item service =>', sibling.responseText);
    expect(sibling.responseText).toMatch(/\$215\.00/);
    expect(sibling.responseText).not.toMatch(/\$230\.00/);

    const plain = await ask('How much for 3 Cooling Vests in total?', VEST_KB);
    console.log('plain =>', plain.responseText);
    expect(plain.responseText).toMatch(/A\$179\.85/);
    expect(plain.responseText).not.toMatch(/A\$209\.85/);
  });
});
