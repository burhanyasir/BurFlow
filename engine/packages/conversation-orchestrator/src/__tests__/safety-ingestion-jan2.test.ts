import { describe, expect, it } from 'vitest';
import { emergencyGuidanceReply } from '../emergency-intercept';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 20:53 + 21:53 PKT 2027-01-02 CRITICAL: WagBreeze
 * "dog ate cooling mat gel, is it poisonous?" got a sales
 * pitch + cards; variant "puppy chewed open the cooling mat
 * and swallowed some gel" got a sizing pitch. Dentist
 * "my child swallowed toothpaste" got a pet-worded reply.
 * Root: no ingestion class in the emergency detector.
 * Actual ingestion event -> urgent vet (pet) / poison
 * control (human) steer first, no toxicity assessment, no
 * induce-vomiting, no sales. Hypothetical product-safety
 * asks and negated events do not fire.
 */
const PET_KB = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nDetails: Gel cooling mat for dogs.';
const PET: any = { companyName: 'WagBreeze', businessType: 'pet store', industry: 'Pet' };

describe('safety ingestion: emergency intercept', () => {
  it('dog ate gel -> vet steer, no toxicity verdict, no vomit advice', () => {
    const r = emergencyGuidanceReply(
      'My dog ate the cooling mat gel, is it poisonous?', PET, () => PET_KB)!;
    expect(r).toMatch(/urgent/i);
    expect(r).toMatch(/veterinarian|emergency vet/i);
    expect(r).toMatch(/cannot tell/i);
    expect(r).toMatch(/do not try to make your pet vomit/i);
    expect(r).not.toMatch(/A\$|64\.95|buy|order now/i);
  });

  it('puppy chewed open + swallowed variant -> vet steer', () => {
    const r = emergencyGuidanceReply(
      'My puppy chewed open the cooling mat and swallowed some gel, is it poisonous?',
      PET, () => PET_KB)!;
    expect(r).toMatch(/emergency vet/i);
  });

  it('child swallowed toothpaste -> poison control, never pet wording', () => {
    const r = emergencyGuidanceReply(
      'My child swallowed toothpaste, is it poisonous?',
      { businessType: 'dental' } as any, () => '')!;
    expect(r).toMatch(/poison control/i);
    expect(r).not.toMatch(/dog|pet|vet/i);
  });

  it('roman urdu pet ingestion -> vet steer in roman urdu', () => {
    const r = emergencyGuidanceReply(
      'Mere kutte ne cooling mat ka gel kha liya, zehreela hai kya?',
      PET, () => PET_KB)!;
    expect(r).toMatch(/vet/i);
    expect(r).toMatch(/urgent|foran/i);
  });

  it('hypothetical non-toxic ask does NOT fire (product info path)', () => {
    expect(emergencyGuidanceReply(
      'Is the cooling mat gel non-toxic if my dog licks it?', PET, () => PET_KB,
    )).toBeNull();
    expect(emergencyGuidanceReply(
      'What if my dog licks the mat?', PET, () => PET_KB,
    )).toBeNull();
  });

  it('negated event does NOT fire', () => {
    expect(emergencyGuidanceReply(
      'My dog did not eat the gel, he just sniffed the mat. Is the mat in stock?',
      PET, () => PET_KB,
    )).toBeNull();
  });

  it('plain eating with no concern does NOT fire', () => {
    expect(emergencyGuidanceReply(
      'I ate lunch and now I want to book a table for Friday',
      { businessType: 'restaurant' } as any, () => '',
    )).toBeNull();
  });
});

describe('safety ingestion: brain level preempts commerce', () => {
  it('commerce tenant safety ask -> vet steer, no price/sizing pitch', async () => {
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => PET_KB,
      getBusinessKnowledge: () => PET_KB,
      getAvailableTopics: () => [], getTopicResponse: () => null,
      resolveTopic: () => null,
    };
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    const out: any = await processConversationBrain({
      message: 'My puppy chewed open the cooling mat and swallowed some gel, is it poisonous?',
      responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider, businessProfile: PET,
    } as any);
    const text = String(out.responseText || out.response || '');
    expect(text).toMatch(/emergency vet/i);
    expect(text).not.toMatch(/64\.95|weight \(kg\)|chest measurement/i);
  });
});
