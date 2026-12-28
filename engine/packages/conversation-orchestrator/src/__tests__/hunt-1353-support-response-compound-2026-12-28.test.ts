import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { supportResponseAskOf, listedSupportResponseLine } from '../advanced-sales';

/**
 * Hunt1353 Team BRAIN: support response-time half had no
 * typed facet (probed real on base 7e84201b). Support-hours
 * (hunt0653) explicitly never binds a response-time line, but
 * nothing owned it: EN "How fast does support reply?" and
 * "What is your support response time?" canned-declined beside
 * the tenant's listed "Email support replies within one
 * business day", RU "support ka response time kya hai" /
 * "customer care kitni dair mein jawab deti hai" false-honest,
 * trial+support and price+support compounds dropped the
 * support half in both languages (listed AND unlisted), and
 * dentist/pet price compounds misread the support clause as
 * the named thing's duration ("Checkup ki duration listed
 * nahi", "Dog Cooling Vest ki duration listed nahi"). Class:
 * response time is a typed facet bound to the tenant's own
 * listed reply/respond-within line, else a response-named
 * honest — never language support, never the agent's own
 * reply speed, never a support-hours/tier line. Generic core.
 */
const SAAS_KB = `[BurFlow Test] AI sales agent software.

[Starter] Plan: Starter
Price: $29 per month
Details: 500 conversations.

[Support] Email support replies within one business day.
[Trial] 14-day free trial, no card required.`;
const SAAS_NOSUP = SAAS_KB.replace('[Support] Email support replies within one business day.\n', '');
const DENT_KB = `[Bright Dental] Dental clinic in Melbourne.

[Checkup] Service: Dental Checkup
Price: A$80
Details: Full examination and clean.

[Hours] Open Monday to Friday 9am to 5pm.
[Support] Patient support replies within 4 working hours.`;
const PET_KB = `[Wag Test Pet Store] Pet store in Sydney, Australia, prices in Australian dollars.

[Dog Cooling Vest] Product: Dog Cooling Vest
Price: A$59.95
Details: Soak in water, wring out and wear. Sizes XS to XL.

[Shipping] Free shipping Australia-wide. Delivery in 7 to 17 days.`;

const profiles: any = {
  saas: { companyName: 'BurFlow Test', businessType: 'saas', industry: 'Software' },
  dent: { companyName: 'Bright Dental', businessType: 'dentist', industry: 'Dental clinic' },
  pet: { companyName: 'Wag Test', businessType: 'ecommerce', industry: 'Pet store' },
};
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|tafseel mere paas/i;

describe('hunt1353 support response-time facet', () => {
  it('EN single how fast: listed reply line quoted, no canned', async () => {
    const out = await ask('How fast does support reply?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/one business day/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN single response time: listed line quoted', async () => {
    const out = await ask('What is your support response time?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/one business day/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU single response time: listed line quoted', async () => {
    const out = await ask('Support ka response time kya hai?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/one business day/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU customer care kitni dair jawab: listed line quoted', async () => {
    const out = await ask('Customer care kitni dair mein jawab deti hai?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/one business day/i);
    expect(out.responseText).not.toMatch(/price andaze/i);
  });
  it('EN trial + support speed: both halves', async () => {
    const out = await ask('Do you offer a free trial and how fast is support?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/14-day free trial/i);
    expect(out.responseText).toMatch(/one business day/i);
  });
  it('RU trial + support reply: dono halves', async () => {
    const out = await ask('Free trial hai kya aur support kitni dair mein reply karta hai?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/14-day free trial/i);
    expect(out.responseText).toMatch(/one business day/i);
  });
  it('EN price + support reply: both halves', async () => {
    const out = await ask('What is the Starter price and how fast does support reply?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/one business day/i);
  });
  it('RU price + response time: dono halves', async () => {
    const out = await ask('Starter ki price kya hai aur support ka response time kya hai?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/one business day/i);
  });
  it('EN support hours + reply speed: hours honest + response quoted', async () => {
    const out = await ask('What are your support hours and how fast do you reply?', SAAS_KB, profiles.saas);
    expect(out.responseText).toMatch(/support hours/i);
    expect(out.responseText).toMatch(/don't have support hours listed|not listed|listed nahi/i);
    expect(out.responseText).toMatch(/one business day/i);
  });
  it('EN trial + support, response unlisted: trial quoted + response honest', async () => {
    const out = await ask('How fast does support reply and is there a free trial?', SAAS_NOSUP, profiles.saas);
    expect(out.responseText).toMatch(/14-day free trial/i);
    expect(out.responseText).toMatch(/response|reply/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/business day/i);
  });
  it('RU trial + support, response unlisted: trial + honest, no invention', async () => {
    const out = await ask('Free trial hai kya aur support kitni dair mein reply karta hai?', SAAS_NOSUP, profiles.saas);
    expect(out.responseText).toMatch(/14-day free trial/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/business day/i);
  });
  it('RU dentist price + support: price + listed reply, no checkup-duration garble', async () => {
    const out = await ask('Checkup ka price kitna hai aur support kitni dair mein reply karta hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/80/);
    expect(out.responseText).toMatch(/4 working hours/i);
    expect(out.responseText).not.toMatch(/checkup ki duration/i);
  });
  it('EN dentist price + patient support: both halves', async () => {
    const out = await ask('How much is a checkup and how fast does patient support reply?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/80/);
    expect(out.responseText).toMatch(/4 working hours/i);
  });
  it('RU pet price + support unlisted: price + honest, no vest-duration garble', async () => {
    const out = await ask('Vest ki price kya hai aur support kitni dair mein reply karta hai?', PET_KB, profiles.pet);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/vest ki duration/i);
  });
  it('guards: ask detector excludes language/agent/platform/hours-only shapes', () => {
    expect(supportResponseAskOf('How fast does support reply?')).toBe(true);
    expect(supportResponseAskOf('support ka response time kya hai?')).toBe(true);
    expect(supportResponseAskOf('customer care kitni dair mein jawab deti hai?')).toBe(true);
    expect(supportResponseAskOf('What are your support hours and how fast do you reply?')).toBe(true);
    expect(supportResponseAskOf('Urdu mein support hai kya?')).toBe(false);
    expect(supportResponseAskOf('Agent kitni dair mein reply karta hai?')).toBe(false);
    expect(supportResponseAskOf('Do you support Shopify replies?')).toBe(false);
    expect(supportResponseAskOf('What are your support hours?')).toBe(false);
    expect(supportResponseAskOf('support kis time available hai?')).toBe(false);
  });
  it('guards: binder needs reply-within evidence, never tiers/hours/delivery', () => {
    expect(listedSupportResponseLine(SAAS_KB)).toMatch(/one business day/i);
    expect(listedSupportResponseLine('Support tiers: Free community support, Starter email support. Support hours: Monday to Friday 9am to 5pm.')).toBeNull();
    expect(listedSupportResponseLine('Delivery in 7 to 17 days. Orders are dispatched within 2 days.')).toBeNull();
    expect(listedSupportResponseLine('We respond within one business day.')).toMatch(/one business day/i);
    expect(listedSupportResponseLine(PET_KB)).toBeNull();
  });
});
