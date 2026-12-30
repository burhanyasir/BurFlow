import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0453 (2026-12-30) — unit-rate measure conclusions.
 * A listed rate record ("Premium Dog Food — $40 per kg")
 * was totalled as an item count: "2.5 kg" answered
 * "Two × ... $80", "500g" answered "500 × ... $20000",
 * "90 minutes" of a $50/hour service answered $4500.
 * The measure in the ask is the quantity against the
 * typed rate record, converted inside its unit family
 * (g->kg, min->hour, ml->litre); a different product's
 * rate, a pack-count ask, or a bare rate question
 * derives nothing. */
const PET_KB = '[Products] Premium Dog Food — $40 per kg. Cooling Vest — A$59.95.';
const CLEAN_KB = '[Services] Deep Cleaning — $50 per hour. Carpet Cleaning — $5 per square metre.';
const GROC_KB = '[Products] Fresh Milk — $2 per litre. Free-range Eggs — $6 per dozen.';
function ask(message: string, kb = PET_KB, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain0453 unit-rate measure totals derive from the rate record', () => {
  it('mass: fractional kg and gram conversion, EN + Roman Urdu', async () => {
    const a = await ask('How much for 2.5 kg of Premium Dog Food?');
    console.log('2.5kg =>', a.responseText);
    expect(a.responseText).toMatch(/\$100/);
    expect(a.responseText).not.toMatch(/\$80/);
    const b = await ask('How much for 500g of Premium Dog Food?');
    console.log('500g =>', b.responseText);
    expect(b.responseText).toMatch(/\$20\b/);
    expect(b.responseText).not.toMatch(/20000/);
    const c = await ask('2.5 kg Premium Dog Food kitne ka hoga?');
    console.log('2.5kg RU =>', c.responseText);
    expect(c.responseText).toMatch(/\$100/);
  });
  it('time + area: minutes convert to the hourly rate, square metres bind', async () => {
    const prof = { companyName: 'CleanCo', businessType: 'cleaning service' };
    const a = await ask('How much for 90 minutes of Deep Cleaning?', CLEAN_KB, prof);
    console.log('90min =>', a.responseText);
    expect(a.responseText).toMatch(/\$75/);
    expect(a.responseText).not.toMatch(/4500/);
    const b = await ask('How much for 3 hours of Deep Cleaning?', CLEAN_KB, prof);
    console.log('3h =>', b.responseText);
    expect(b.responseText).toMatch(/\$150/);
    const c = await ask('How much for Carpet Cleaning for 20 square metres?', CLEAN_KB, prof);
    console.log('20sqm =>', c.responseText);
    expect(c.responseText).toMatch(/\$100/);
  });
  it('volume + dozen: ml converts to litre rate, dozen count binds', async () => {
    const prof = { companyName: 'Grocer', businessType: 'grocery store' };
    const a = await ask('How much for 500 ml of Fresh Milk?', GROC_KB, prof);
    console.log('500ml =>', a.responseText);
    expect(a.responseText).toMatch(/\$1\b/);
    const b = await ask('How much for 2 dozen Free-range Eggs?', GROC_KB, prof);
    console.log('2dozen =>', b.responseText);
    expect(b.responseText).toMatch(/\$12/);
  });
  it('guards: other product rate, bare rate ask, pack count, compound keeps other half', async () => {
    const other = await ask('How much for 2.5 kg of Cooling Vest?');
    console.log('other =>', other.responseText);
    expect(other.responseText).not.toMatch(/\$100/);
    const bare = await ask('What is the price per kg of Premium Dog Food?');
    console.log('bare =>', bare.responseText);
    expect(bare.responseText).toMatch(/\$40/);
    const pack = await ask('How much for 2 bags of Premium Dog Food?');
    console.log('pack =>', pack.responseText);
    expect(pack.responseText).not.toMatch(/per kg.*\$80|\$80.*per kg/i);
    const compound = await ask('How much for 2.5 kg of Premium Dog Food and do you deliver?', PET_KB + '\n\n[Delivery] We deliver Australia-wide in 3-5 business days.');
    console.log('compound =>', compound.responseText);
    expect(compound.responseText).toMatch(/\$100/);
    expect(compound.responseText).toMatch(/shipping|deliver/i);
    expect(compound.responseText).not.toMatch(/\$80/);
  });
});
