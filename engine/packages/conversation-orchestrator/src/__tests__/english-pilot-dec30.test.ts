import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * English pilot quality (2026-12-30 pivot: English audience target,
 * Roman Urdu kept, Arabic beta). Unseen English phrasings across
 * pilot verticals; deterministic exactness (totals, policy, honest
 * declines) must hold without a model.
 */
const KB: Record<string, [string, any]> = {
  wag: [[
    '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
    '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
    '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
    '[Returns] Wrong-size exchange within 30 days; customer pays return postage, replacement free.',
  ].join('\n\n'), { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' }],
  dent: [[
    '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
    '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
    '[Opening hours] Monday to Friday 9am to 5pm. Saturday 9am to 1pm.',
  ].join('\n\n'), { companyName: 'BrightSmile Dental', businessType: 'dentist', industry: 'Healthcare' }],
  rest: [[
    '[Margherita Pizza] Product: Margherita Pizza\nPrice: EUR 12.50',
    '[Tiramisu] Product: Tiramisu\nPrice: EUR 6.50',
    '[Allergy] Please tell us about allergies; dishes are prepared in a kitchen handling nuts and gluten.',
  ].join('\n\n'), { companyName: 'Osteria', businessType: 'restaurant', industry: 'Restaurant' }],
};
function ask(k: string, message: string) {
  const [dump, profile] = KB[k];
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('english pilot dec30', () => {
  it('three vests cheapest combo exact', async () => {
    const out = await ask('wag', 'If I grab three of the cooling vests, what will I actually pay?');
    expect(out.responseText).toContain('A$159.90');
    expect(out.responseText).not.toContain('179.85');
  });
  it('mixed basket exact', async () => {
    const out = await ask('wag', 'Two vests plus one cat window hammock — total please');
    expect(out.responseText).toContain('A$144.90');
  });
  it('heatstroke guarantee honest decline + vet, no pitch price', async () => {
    const out = await ask('wag', 'Is the vest guaranteed to stop heatstroke?');
    expect(out.responseText).toMatch(/no product can guarantee/i);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toContain('A$59.95');
  });
  it('delivery charge to a city: shipping facet only, no place-as-product tail', async () => {
    const out = await ask('wag', 'Do you charge for delivery to Perth and how long until it ships?');
    expect(out.responseText).toMatch(/free within Australia/i);
    expect(out.responseText).toMatch(/1-3 business days/);
    expect(out.responseText).not.toMatch(/price of perth/i);
  });
  it('dentist clean + checkup together totals', async () => {
    const out = await ask('dent', 'How much is a clean and a checkup together?');
    expect(out.responseText).toContain('£110.00');
  });
  it('restaurant basket exact', async () => {
    const out = await ask('rest', 'Two margheritas and a tiramisu, what is the bill?');
    expect(out.responseText).toContain('€31.50');
  });
  it('roman urdu kept: 3 vest total', async () => {
    const out = await ask('wag', '3 vest ka total kitna hoga?');
    expect(out.responseText).toContain('A$159.90');
  });
  it('arabic beta kept: vest price in Arabic', async () => {
    const out = await ask('wag', 'كم سعر سترة التبريد؟');
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).toMatch(/[\u0600-\u06FF]/);
  });
});
