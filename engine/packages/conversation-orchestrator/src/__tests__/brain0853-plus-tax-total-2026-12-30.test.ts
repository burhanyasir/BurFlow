import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0853 (2026-12-30) — a listed tax-exclusive price
 * ("$100 plus GST. GST is 10%.") is totalled tax-excluded and
 * presented as the final total: "2 Office Chairs in total
 * including GST?" answered "$200.00 in total", never the
 * $220.00 the visitor actually pays. Same class on every
 * vertical that lists plus-GST/VAT/tax prices (furniture,
 * consultant, fashion VAT). The typed tax-exclusive record
 * must bind to the quoted total: with a listed rate the
 * tax-inclusive total is derived, without a listed rate the
 * plus-tax note is named and no rate is invented. A sibling
 * product's plus-tax line never leaks, tax-included prices
 * and an explicit ex-tax ask stay untouched. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const FURN = { companyName: 'Furniture Co', businessType: 'furniture store' };
const GST_KB = '[Products] Office Chair — $100 plus GST. GST is 10%. Office Desk — $200.';

describe('brain0853 listed plus-tax price binds to quoted total', () => {
  it('derives the tax-inclusive total from the listed rate (EN + RU + single + store-wide VAT)', async () => {
    const en = await ask('How much for 2 Office Chairs in total including GST?', GST_KB, FURN);
    console.log('gst en =>', en.responseText);
    expect(en.responseText).toMatch(/\$200\.00/);
    expect(en.responseText).toMatch(/\$220\.00/);
    expect(en.responseText).toMatch(/GST/i);

    const ru = await ask('2 Office Chairs ka total GST samait kitna hoga?', GST_KB, FURN);
    console.log('gst ru =>', ru.responseText);
    expect(ru.responseText).toMatch(/\$220\.00/);

    const single = await ask('What is the total for 1 Consultation including tax?',
      '[Services] Consultation — $100 plus GST (10%).',
      { companyName: 'Clinic', businessType: 'consultant' });
    console.log('gst single =>', single.responseText);
    expect(single.responseText).toMatch(/\$110\.00/);

    const vat = await ask('How much for 2 Summer Dresses in total?',
      '[Products] Summer Dress — €50. All prices exclude VAT. VAT is 20%.',
      { companyName: 'Fashion Co', businessType: 'fashion store' });
    console.log('vat store-wide =>', vat.responseText);
    expect(vat.responseText).toMatch(/€120\.00/);
  });

  it('no listed rate: names plus-tax, invents no rate or figure', async () => {
    const noRate = await ask('How much for 2 Office Chairs in total?',
      '[Products] Office Chair — $100 plus GST. Office Desk — $200.', FURN);
    console.log('gst no-rate =>', noRate.responseText);
    expect(noRate.responseText).toMatch(/\$200\.00/);
    expect(noRate.responseText).toMatch(/plus GST|GST[^.]{0,40}(added|on top)/i);
    expect(noRate.responseText).not.toMatch(/\$220/);
    expect(noRate.responseText).not.toMatch(/10\s*%/);
  });

  it('guards: tax-included, sibling product, ex-tax ask, plain total untouched', async () => {
    const included = await ask('How much for 2 Office Chairs in total including GST?',
      '[Products] Office Chair — $100 including GST. GST is 10%.', FURN);
    console.log('gst included =>', included.responseText);
    expect(included.responseText).toMatch(/\$200\.00/);
    expect(included.responseText).not.toMatch(/\$220/);

    const sibling = await ask('How much for 2 Office Desks in total?', GST_KB, FURN);
    console.log('gst sibling =>', sibling.responseText);
    expect(sibling.responseText).toMatch(/\$400\.00/);
    expect(sibling.responseText).not.toMatch(/\$440/);
    expect(sibling.responseText).not.toMatch(/plus GST/i);

    const exTax = await ask('How much for 2 Office Chairs in total excluding GST?', GST_KB, FURN);
    console.log('gst ex-tax ask =>', exTax.responseText);
    expect(exTax.responseText).toMatch(/\$200\.00/);
    expect(exTax.responseText).not.toMatch(/\$220/);

    const plain = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95. Hammock — A$89.95.');
    expect(plain.responseText).toMatch(/A\$179\.85/);
    expect(plain.responseText).not.toMatch(/GST|VAT/i);
  });
});
