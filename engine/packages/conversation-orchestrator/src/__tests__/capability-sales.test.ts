import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  parsePlanTable, buildCapabilityAnswer, buildSaasObjectionAnswer,
  buildStorePackSavingFallback,
} from '../capability-sales';

// Homepage-tenant shape from the 2026-12-18 live audit: pricing +
// features chunks beside free-tool pages and the industries demo mock
// ("25 seats / $12 extra") that must never be quoted.
const HOMEPAGE_KB = [
  '[Pricing] Free $0/month\nTry it on one site\n100 conversations/mo\n5 documents\n1 knowledge base\n1 team member\n'
    + 'Starter $29/month\n3,000 conversations/mo\n50 documents\n5 knowledge bases\n5 team members\nEmail support\n'
    + 'Pro $49/month\n10,000 conversations/mo\n200 documents\n20 knowledge bases\n20 team members\nAdvanced analytics\nCustom branding\nPriority support\n'
    + 'Advanced $99/month\n25,000 conversations/mo\n1,000 documents\n50 knowledge bases\n50 team members\nAdvanced analytics\nWhite-label branding\nDedicated support',
  '[Features] BurFlow scans your website, learns your offers, and helps visitors discover the right product, plan, or demo next step. '
    + 'Answers are grounded in your content. Human Handoff. Lead capture. '
    + 'Go live in minutes with a widget snippet, and send leads to your stack via webhook or the API. '
    + 'BurFlow sends captured and qualified leads to an endpoint you configure via webhook (or alerts your team by email/Slack). There is no native CRM sync. '
    + 'Conversations that need a person land in the Action Inbox. The dashboard shows visitor journeys, leads, bookings and revenue ROI.',
  '[Industries] SaaS demo: Business includes 25 seats; additional seats bill monthly at $12 each.',
  '[FAQ Generator] How many pages can I use as sources? Up to 3 URLs. Free to use. No sign-up required.',
].join('\n\n');

const WAG_KB = [
  '[Products] Product: Wet/Wring/Wear Dog Cooling Vest | Price: A$59.95 | Free shipping Australia-wide.',
  '[Products] Product: Wet/Wring/Wear Dog Cooling Vest 2-Pack | Price: A$99.95.',
  '[Policy] Wrong-size exchange within 30 days; return postage at your cost.',
].join('\n\n');

describe('parsePlanTable', () => {
  it('parses typed records from the tenant pricing knowledge', () => {
    const plans = parsePlanTable(HOMEPAGE_KB);
    expect(plans.map((p) => p.name)).toEqual(['Free', 'Starter', 'Pro', 'Advanced']);
    const pro = plans.find((p) => p.name === 'Pro');
    expect(pro?.monthly).toBe(49);
    expect(pro?.conversations).toBe(10000);
    expect(pro?.teamMembers).toBe(20);
    expect(pro?.knowledgeBases).toBe(20);
    expect(pro?.advancedAnalytics).toBe(true);
    expect(plans.find((p) => p.name === 'Free')?.oneSiteNote).toBe(true);
  });

  it('never turns the industries mock into a plan record', () => {
    const plans = parsePlanTable(HOMEPAGE_KB);
    expect(plans.some((p) => p.teamMembers === 25)).toBe(false);
    expect(JSON.stringify(plans)).not.toContain('25 seats');
  });
});

