import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain1153 (2026-12-30, hunt-1053 residual) — listed
 * eligibility limits never bind to the visitor's stated
 * age/weight: KB "Kids Scooter — $89. Suitable for ages 5-10
 * years. Maximum rider weight 50 kg." answered "My daughter
 * is 7, can she use it?", "12 years old?", "I weigh 60 kg,
 * can I ride?" and even "What age is it for?" with canned /
 * false "not listed" declines (EN + RU); a 30 kg dog against
 * "Fits dogs up to 25 kg" got a size-chart hedge with no
 * over-limit conclusion. The typed age-range / weight-max
 * record must conclude from the stated value: inside the
 * listed range confirmed, above/below named honestly, a
 * sibling product's limit never leaks, no listed limit keeps
 * the honest decline, and a plain price ask is untouched. */
function ask(message: string, kb: string, profile: any = { companyName: 'Toy Shop', businessType: 'toy store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const SCOOTER = '[Products] Kids Scooter — $89. Suitable for ages 5-10 years. Maximum rider weight 50 kg.';
const VEST = '[Products] Cooling Vest — A$59.95. Fits dogs up to 25 kg.';
const PET = { companyName: 'Pet Shop', businessType: 'pet store' };
const CANNED = /I don't have that in the details listed here|not listed here, so I cannot confirm|listed nahi hai/i;

describe('brain1153 listed age/weight limits conclude from stated value', () => {
  it('age inside / above / below the listed range (EN + RU + direct ask)', async () => {
    const inside = await ask('My daughter is 7 years old. Can she use the Kids Scooter?', SCOOTER);
    console.log('age inside =>', inside.responseText);
    expect(inside.responseText).toMatch(/5\s*(?:-|–|to)\s*10/);
    expect(inside.responseText).toMatch(/within|inside|listed age/i);
    expect(inside.responseText).not.toMatch(CANNED);

    const above = await ask('My son is 12 years old. Can he use the Kids Scooter?', SCOOTER);
    console.log('age above =>', above.responseText);
    expect(above.responseText).toMatch(/5\s*(?:-|–|to)\s*10/);
    expect(above.responseText).toMatch(/above|over|outside|exceed/i);
    expect(above.responseText).not.toMatch(CANNED);

    const below = await ask('My child is 4 years old, can they use the Kids Scooter?', SCOOTER);
    console.log('age below =>', below.responseText);
    expect(below.responseText).toMatch(/below|under|outside/i);
    expect(below.responseText).not.toMatch(CANNED);

    const ru = await ask('Meri beti 7 saal ki hai, kya wo Kids Scooter use kar sakti hai?', SCOOTER);
    console.log('age ru =>', ru.responseText);
    expect(ru.responseText).toMatch(/5\s*(?:-|–|to)\s*10/);
    expect(ru.responseText).toMatch(/listed age|umar/i);
    expect(ru.responseText).not.toMatch(CANNED);

    const direct = await ask('What age is the Kids Scooter for?', SCOOTER);
    console.log('age direct =>', direct.responseText);
    expect(direct.responseText).toMatch(/5\s*(?:-|–|to)\s*10/);
    expect(direct.responseText).not.toMatch(/not listed/i);
  });

  it('weight over / within the listed maximum (rider + pet fit)', async () => {
    const over = await ask('I weigh 60 kg. Can I ride the Kids Scooter?', SCOOTER);
    console.log('weight over =>', over.responseText);
    expect(over.responseText).toMatch(/50\s*kg/i);
    expect(over.responseText).toMatch(/above|over|exceed/i);
    expect(over.responseText).not.toMatch(CANNED);

    const within = await ask('My kid weighs 40 kg, can he ride the Kids Scooter?', SCOOTER);
    console.log('weight within =>', within.responseText);
    expect(within.responseText).toMatch(/50\s*kg/i);
    expect(within.responseText).toMatch(/within|under|listed maximum/i);
    expect(within.responseText).not.toMatch(CANNED);

    const dogOver = await ask('My dog weighs 30 kg. Will the Cooling Vest fit him?', VEST, PET);
    console.log('dog over =>', dogOver.responseText);
    expect(dogOver.responseText).toMatch(/25\s*kg/i);
    expect(dogOver.responseText).toMatch(/above|over|exceed/i);

    const dogWithin = await ask('My dog is 20 kg, will the Cooling Vest fit?', VEST, PET);
    console.log('dog within =>', dogWithin.responseText);
    expect(dogWithin.responseText).toMatch(/25\s*kg/i);
    expect(dogWithin.responseText).toMatch(/within|under|listed maximum/i);
  });

  it('guards: no listed limit, plain price, sibling limit, own-weight', async () => {
    const noLimit = await ask('My daughter is 7 years old. Can she use the Kids Scooter?',
      '[Products] Kids Scooter — $89.');
    console.log('no limit =>', noLimit.responseText);
    expect(noLimit.responseText).not.toMatch(/within the listed|listed age range/i);

    const price = await ask('How much is the Kids Scooter?', SCOOTER);
    console.log('price =>', price.responseText);
    expect(price.responseText).toMatch(/\$89/);
    expect(price.responseText).not.toMatch(/listed age|listed maximum/i);

    const sibling = await ask('My daughter is 7 years old. Can she use the Baby Walker?',
      '[Products] Kids Scooter — $89. Suitable for ages 5-10 years. Baby Walker — $49. Suitable for ages 1-2 years.');
    console.log('sibling =>', sibling.responseText);
    expect(sibling.responseText).not.toMatch(/within the listed age/i);
    expect(sibling.responseText).toMatch(/1\s*(?:-|–|to)\s*2|above|outside/i);

    const ownWeight = await ask('I weigh 60 kg. Can I ride the Kids Scooter?',
      '[Products] Kids Scooter — $89. The scooter weighs 2 kg.');
    console.log('own weight =>', ownWeight.responseText);
    expect(ownWeight.responseText).not.toMatch(/listed maximum|exceeds the listed/i);
  });
});
