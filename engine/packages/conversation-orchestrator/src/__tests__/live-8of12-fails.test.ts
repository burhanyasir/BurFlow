import { describe, it, expect } from 'vitest';
import {
  buildQuantityAnswer, extractProductCards, saasCapabilityReply,
  burflowProductKnowledge, featuresReply,
} from '../advanced-sales';
import { buildCapabilityAnswer } from '../capability-sales';
import { deterministicDecline } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';
import { KB as LIVE_STORE_KB } from './phase2-verify20-variant.test';

// PR118 live eval 8/12 (2026-12-18). Exact failing strings, with
// live-shaped knowledge the earlier fixtures did not carry:
//  - WagBreeze "Well" dumped catalogue chunks ("pairs well").
//  - "two vests total?" generic deflection (Roman Urdu worked):
//    the catalogue also carries a Dog Cooling Vest Harness, so the
//    quantity binder tied on "vest" and nulled; EN has no factual
//    intent word, so no extractive rescue — live fell to the LLM
//    path and deflected. Tests have no LLM, so the heuristic
//    fallback rescued it locally.
//  - Homepage "Can a human take over?" / "What does the widget
//    do?" generic deflection: thin crawl (plans only, no handoff /
//    widget wording), short-form regex gaps, no widget intent in
//    any layer, and the BurFlow supplement never reached
//    buildCapabilityAnswer's evidence gate.

// Thin homepage crawl: plan prices + marketing line, none of the
// handoff/widget evidence the capability fixture carried.
const HOME_THIN = [
  '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month',
  '[Home] BurFlow is an AI sales agent for your website. Start free. Book a demo.',
].join('\n\n');
// The store KB plus the add-on line whose "pairs well" matched.
const STORE_KB = `${LIVE_STORE_KB}\n[Add-on] Add-on · pairs well Portable Dog Water Bottle + Collapsible Bowl Bundle\nPrice: AUD 29.95`;

function provider(ranked: string, dump: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, prov: any, profile: any, turns: any[] = []) {
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 't', knowledgeBaseProvider: prov, businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const HOME_PROFILE = {
  companyName: 'BurFlow', business_type: 'ecommerce',
  industry: 'SaaS', domain: 'bur-flow.vercel.app',
};
const STORE_PROFILE = {
  companyName: 'WagBreeze', businessType: 'E-commerce',
  domain: 'wagbreeze-au.myshopify.com',
};
const GENERIC = /don't have that in the details listed here/i;

describe('live 8/12: WagBreeze "Well" never dumps', () => {
  it('brain: fresh "Well" is a greeting, no catalogue chunk', async () => {
    const a = await ask('Well', provider(STORE_KB, STORE_KB), STORE_PROFILE);
    expect(a).not.toMatch(/pairs well|A\$|unavailable/i);
    expect(a).not.toMatch(GENERIC);
    expect(a.length).toBeGreaterThan(5);
  });
  it('brain: "Well" after a vest turn still never dumps', async () => {
    const a = await ask('Well', provider(STORE_KB, STORE_KB), STORE_PROFILE,
      [{ message: 'How much is the cooling vest?', response: 'The Dog Cooling Vest is A$59.95.' }]);
    expect(a).not.toMatch(/pairs well|A\$|unavailable/i);
    expect(a).toMatch(/here|help|know/i);
  });
  it('brain: filler + real question still answers the question', async () => {
    const a = await ask('well, how much is the cooling vest?',
      provider(STORE_KB, STORE_KB), STORE_PROFILE);
    expect(a).toContain('59.95');
  });
});

describe('live 8/12: "two vests total?" with a vest harness in catalogue', () => {
  const cards = extractProductCards(STORE_KB, 96);
  it('quantity binder: head noun vest beats vest-harness modifier', () => {
    const a = buildQuantityAnswer('two vests total?', cards, 'en', [])!;
    expect(a).toContain('A$99.95 in total');
    expect(a).not.toContain('119.90');
    expect(a).not.toMatch(/Harness/);
  });
  it('quantity binder: named harness still totals the harness pack', () => {
    const a = buildQuantityAnswer('two vest harnesses total?', cards, 'en', [])!;
    expect(a).toContain('119.90');
  });
  it('brain EN exact: A$99.95 total, no generic deflection', async () => {
    const a = await ask('two vests total?', provider(STORE_KB, STORE_KB), STORE_PROFILE);
    expect(a).toContain('99.95');
    expect(a).toMatch(/total/i);
    expect(a).not.toMatch(GENERIC);
    expect(a).not.toContain('119.90');
  });
  it('brain Roman Urdu exact still works', async () => {
    const a = await ask('do vest kitne ke?', provider(STORE_KB, STORE_KB), STORE_PROFILE);
    expect(a).toContain('99.95');
    expect(a).toMatch(/ka total|bachat/);
  });
});

describe('live 8/12: homepage short capability asks on thin crawl', () => {
  it('unit: saasCapabilityReply short takeover + widget via supplement', () => {
    const kb = `${HOME_THIN}\n${burflowProductKnowledge(HOME_THIN, 'BurFlow bur-flow.vercel.app')}`;
    const cap = { vertical: 'saas', trialDemo: true };
    expect(saasCapabilityReply('Can a human take over?', cap, kb))
      .toMatch(/take over a conversation/i);
    expect(saasCapabilityReply('What does the widget do?', cap, kb))
      .toMatch(/widget.*snippet|scans your website/i);
  });
  it('unit: capability-sales widget intent is evidence-gated', () => {
    const kb = `${HOME_THIN}\n${burflowProductKnowledge(HOME_THIN, 'BurFlow bur-flow.vercel.app')}`;
    expect(buildCapabilityAnswer('What does the widget do?', kb))
      .toMatch(/chat agent on your website/i);
    expect(buildCapabilityAnswer('What does the widget do?', HOME_THIN)).toBeNull();
    expect(featuresReply('What does the widget do?',
      { vertical: 'saas', trialDemo: true }, kb)).not.toBeNull();
  });
  it('brain exact: "Can a human take over?" answers yes, no deflection', async () => {
    const a = await ask('Can a human take over?',
      provider(HOME_THIN, HOME_THIN), HOME_PROFILE);
    expect(a).toMatch(/human handoff|take over/i);
    expect(a).not.toMatch(GENERIC);
    expect(a).not.toMatch(/won't promise|don't have human/i);
  });
  it('brain exact: "What does the widget do?" answers, no deflection', async () => {
    const a = await ask('What does the widget do?',
      provider(HOME_THIN, HOME_THIN), HOME_PROFILE);
    expect(a).toMatch(/widget/i);
    expect(a).toMatch(/snippet|scan|answers visitors/i);
    expect(a).not.toMatch(GENERIC);
  });
  it('customer SaaS tenant: no BurFlow facts leak, specific declines', async () => {
    const profile = { companyName: 'Acme SaaS', businessType: 'SaaS software', domain: 'acme.example' };
    const human = await ask('Can a human take over?',
      provider(HOME_THIN, HOME_THIN), profile);
    expect(human).toMatch(/don't have human takeover listed/i);
    const widget = await ask('What does the widget do?',
      provider(HOME_THIN, HOME_THIN), profile);
    expect(widget).toMatch(/don't have widget details listed/i);
    expect(widget).not.toMatch(/BurFlow/);
  });
  it('decline table: short takeover form declines specifically without evidence', () => {
    expect(deterministicDecline('Can a human take over?', HOME_THIN))
      .toMatch(/don't have human takeover listed/i);
    expect(deterministicDecline('Can a human take over?',
      `${HOME_THIN}\nHuman handoff is included.`)).toBeNull();
  });
});
