import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0353 Team1 brain (2026-12-27): human-subject language ask
 * hijacked by the BurFlow widget capability reply. "What
 * languages does your team speak?" at a dentist answered "The
 * widget supports 26 languages..." although the tenant KB listed
 * "Our team speaks English, Spanish and Arabic. Dr Lee also
 * speaks Mandarin." Worse, named asks inverted the listed fact:
 * "Does the dentist speak French?" -> "Yes, French is supported"
 * (French nowhere in the tenant KB) and "Does Dr Lee speak
 * Mandarin?" -> "can't promise Mandarin" (listed). One typed
 * facet: a language ask whose subject is the tenant's people
 * (team/staff/doctor/consultants/guides/instructors/reception…)
 * binds the tenant's listed spoken-language line — never the
 * widget's 26 locales — and declines facet-named when unlisted.
 * Agent-subject asks ("do you speak Urdu?", "what languages do
 * you support?") keep the capability reply untouched.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi/i;
const WIDGET_LEAK = /widget supports 26|26 languages|26 supported|features, pricing/i;

async function ask(profile: any, kb: string, message: string) {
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
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0353-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const dentist = { companyName: 'Smile Dental', businessType: 'dentist', domain: 'smile.example' };
const KB = [
  '[Services] Dental checkup USD 80.',
  '[Team] Our team speaks English, Spanish and Arabic. Dr Lee also speaks Mandarin.',
].join('\n\n');

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('hunt0353 staff-language facet', () => {
  it('team list ask binds the listed spoken languages, no widget leak', async () => {
    const r = await ask(dentist, KB, 'What languages does your team speak?');
    expectClean(r, 'team list');
    expect(r).toMatch(/English/);
    expect(r).toMatch(/Spanish/);
    expect(r).toMatch(/Arabic/);
    expect(r).not.toMatch(WIDGET_LEAK);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('staff / front-desk / instructor / guide subjects bind their tenant line', async () => {
    const staff = await ask(dentist, KB, 'Which languages do your staff speak?');
    expectClean(staff, 'staff list');
    expect(staff).toMatch(/Spanish/);
    expect(staff).not.toMatch(WIDGET_LEAK);
    const hotel = { companyName: 'Palm Hotel', businessType: 'hotel', domain: 'palm.example' };
    const hkb = '[Rooms] Deluxe room USD 150 per night.\n\n[Team] Front desk staff speak English, French and Japanese.';
    const h = await ask(hotel, hkb, 'What languages does the front desk staff speak?');
    expectClean(h, 'front desk');
    expect(h).toMatch(/Japanese/);
    expect(h).not.toMatch(WIDGET_LEAK);
    const gym = { companyName: 'FitPro', businessType: 'gym', domain: 'fit.example' };
    const gkb = '[Classes] Yoga class USD 20.\n\n[Team] Our instructors teach in English and Hindi.';
    const g = await ask(gym, gkb, 'What language do the instructors teach in?');
    expectClean(g, 'instructor');
    expect(g).toMatch(/Hindi/);
    expect(g).not.toMatch(WIDGET_LEAK);
    const tours = { companyName: 'City Tours', businessType: 'tour company', domain: 'tours.example' };
    const tkb = '[Tours] City tour USD 60.\n\n[Guides] Tours are led by guides who speak English and Italian.';
    const t = await ask(tours, tkb, 'Do your guides speak Italian?');
    expectClean(t, 'guide named');
    expect(t).toMatch(/Italian/);
    expect(t).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('named listed language: Dr Lee Mandarin and dentist Spanish are yes from KB', async () => {
    const m = await ask(dentist, KB, 'Does Dr Lee speak Mandarin?');
    expectClean(m, 'dr lee mandarin');
    expect(m).toMatch(/Mandarin/);
    expect(m).not.toMatch(/can't promise|not among/i);
    expect(m).not.toMatch(WIDGET_LEAK);
    const s = await ask(dentist, KB, 'Does the dentist speak Spanish?');
    expectClean(s, 'dentist spanish');
    expect(s).toMatch(/Spanish/);
    expect(s).not.toMatch(WIDGET_LEAK);
    const sp = await ask(dentist, KB, 'Is there a Spanish-speaking dentist?');
    expectClean(sp, 'spanish-speaking');
    expect(sp).toMatch(/Spanish/);
    expect(sp).not.toMatch(WIDGET_LEAK);
    const rec = await ask(dentist, KB, 'Does anyone at reception speak Arabic?');
    expectClean(rec, 'reception arabic');
    expect(rec).toMatch(/Arabic/);
    expect(rec).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('named unlisted language: honest, never a widget yes', async () => {
    const r = await ask(dentist, KB, 'Does the dentist speak French?');
    expectClean(r, 'dentist french');
    expect(r).toMatch(/French/);
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/^Yes/i);
    expect(r).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('unlisted team languages: facet honest, no widget leak', async () => {
    const r = await ask(dentist, '[Services] Dental checkup USD 80.',
      'What languages does your team speak?');
    expectClean(r, 'unlisted team');
    expect(r).toMatch(/team|staff/i);
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('RU team asks bind the listed line / honest, no widget leak', async () => {
    const r = await ask(dentist, KB, 'aap ki team konsi languages bolti hai?');
    expectClean(r, 'ru team');
    expect(r).toMatch(/Spanish/);
    expect(r).not.toMatch(WIDGET_LEAK);
    const u = await ask(dentist, KB, 'staff ko Urdu aati hai kya?');
    expectClean(u, 'ru staff urdu');
    expect(u).toMatch(/Urdu/);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('sibling guard: another person/team spoken line never binds', async () => {
    const smith = await ask(dentist, KB, 'Does Dr Smith speak Mandarin?');
    expectClean(smith, 'dr smith');
    expect(smith).toMatch(HONEST);
    expect(smith).not.toMatch(/Dr Lee also speaks Mandarin/);
    expect(smith).not.toMatch(WIDGET_LEAK);
    const clinic = { companyName: 'CareGroup', businessType: 'clinic', domain: 'care.example' };
    const ckb = [
      '[Dental Team] Our dental team speaks English and Spanish.',
      '[Legal Team] Our legal team speaks English and German.',
    ].join('\n\n');
    const d = await ask(clinic, ckb, 'Does your dental team speak German?');
    expectClean(d, 'dental german sibling');
    expect(d).toMatch(HONEST);
    expect(d).not.toMatch(/legal team speaks/i);
    const l = await ask(clinic, ckb, 'Does your legal team speak German?');
    expectClean(l, 'legal german own');
    expect(l).toMatch(/German/);
    expect(l).not.toMatch(HONEST);
  }, 60000);

  it('compound: team languages + checkup price both answered, no widget half', async () => {
    const r = await ask(dentist, KB,
      'What languages does your team speak, and how much is a checkup?');
    expectClean(r, 'compound');
    expect(r).toMatch(/Spanish/);
    expect(r).toMatch(/80/);
    expect(r).not.toMatch(WIDGET_LEAK);
  }, 60000);

  it('controls: agent-subject capability and plain price untouched', async () => {
    const a = await ask(dentist, KB, 'What languages do you support?');
    expectClean(a, 'agent support');
    expect(a).toMatch(/26 languages/);
    const u = await ask(dentist, KB, 'Do you speak Urdu?');
    expectClean(u, 'agent urdu');
    expect(u).toMatch(/Urdu/);
    expect(u).toMatch(/supported/i);
    const rep = await ask(dentist, KB, 'Can you reply in Spanish?');
    expectClean(rep, 'agent reply spanish');
    expect(rep).toMatch(/Spanish/);
    expect(rep).toMatch(/supported/i);
    const p = await ask(dentist, KB, 'How much is a dental checkup?');
    expectClean(p, 'price control');
    expect(p).toMatch(/80/);
    expect(p).not.toMatch(WIDGET_LEAK);
  }, 60000);
});