describe('P-1 capability answers (audit A1-A8)', () => {
  it('A1 analytics: advanced analytics plans + dashboard contents', () => {
    const reply = buildCapabilityAnswer(
      'What analytics and reporting do I get? Can I see conversions and bookings?', HOMEPAGE_KB);
    expect(reply).toContain('Advanced analytics is included on Pro ($49/mo) and Advanced ($99/mo)');
    expect(reply).toContain('visitor journeys');
    expect(reply).toContain('not listed on Free or Starter');
    expect(reply).not.toMatch(/won't invent|don't have/i);
  });

  it('A2 human handoff: yes + Action Inbox, no response-time promise', () => {
    const reply = buildCapabilityAnswer(
      'Can a human take over a conversation from the AI? How does handoff work?', HOMEPAGE_KB);
    expect(reply).toContain('human handoff is built in');
    expect(reply).toContain('Action Inbox');
    expect(reply).not.toMatch(/within \d+ (minutes|hours)/i);
  });

  it('A3 seats: Pro 20 with comparison; extra-seat price declined, mock never quoted', () => {
    const reply = buildCapabilityAnswer(
      'How many seats or team members are included in the Pro plan? What does an extra seat cost?', HOMEPAGE_KB);
    expect(reply).toContain('Pro includes 20 team members');
    expect(reply).toContain('Free 1');
    expect(reply).toContain('Advanced 50');
    expect(reply).toMatch(/extra-seat pricing listed/i);
    expect(reply).not.toContain('25');
    expect(reply).not.toContain('$12');
  });

  it('A4 multi-website: KB counts answered, rule specifically declined', () => {
    const reply = buildCapabilityAnswer(
      'Can I use one BurFlow account on two websites?', HOMEPAGE_KB);
    expect(reply).toContain('knowledge bases — Free 1, Starter 5, Pro 20, Advanced 50');
    expect(reply).toContain('try it on one site');
    expect(reply).toMatch(/not listed here, so I will not promise/i);
  });

  it('A5 API/webhooks: verbatim facts incl. no native CRM sync', () => {
    const reply = buildCapabilityAnswer('Do you have an API or webhooks?', HOMEPAGE_KB);
    expect(reply).toContain('via webhook or the API');
    expect(reply).toContain('alerted by email/Slack');
    expect(reply).toContain('no native CRM sync');
  });

  it('A6/P-3 channels: website today, never contact-details decline', () => {
    for (const q of [
      'Does BurFlow work on WhatsApp and Instagram too, or only my website?',
      'Do you support WhatsApp?',
      'Can I use it on Instagram as well?',
    ]) {
      const reply = buildCapabilityAnswer(q, HOMEPAGE_KB);
      expect(reply).toContain('runs on your website via the widget snippet');
      expect(reply).not.toMatch(/contact details/i);
    }
  });

  it('P-3 contact ask is not channel intent', () => {
    expect(buildCapabilityAnswer('What is your WhatsApp number?', HOMEPAGE_KB)).toBeNull();
  });

  it('A7 comparison: own listed facts only, no competitor claims', () => {
    const reply = buildCapabilityAnswer(
      'How is BurFlow different from Intercom or a normal chatbot?', HOMEPAGE_KB);
    expect(reply).toContain('scans your website');
    expect(reply).toContain('declines rather than guesses');
    expect(reply).not.toMatch(/intercom (is|does|has|lacks)/i);
  });

  it('A8/P-4 plan-fit: 5000 conversations + team of 8 -> Pro, Starter too small', () => {
    const reply = buildCapabilityAnswer(
      'Which plan for ~5000 conversations/month, team of 8?', HOMEPAGE_KB);
    expect(reply).toContain('Pro ($49/mo)');
    expect(reply).toContain('10,000 conversations/mo');
    expect(reply).toContain('20 team members');
    expect(reply).toContain('Starter caps at 3,000 conversations/mo');
    expect(reply).toContain('too small');
  });

  it('B2/P-4 visitors: 2000 visitors -> Starter fit, caveat + Free trial', () => {
    const reply = buildCapabilityAnswer(
      'We get about 2000 visitors a month, which plan do we need?', HOMEPAGE_KB);
    expect(reply).toContain('Starter ($29/mo)');
    expect(reply).toMatch(/visitors are not the same as conversations/i);
    expect(reply).toContain('start on Free ($0');
  });

  it('plan-fit above top plan declines honestly with team confirm', () => {
    const reply = buildCapabilityAnswer(
      'Which plan for 90000 conversations/month?', HOMEPAGE_KB);
    expect(reply).toMatch(/above the largest listed plan/i);
    expect(reply).toContain('Advanced ($99/mo)');
  });

  it('no evidence -> null, never invented capability', () => {
    expect(buildCapabilityAnswer(
      'Can a human take over the chat?', '[Pricing] Pro $49/month\n20 team members')).toBeNull();
    expect(buildCapabilityAnswer(
      'Do you have an API?', '[Pricing] Pro $49/month\n20 team members')).toBeNull();
    expect(buildCapabilityAnswer('What are your opening hours?', HOMEPAGE_KB)).toBeNull();
  });
});

