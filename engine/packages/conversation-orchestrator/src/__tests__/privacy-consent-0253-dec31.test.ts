import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Privacy consent gate 2026-12-31 (brain half): with the widget +
 * server gate now consent-granted-only, the homepage privacy answer
 * can truthfully say tracking happens only after explicit consent —
 * the exact live Roman Urdu probe that previously could only be
 * answered with the opt-out wording.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');

function ask(message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => HOME, getBusinessKnowledge: () => HOME, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' },
  } as any) as Promise<any>;
}

describe('privacy-consent-0253 brain wording', () => {
  it('exact live RU: bina consent tracking — consent-only stated', async () => {
    const o = await ask('Mera data kahan store hota hai, aur kya aap visitor tracking bina consent ke karte hain?');
    console.log('PRIVACY-CONSENT =>', o.responseText);
    expect(o.responseText).toMatch(/Vercel|Render|Neon/i);
    expect(o.responseText).toMatch(/only after the visitor gives explicit consent|nothing is collected before consent/i);
    expect(o.responseText).not.toMatch(/bina consent yahan listed nahi/i);
  });

  it('EN neighbour: do you track visitors without consent?', async () => {
    const o = await ask('Do you track visitors without consent? How does visitor tracking consent work?');
    console.log('PRIVACY-CONSENT-EN =>', o.responseText);
    expect(o.responseText).toMatch(/only after the visitor gives explicit consent|nothing is collected before consent/i);
  });
});
