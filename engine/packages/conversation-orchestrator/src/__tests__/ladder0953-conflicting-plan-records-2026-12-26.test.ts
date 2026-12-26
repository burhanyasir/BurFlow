import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { composePlanPricingReply, parsePlanPricing } from '../advanced-sales';

/**
 * Ladder0953 (visual-0853 2026-12-26): live homepage widget served
 * Growth $99/Pro $249/Advanced $449/Enterprise $899 while the API
 * tenant answered Free $0/Starter $29/Pro $49/Advanced $99 the same
 * hour, and the 07:53 + 09:53 fresh-session chips were correct.
 * The exact wrong ladder exists nowhere in code/seed/git history.
 * Root-cause class reproduced here: parsePlanPricing was
 * first-found-wins per plan name, so when a tenant corpus carries
 * BOTH a stale/conflicting ladder record and the current ladder
 * (old scan chunk, manual doc, typed record), whichever record the
 * retrieval/dump order puts first wins — order varies by query and
 * session history, so the same tenant intermittently serves the
 * wrong ladder. Fix: corroboration wins — the amount listed most
 * often for a plan is its price, and plan names that appear only
 * inside a losing (stale) ladder segment are dropped with it.
 */
const STALE = '[Old pricing] Our plans are: Free $0/month, Starter $29/month, Growth $99/month, Pro $249/month, Advanced $449/month, Enterprise $899/month.';
const CURRENT = '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).';
const LANDING = '[Home] Start free, then Starter $29/month, Pro $49/month or Advanced $99/month as you grow.';
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const POISON = [{ message: 'pricing?', response: 'Our plans are: Free $0/month, Starter $29/month, Growth $99/month, Pro $249/month, Advanced $449/month, Enterprise $899/month.', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }];

function ask(message: string, kb: string, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: HOME } as any) as Promise<any>;
}

describe('ladder0953 conflicting plan records: corroboration wins, not retrieval order', () => {
  it('stale ladder record first, current ladder corroborated after: current prices win', () => {
    const plans = parsePlanPricing([STALE, CURRENT, LANDING].join('\n\n'));
    expect(plans).toEqual([
      { name: 'Free', amount: 0 },
      { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 },
      { name: 'Advanced', amount: 99 },
    ]);
  });

  it('current ladder first, stale record after: same answer (order-independent)', () => {
    const plans = parsePlanPricing([CURRENT, LANDING, STALE].join('\n\n'));
    expect(plans).toEqual([
      { name: 'Free', amount: 0 },
      { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 },
      { name: 'Advanced', amount: 99 },
    ]);
  });

  it('compose reply never carries the stale ladder', () => {
    const reply = composePlanPricingReply([STALE, CURRENT, LANDING].join('\n\n')) || '';
    expect(reply).toMatch(/Pro \$49\/month/);
    expect(reply).toMatch(/Advanced \$99\/month/);
    expect(reply).not.toMatch(/Growth|249|449|899/);
  });

  it('visual chip ask, restored poisoned session + stale-first corpus: correct ladder', async () => {
    const out = await ask('What are your pricing plans?', [STALE, CURRENT, LANDING].join('\n\n'), POISON);
    console.log('LADDER chip =>', out.responseText);
    expect(out.responseText).toMatch(/Pro \$49/);
    expect(out.responseText).toMatch(/Advanced \$99/);
    expect(out.responseText).not.toMatch(/Growth|249|449|899/);
  });

  it('visual Arabic Starter ask, stale-first corpus: Starter $29, no stale ladder', async () => {
    const out = await ask('كم سعر خطة ستارتر وكم محادثة تشمل؟', [STALE, CURRENT, LANDING].join('\n\n'), POISON);
    console.log('LADDER arabic =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/Growth|249|449|899/);
  });

  it('duplicated corpus (ranked retrieval + dump overlap) does not corroborate the stale record', () => {
    const kb = [STALE, CURRENT, LANDING].join('\n\n');
    const plans = parsePlanPricing(`${kb}\n${kb}`);
    expect(plans).toEqual([
      { name: 'Free', amount: 0 },
      { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 },
      { name: 'Advanced', amount: 99 },
    ]);
  });

  it('guard: a tenant whose only ladder really is Basic/Growth keeps it verbatim', () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month, Enterprise $199/month. All plans billed monthly.';
    expect(parsePlanPricing(kb)).toEqual([
      { name: 'Basic', amount: 19 },
      { name: 'Growth', amount: 79 },
      { name: 'Enterprise', amount: 199 },
    ]);
  });

  it('guard: single uncorroborated ladder, no conflict: unchanged first-found behaviour', () => {
    const kb = '[Pricing] Starter $29/month, Pro $49/month, Advanced $99/month.';
    expect(parsePlanPricing(kb)).toEqual([
      { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 },
      { name: 'Advanced', amount: 99 },
    ]);
  });

  it('guard: yearly amount never becomes the monthly price under corroboration', () => {
    const kb = '[Pricing] Starter plan $278/year, Pro plan $470/year. Monthly: Starter $29/month, Pro $49/month, Advanced $99/month.';
    const plans = parsePlanPricing(kb);
    expect(plans).toContainEqual({ name: 'Starter', amount: 29 });
    expect(plans).toContainEqual({ name: 'Pro', amount: 49 });
    expect(plans.map((p) => p.amount)).not.toContain(278);
    expect(plans.map((p) => p.amount)).not.toContain(470);
  });
});
