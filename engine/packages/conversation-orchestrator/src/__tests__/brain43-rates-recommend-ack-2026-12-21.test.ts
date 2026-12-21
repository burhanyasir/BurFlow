import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain43 — live typed residuals 2026-12-21 13:55 PKT (3f51f11).
 * 1. Homepage: "yr rates btao aur konsa plan recommend kro ge mere
 *    chhote business ke liye?" listed plans then asked "Konsa plan
 *    sahi rahega, main bata dun — ya demo book kar dun?" instead of
 *    actually recommending. Rates + recommendation in one ask must
 *    list the listed rates AND name a grounded default pick (reason
 *    tied only to listed plan facts) with one qualifying question.
 * 2. WagBreeze fresh session: "right" got the full "Hi! Great to
 *    meet you" greeting. Ack/filler class gets a brief ack + offer
 *    of help on a fresh turn and continues the thread mid-chat;
 *    greetings still greet, yes/no mid-thread stay with their flow.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month, 5 team members, 5 knowledge bases, email support), Pro $49/month (10,000 conversations/month, 20 team members, 20 knowledge bases, priority support, advanced analytics), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[About] BurFlow is an autonomous AI sales agent for business websites.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
// Generic non-BurFlow SaaS tenant: different plan names/prices, no
// conversation counts listed — recommendation must use only these.
const GENERIC_KB = [
  '[Pricing] HelpDeskly plans: Basic $19/month, Growth $79/month, Scale $149/month.',
  '[About] HelpDeskly is a support automation tool for online stores.',
].join('\n\n');
const GENERIC_SAAS: any = { companyName: 'HelpDeskly', domain: 'helpdeskly.example', businessType: 'SaaS' };
const STORE_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders are usually dispatched within 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};

function ask(message: string, opts: { dump?: string; profile?: any; turns?: any[] } = {}) {
  const dump = opts.dump ?? STORE_KB;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: opts.turns ?? [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const home = (m: string) => ask(m, { dump: HOME_KB, profile: SAAS });
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const CTX = [{ message: 'vest ki price kya hai?', response: 'Dog Cooling Vest ki listed price A$59.95 hai.' }];

describe('brain43 rates + recommendation names a grounded pick', () => {
  it('exact live RU wording: rates listed AND a small-business pick, no "main bata dun?" dodge', async () => {
    const out = await home('yr rates btao aur konsa plan recommend kro ge mere chhote business ke liye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter \$29\/month/);
    expect(out.responseText).toMatch(/Pro \$49\/month/);
    expect(out.responseText).toMatch(/Advanced \$99\/month/);
    // An actual recommendation: small business -> Starter (lowest
    // paid listed tier), not a question about whether to tell.
    expect(out.responseText).toMatch(/recommend|sahi rahega|sahi rehta|best rahega/i);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).not.toMatch(/main bata dun/i);
    // One qualifying question while naming the default pick.
    expect(out.responseText).toMatch(/kitni chats|kitne log|team|conversations/i);
  });
  it('EN small business: rates + Starter pick with listed-fact reason', async () => {
    const out = await home('What are your rates, and which plan do you recommend for my small business?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter \$29\/month/);
    expect(out.responseText).toMatch(/recommend/i);
    expect(out.responseText).toMatch(/small/i);
    expect(out.responseText).not.toMatch(/shall I book a demo/i);
  });
  it('EN generic recommend (no size signal): default pick named, not just a list', async () => {
    const out = await home('Show me the pricing and recommend a plan for me');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter \$29\/month/);
    expect(out.responseText).toMatch(/recommend/i);
    expect(out.responseText).toMatch(/\b(Starter|Pro)\b/);
    expect(out.responseText).not.toMatch(/Want help choosing/i);
  });
  it('RU recommend-only phrasing with price word: "qeemat batao, konsa lun?"', async () => {
    const out = await home('plans ki qeemat batao, choti shop ke liye konsa lun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/main bata dun/i);
  });
  it('generic SaaS tenant: picks from ITS listed plans, invents no limits', async () => {
    const out = await ask('rates batao aur chhote business ke liye konsa plan recommend karo ge?', {
      dump: GENERIC_KB, profile: GENERIC_SAAS,
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Basic \$19\/month/);
    expect(out.responseText).toMatch(/Growth \$79\/month/);
    expect(out.responseText).toMatch(/Basic/);
    expect(out.responseText).not.toMatch(/main bata dun/i);
    expect(out.responseText).toMatch(/recommend|sahi rahega|best rahega/i);
    // No conversation/team limits are listed for this tenant.
    expect(out.responseText).not.toMatch(/\d[\d,]* conversations/i);
    expect(out.responseText).not.toMatch(/Starter|Pro \$49/);
  });
  it('neighbour: rates only still lists plans (no forced pick needed)', async () => {
    const out = await home('yr rates btao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter \$29\/month/);
    expect(out.responseText).toMatch(/Advanced \$99\/month/);
  });
  it('neighbour: named-plan price ask is not stolen by recommend path', async () => {
    const out = await home('Starter plan ki price kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$29/);
  });
});

describe('brain43 ack/filler class is not a fresh greeting', () => {
  it.each(['right', 'yeah', 'ok', 'acha', 'theek hai', 'samajh gaya'])(
    'fresh "%s" on store tenant: brief ack + offer help, never Great to meet you', async (m) => {
      const out = await ask(m);
      expect(out.responseText).not.toMatch(/Great to meet you/i);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/got it|ji bilkul|what else|kuch janna|help/i);
    });
  it.each(['right', 'acha', 'theek hai, samajh gaya'])(
    'mid-conversation "%s" continues the thread', async (m) => {
      const out = await ask(m, { turns: CTX });
      expect(out.responseText).not.toMatch(/Great to meet you/i);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/got it|ji bilkul|what else|kuch janna/i);
    });
  it.each(['hi', 'hello'])('greeting "%s" still greets fresh', async (m) => {
    const out = await ask(m);
    expect(out.responseText).toMatch(/Hi|Great to meet you|help you/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
