import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Fix0153 (2026-12-27): water-protection facet record binding.
 * Probe on base b21f097e: the brain46 waterproof block only
 * quoted a KB line when that same sentence repeated a bound
 * title term, and only matched the word "waterproof". Spec
 * lines live under their product record without repeating the
 * name, so "Fully waterproof, IPX8 rated." and "Waterproof
 * shell with sealed seams." both answered a false "whether it
 * is waterproof is not listed", and weaker listed protection
 * ("IPX5 water resistant", "Water-repellent finish") was
 * invisible to a waterproof ask. One typed facet class: a
 * water-protection ask (waterproof / water-resistant /
 * water-repellent / IP rating, EN+RU) binds the asked
 * record's own water-protection line verbatim; resistant /
 * repellent is quoted as listed and never upgraded to
 * waterproof; a sibling product's line never binds (brain46
 * guard kept); unpublished protection declines facet-named.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi/i;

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
    tenantId: 'fix0153-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const elec = { companyName: 'VoltShop', businessType: 'electronics store', domain: 'volt.example' };
const fashion = { companyName: 'StyleCo', businessType: 'fashion store', domain: 'style.example' };
const pet = { companyName: 'PawStore', businessType: 'pet store', domain: 'paw.example' };

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('fix0153 water-protection facet', () => {
  it('listed waterproof spec line under its record: quoted, no false honest', async () => {
    const r = await ask(elec,
      '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nFully waterproof, IPX8 rated.',
      'Are the sonic headphones waterproof?');
    expectClean(r, 'fully waterproof');
    expect(r).toMatch(/fully waterproof, IPX8/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('listed waterproof shell (fashion): quoted, no false honest', async () => {
    const r = await ask(fashion,
      '[Rain Jacket] Product: Rain Jacket\nPrice: EUR 89\nWaterproof shell with sealed seams.',
      'Is the rain jacket waterproof?');
    expectClean(r, 'waterproof shell');
    expect(r).toMatch(/waterproof shell with sealed seams/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('IPX5 water-resistant listed: quoted as resistant, never upgraded to waterproof', async () => {
    const r = await ask(elec,
      '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nIPX5 water resistant.',
      'Are the sonic headphones waterproof?');
    expectClean(r, 'ipx5 resistant');
    expect(r).toMatch(/IPX5 water resistant/i);
    expect(r).toMatch(/not (?:listed as |the same as |as )?waterproof|water-resistant is not/i);
    expect(r).not.toMatch(/yes[^.]*waterproof|is waterproof\b(?!\s*(?:is )?not)/i);
  }, 60000);

  it('water-repellent listed: quoted as repellent, never upgraded', async () => {
    const r = await ask(fashion,
      '[Rain Jacket] Product: Rain Jacket\nPrice: EUR 89\nWater-repellent finish.',
      'Is the rain jacket waterproof?');
    expectClean(r, 'repellent');
    expect(r).toMatch(/water-repellent finish/i);
    expect(r).toMatch(/not (?:listed as |the same as |as )?waterproof|water-repellent is not/i);
  }, 60000);

  it('RU waterproof ask binds resistant line with careful wording', async () => {
    const r = await ask(elec,
      '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nIPX5 water resistant.',
      'kia yeh headphones waterproof hain?');
    expectClean(r, 'ru resistant');
    expect(r).toMatch(/IPX5 water resistant/i);
    expect(r).not.toMatch(/waterproof honay ki tafseel yahan listed nahi/i);
  }, 60000);

  it('sibling guard: another product waterproof line never binds to asked product', async () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSoak in water, wring out, wear.',
      '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nFully waterproof seat cover.',
    ].join('\n\n');
    const r = await ask(pet, kb, 'Is the dog cooling vest waterproof?');
    expectClean(r, 'sibling');
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/fully waterproof seat cover/i);
    const h = await ask(pet, kb, 'Is the dog car hammock waterproof?');
    expectClean(h, 'sibling own');
    expect(h).toMatch(/fully waterproof seat cover/i);
    expect(h).not.toMatch(HONEST);
  }, 60000);

  it('unlisted: facet-named honest, price still bound', async () => {
    const r = await ask(elec,
      '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nBluetooth 5.3, 40 hours playback.',
      'Are the sonic headphones waterproof?');
    expectClean(r, 'unlisted');
    expect(r).toMatch(/waterproof/i);
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/129/);
  }, 60000);

  it('negation listed: not-waterproof line quoted verbatim, no yes claim', async () => {
    const r = await ask(elec,
      '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nNot waterproof. Keep away from water.',
      'Are the sonic headphones waterproof?');
    expectClean(r, 'not waterproof');
    expect(r).toMatch(/not waterproof/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('water-resistant ask binds resistant line; IP-rating ask binds IP line', async () => {
    const kb = '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nIPX5 water resistant.';
    const r = await ask(elec, kb, 'Are the sonic headphones water resistant?');
    expectClean(r, 'resistant ask');
    expect(r).toMatch(/IPX5 water resistant/i);
    expect(r).not.toMatch(HONEST);
    const ip = await ask(elec, kb, 'What is the IP rating of the sonic headphones?');
    expectClean(ip, 'ip ask');
    expect(ip).toMatch(/IPX5/i);
    expect(ip).not.toMatch(HONEST);
  }, 60000);

  it('controls: plain price untouched, swimming safety not upgraded', async () => {
    const kb = '[Sonic Headphones] Product: Sonic Headphones\nPrice: GBP 129\nIPX5 water resistant.';
    const p = await ask(elec, kb, 'What is the price of the sonic headphones?');
    expect(p).toMatch(/129/);
    expect(p).not.toMatch(/IPX5|water resistant/i);
    const s = await ask(pet,
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSoak in water, wring out, wear.',
      'Can my dog swim while wearing the cooling vest?');
    expectClean(s, 'swim control');
    expect(s).toMatch(/swimming/i);
    expect(s).toMatch(/cannot confirm|not listed/i);
  }, 60000);
});