describe('P-5 objection handling', () => {
  it('B3 SaaS expensive: value stack, no discount decline', () => {
    const reply = buildSaasObjectionAnswer('That sounds expensive.', HOMEPAGE_KB);
    expect(reply).toContain('start on Free ($0');
    expect(reply).not.toMatch(/discount code|do not have a discount/i);
  });

  it('SaaS yearly saving quoted only when listed in KB', () => {
    const withYearly = HOMEPAGE_KB.replace(
      'Starter $29/month', 'Starter $29/month or $278/year');
    const reply = buildSaasObjectionAnswer('Too expensive for us.', withYearly);
    expect(reply).toContain('$278/year instead of $348');
    const without = buildSaasObjectionAnswer('Too expensive for us.', HOMEPAGE_KB);
    expect(without).not.toContain('$278');
  });

  it('discount ask is not the objection intent', () => {
    expect(buildSaasObjectionAnswer('Too expensive, any discount code?', HOMEPAGE_KB)).toBeNull();
  });

  it('B7 store pack saving from listed KB text: A$19.95', () => {
    const reply = buildStorePackSavingFallback(
      'That is too expensive.', WAG_KB, 'en',
      ['My dog gets hot on walks, tell me about the cooling vest']);
    expect(reply).toContain('2-Pack is A$99.95');
    expect(reply).toContain('saves A$19.95');
  });

  it('store pack fallback never invents without both listed prices', () => {
    const reply = buildStorePackSavingFallback(
      'Too expensive.', '[Products] Product: Cooling Vest | Price: A$59.95.',
      'en', ['cooling vest']);
    expect(reply).toBeNull();
  });
});

// Brain-level replay of the audit probes. Ranked retrieval returns a
// thin chunk (the live miss shape); the full dump carries the facts.
async function askBrain(message: string, history: string[] = []) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => '[Features] BurFlow answers visitor questions on your website.',
    getBusinessKnowledge: () => HOMEPAGE_KB,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: history.map((h) => ({ message: h, response: '' })),
    persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'homepage', knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'BurFlow', businessType: 'SaaS software' },
  } as any) as Promise<any>;
}

describe('brain replay: capability probes answered, not declined', () => {
  // Substance, not composer wording: the supplement-backed
  // saasCapabilityReply answers first at brain level (richer, e.g.
  // honest WhatsApp operator-configured channels); the typed
  // composer wording is asserted in the unit tests above. Either
  // path must answer, never decline, and never quote the
  // industries demo mock (25 seats / $12).
  it.each([
    ['What analytics and reporting do I get? Can I see conversions and bookings?', /analytics dashboard|Advanced analytics/i],
    ['Can a human take over a conversation from the AI? How does handoff work?', /take over a conversation|human handoff/i],
    ['How many seats or team members are included in the Pro plan?', /Pro:?\s*(includes\s*)?20 team members/],
    ['Can I use one BurFlow account on two websites?', /workspace|knowledge bases/i],
    ['Do you have an API or webhooks?', /REST API|via webhook or the API/],
    ['Does BurFlow work on WhatsApp and Instagram too, or only my website?', /website widget|widget snippet/],
    ['How is BurFlow different from Intercom or a normal chatbot?', /scans your website/],
    ['Which plan for ~5000 conversations/month, team of 8?', /Pro \(\$49\/mo\)/],
    ['We get about 2000 visitors a month, which plan do we need?', /Starter \(\$29\/mo\)/],
  ])('%s', async (q, expected) => {
    const out = await askBrain(q);
    expect(out.responseText).toMatch(expected);
    expect(out.responseText).not.toMatch(/temporarily unavailable/i);
    expect(out.responseText).not.toMatch(/don't have that|won't guess|out of my knowledge/i);
    expect(out.responseText).not.toContain('25 seats');
    expect(out.responseText).not.toContain('Business: 25');
    expect(out.responseText).not.toContain('$12');
  });

  it('B3 expensive objection: value stack through the brain', async () => {
    const out = await askBrain('That sounds expensive.', ['We get about 2000 visitors a month']);
    expect(out.responseText).toContain('start on Free ($0');
    expect(out.responseText).not.toMatch(/discount code listed/i);
  });
});
