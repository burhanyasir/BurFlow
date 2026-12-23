// Run: node --test tests/dash2032-onboarding-wording.test.ts   (from frontend/)
// Onboarding after Step 2 knows the industry, yet Steps 4-8 and the
// business-profile snapshot hardcoded SaaS wording for every kind:
// a store/clinic owner was told the agent takes "demo requests",
// the first-chat help said "real buying question" for a clinic, and
// the preview suggested questions said "Book Demo"/"Contact Sales"
// for a pet store. Known store gets no booking/demo, known
// booking/SaaS gets no buying/customer, unknown (Other/Technology,
// no recorded data in onboarding) gets neutral lead wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  onboardingNextStepPhrase,
  onboardingSteerPhrase,
  firstChatQuestionPhrase,
  firstChatFallbackSuggestions,
} from '../src/lib/business-kind-core.ts';
import { deriveBusinessIntelligenceSnapshot } from '../src/utils/business-profile.ts';

test('onboarding next-step phrase is per-kind', () => {
  assert.match(onboardingNextStepPhrase('booking'), /booking requests/);
  assert.match(onboardingNextStepPhrase('saas'), /demo requests/);
  assert.doesNotMatch(onboardingNextStepPhrase('store'), /booking|demo/);
  assert.doesNotMatch(onboardingNextStepPhrase('unknown'), /booking|demo/);
});

test('onboarding steer phrase is per-kind', () => {
  assert.match(onboardingSteerPhrase('booking'), /booking requests/);
  assert.doesNotMatch(onboardingSteerPhrase('booking'), /products/);
  assert.match(onboardingSteerPhrase('saas'), /demo requests/);
  assert.doesNotMatch(onboardingSteerPhrase('store'), /booking|demo/);
  assert.doesNotMatch(onboardingSteerPhrase('unknown'), /booking|demo/);
});

test('first-chat question phrase is per-kind', () => {
  assert.match(firstChatQuestionPhrase('booking'), /booking question/);
  assert.match(firstChatQuestionPhrase('saas'), /demo question/);
  assert.match(firstChatQuestionPhrase('store'), /buying question/);
  assert.doesNotMatch(firstChatQuestionPhrase('unknown'), /buying|booking|demo/);
});

test('first-chat fallback suggestions carry no cross-kind wording', () => {
  const store = firstChatFallbackSuggestions('store').join(' ');
  assert.doesNotMatch(store, /demo|book/i);
  const booking = firstChatFallbackSuggestions('booking').join(' ');
  assert.doesNotMatch(booking, /demo|products|plan/i);
  assert.match(booking, /book/i);
  const saas = firstChatFallbackSuggestions('saas').join(' ');
  assert.match(saas, /demo/i);
  const unknown = firstChatFallbackSuggestions('unknown').join(' ');
  assert.doesNotMatch(unknown, /demo|book a|products/i);
});

test('snapshot welcome/suggestions/next-action are per industry kind', () => {
  const store = deriveBusinessIntelligenceSnapshot({ businessName: 'Paws', industry: 'Pet' });
  assert.doesNotMatch(store.welcomeMessage, /demo/i);
  assert.doesNotMatch(store.suggestedQuestions.join(' '), /demo|contact sales|compare plans/i);
  assert.doesNotMatch(store.recommendedNextAction, /demo/i);
  assert.doesNotMatch(store.conversionOpportunities.join(' '), /demo/i);

  const clinic = deriveBusinessIntelligenceSnapshot({ businessName: 'Care', industry: 'Healthcare' });
  assert.doesNotMatch(clinic.welcomeMessage, /demo/i);
  assert.match(clinic.welcomeMessage, /book/i);
  assert.doesNotMatch(clinic.suggestedQuestions.join(' '), /demo|contact sales|compare plans/i);
  assert.doesNotMatch(clinic.recommendedNextAction, /demo/i);

  const saas = deriveBusinessIntelligenceSnapshot({ businessName: 'Flow', industry: 'SaaS' });
  assert.match(saas.welcomeMessage, /demo/i);
  assert.match(saas.suggestedQuestions.join(' '), /Book Demo/);

  const other = deriveBusinessIntelligenceSnapshot({ businessName: 'X', industry: 'Other' });
  assert.doesNotMatch(other.welcomeMessage, /demo/i);
  assert.doesNotMatch(other.suggestedQuestions.join(' '), /demo|contact sales/i);
});
