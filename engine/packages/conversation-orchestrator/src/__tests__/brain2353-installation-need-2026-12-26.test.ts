import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain2353 (2026-12-26): installation-NEED vs installation-
 * CHARGE confusion (sup2232 named next candidate; assembly
 * ca3bc753 already fixed, not repeated). "Does the wall
 * heater need installation?" / "is installation required /
 * included?" / "how much is installation for X?" must be
 * separate typed facets: need binds the asked record's own
 * installation-required / no-installation line (sibling and
 * priced-service lines never bind), unpublished need declines
 * facet-named EN+RU; charge/included quotes the listed
 * installation service charge or included line, else declines
 * installation-charge-named — never the product price, never
 * an assembly service charge, never an order push / canned.
 * Offer-installation chip, negated installation and plain
 * price keep their flows.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const ORDER_PUSH = /search for the|complete the order|order link|share your email or phone/i;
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
    tenantId: 'brain2353-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const shop = { companyName: 'HeatHome', businessType: 'electronics store', domain: 'heat.example' };
const plain = '[Products] Product: Wall Heater\nPrice: GBP 899\n2kW ceramic element. Free delivery.';
const need = '[Products] Product: Wall Heater\nPrice: GBP 899\nProfessional installation required. Bracket and fixings included.';
const noNeed = '[Products] Product: Wall Heater\nPrice: GBP 899\nNo installation needed — plug in and use.';
const included = '[Products] Product: Wall Heater\nPrice: GBP 899\nInstallation is included in the price.';
const both = '[Products] Product: Wall Heater\nPrice: GBP 899\nProfessional installation required. Bracket included.\n[Policy] Installation service is available for GBP 79 per item.';
const assemblyOnly = '[Products] Product: Wall Heater\nPrice: GBP 899\nProfessional installation required.\n[Policy] Assembly service is available for GBP 49 per item.';
const sibling = '[Products] Product: Wall Heater\nPrice: GBP 899\n[Products] Product: Ceiling Fan\nPrice: GBP 199\nProfessional installation required for the ceiling fan.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('brain2353 installation-need vs charge facet', () => {
  it('need unlisted: facet-named honest, no order push, no charge facet', async () => {
    const r = await ask(shop, plain, 'Does the wall heater need installation?');
    expectClean(r, 'need unlisted');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/installation/i);
    expect(r).not.toMatch(/installation charge|assembly/i);
  }, 60000);

  it('need listed in own record: quoted; required + no-installation shapes', async () => {
    const r = await ask(shop, need, 'Does the wall heater need installation?');
    expectClean(r, 'need listed');
    expect(r).toMatch(/installation required/i);
    expect(r).not.toMatch(HONEST);
    const q = await ask(shop, need, 'Is installation required for the wall heater?');
    expectClean(q, 'required listed');
    expect(q).toMatch(/installation required/i);
    const n = await ask(shop, noNeed, 'Does the wall heater need installation?');
    expectClean(n, 'no-need listed');
    expect(n).toMatch(/no installation needed/i);
    const u = await ask(shop, plain, 'Is installation required for the wall heater?');
    expectClean(u, 'required unlisted');
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/charge/i);
  }, 60000);

  it('included ask binds included line; unlisted included is charge-honest', async () => {
    const l = await ask(shop, included, 'Is installation included for the wall heater?');
    expectClean(l, 'included listed');
    expect(l).toMatch(/installation is included/i);
    const u = await ask(shop, need, 'Is installation included for the wall heater?');
    expectClean(u, 'included unlisted');
    expect(u).toMatch(/installation/i);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/899|assembly/i);
  }, 60000);

  it('need beside priced service: need fact wins, charge not quoted as need', async () => {
    const r = await ask(shop, both, 'Does the wall heater need installation?');
    expectClean(r, 'both need');
    expect(r).toMatch(/installation required/i);
    expect(r).not.toMatch(/79/);
  }, 60000);

  it('charge ask quotes installation charge, never product price; unlisted charge honest', async () => {
    const l = await ask(shop, both, 'How much is installation for the wall heater?');
    expectClean(l, 'charge listed');
    expect(l).toMatch(/79/);
    expect(l).not.toMatch(/assembly charge/i);
    const u = await ask(shop, need, 'How much is installation for the wall heater?');
    expectClean(u, 'charge unlisted');
    expect(u).toMatch(/installation charge/i);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/899|assembly/i);
  }, 60000);

  it('cross-service guard: assembly charge never answers installation ask and vice versa', async () => {
    const r = await ask(shop, assemblyOnly, 'How much is installation for the wall heater?');
    expectClean(r, 'install vs assembly service');
    expect(r).toMatch(/installation charge/i);
    expect(r).toMatch(HONEST);
    expect(r).not.toMatch(/49/);
    const a = await ask(shop, both, 'How much is assembly for the wall heater?');
    expectClean(a, 'assembly vs install service');
    expect(a).toMatch(/assembly charge/i);
    expect(a).toMatch(HONEST);
    expect(a).not.toMatch(/79/);
  }, 60000);

  it('sibling guard: fan installation line never answers heater ask; fan ask quotes own', async () => {
    const t = await ask(shop, sibling, 'Does the wall heater need installation?');
    expectClean(t, 'heater sibling');
    expect(t).toMatch(HONEST);
    expect(t).not.toMatch(/ceiling fan/i);
    const c = await ask(shop, sibling, 'Does the ceiling fan need installation?');
    expectClean(c, 'fan own');
    expect(c).toMatch(/installation required/i);
  }, 60000);

  it('RU parity: installation karni paregi / lagana parega + charge kharcha listed/unlisted', async () => {
    const l = await ask(shop, need, 'kya wall heater ki installation karni paregi?');
    expectClean(l, 'ru listed');
    expect(l).toMatch(/installation required/i);
    const u = await ask(shop, plain, 'wall heater ko lagana parega kya, installation chahiye hogi?');
    expectClean(u, 'ru unlisted');
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/charge/i);
    const c = await ask(shop, both, 'wall heater ki installation ka kharcha kitna hai?');
    expectClean(c, 'ru charge listed');
    expect(c).toMatch(/79/);
    const cu = await ask(shop, need, 'installation ke kitne paise lagenge wall heater ke liye?');
    expectClean(cu, 'ru charge unlisted');
    expect(cu).toMatch(/installation charge/i);
    expect(cu).toMatch(HONEST);
  }, 60000);

  it('compound price + need: both halves, no charge honest', async () => {
    const l = await ask(shop, need, 'How much is the wall heater and does it need installation?');
    expectClean(l, 'compound listed');
    expect(l).toMatch(/899/);
    expect(l).toMatch(/installation required/i);
    const u = await ask(shop, plain, 'How much is the wall heater and does it need installation?');
    expectClean(u, 'compound unlisted');
    expect(u).toMatch(/899/);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/installation charge|assembly/i);
  }, 60000);

  it('compound price + charge and need + charge: every half kept', async () => {
    const pc = await ask(shop, both, 'How much is the wall heater and how much is installation?');
    expectClean(pc, 'price+charge');
    expect(pc).toMatch(/899/);
    expect(pc).toMatch(/79/);
    const nc = await ask(shop, both, 'Does the wall heater need installation and how much is installation?');
    expectClean(nc, 'need+charge');
    expect(nc).toMatch(/installation required/i);
    expect(nc).toMatch(/79/);
  }, 60000);

  it('controls: offer-installation chip, negated installation, plain price unchanged', async () => {
    const o = await ask(shop, both, 'Do you offer installation?');
    expectClean(o, 'offer');
    expect(o).toMatch(/79/);
    const n = await ask(shop, both, 'installation nahi chahiye, sirf wall heater ki price batao');
    expect(n).toMatch(/899/);
    expect(n).not.toMatch(/installation required|79/);
    const p = await ask(shop, plain, 'How much is the wall heater?');
    expect(p).toMatch(/899/);
  }, 60000);
});
