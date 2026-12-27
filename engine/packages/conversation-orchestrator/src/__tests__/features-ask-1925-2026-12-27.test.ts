import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Fix1925: live homepage fails 2026-12-27 ~19:25 PKT.
 * 1) Typed/chip "What does it do and what features are
 *    included?" false-honest declined as an included-vs-extra
 *    charge ask and bound the trial line.
 * 2) Typed "How does it work?" answered as an effectiveness
 *    facet and bound the tenant's own scraped free-tool
 *    record (AI Prompt Generator) instead of the product
 *    capability record.
 * Class: what-it-does / how-it-works / features asks are
 * capability asks on every tenant; price-inclusion and
 * effectiveness facets fire only on their real questions.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Trial] Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access',
  '[How it works] BurFlow scans your website, learns your products, pricing and policies, and answers visitors from that knowledge. It captures leads and booking requests and shows visitor behaviour in the dashboard.',
  '[AI Prompt Generator] Create high-quality AI prompts with proven frameworks like APE, RACE, CREATE, and SPARK for ChatGPT, Claude, and more.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

const STORE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDetails: Wet, wring and wear cooling vest for dogs. Helps dogs stay cool on hot walks.',
  '[Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 39.95\nDetails: Self-cooling mat, no water or electricity needed.',
  '[Shipping policy] Shipping is free Australia-wide. Dispatch 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'Pet summer essentials.',
};

const CLINIC_KB = [
  '[Services] Service: Checkup and Clean\nPrice: GBP 45\nDetails: Full checkup with scale and polish.',
  '[Services] Service: Teeth Whitening\nPrice: GBP 199\nDetails: Professional whitening treatment.',
  '[Booking policy] Appointments can be requested through this chat.',
].join('\n\n');
const CLINIC: any = { companyName: 'BrightSmile', businessType: 'dental clinic', industry: 'Healthcare' };

function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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

const FALSE_HONEST = /included in the price\/package or an extra charge is not listed|On effectiveness/i;
const TOOL_LINE = /APE|RACE|SPARK|high-quality AI prompts/i;
const CANNED = /don't have that in the details|temporarily unavailable/i;

describe('fix1925: capability asks never hijack into inclusion/effectiveness', () => {
  it('exact live chip/typed: what does it do and what features are included', async () => {
    const out = await ask('What does it do and what features are included?');
    expect(out.responseText).not.toMatch(FALSE_HONEST);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/analytics|widget|handoff|lead|verified answers/i);
    expect(out.responseText).not.toMatch(/no trial/i);
  });

  it('exact live typed: how does it work', async () => {
    const out = await ask('How does it work?');
    expect(out.responseText).not.toMatch(FALSE_HONEST);
    expect(out.responseText).not.toMatch(TOOL_LINE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/scans|learns|answers visitors|analytics|widget|handoff|lead/i);
  });

  it('variants: what features are included / features included hain kya', async () => {
    for (const q of [
      'What features are included?',
      'Which features are included in it?',
      'features included hain kya?',
      'yeh kya karta hai aur features kya hain?',
      'ye kaise kaam karta hai?',
      'How does this work exactly?',
      'What does it do?',
    ]) {
      const out = await ask(q);
      expect(out.responseText, q).not.toMatch(FALSE_HONEST);
      expect(out.responseText, q).not.toMatch(TOOL_LINE);
      expect(out.responseText, q).not.toMatch(CANNED);
    }
  });

  it('real price-inclusion ask still gets its facet', async () => {
    const out = await ask('Is the WhatsApp channel included in the price or an extra charge?');
    expect(out.responseText).not.toMatch(CANNED);
    // Honest or listed — but never a features dump replacing it.
    expect(out.responseText).toMatch(/whatsapp/i);
  });

  it('real effectiveness ask still gets its facet on a store', async () => {
    const out = await ask('Does the cooling vest actually work?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cool/i);
  });

  it('store sibling: what do you sell / how does the vest work stays grounded', async () => {
    const out = await ask('How does the cooling vest work?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(FALSE_HONEST);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest|cool/i);
  });

  it('clinic sibling: what services are included lists services', async () => {
    const out = await ask('What services do you offer and what is included?', CLINIC_KB, CLINIC);
    expect(out.responseText).not.toMatch(FALSE_HONEST);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/checkup|whitening/i);
  });
});
