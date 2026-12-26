import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1832 (2026-12-26): care-METHOD attribute asks (machine
 * washable / tumble dry / iron / bleach / dry clean / dishwasher /
 * microwave) never entered the care facet — productCareReply's
 * gate only knew wash/washing/clean (word-boundary misses
 * "washable"), and the compound attribute facet knew only
 * "washable" as a spec word with a garbled label ("The dress
 * machine details is not listed"). Lone method asks fell through
 * to a price + order-push dump (tumble/iron: listed AND unlisted
 * both pure order push, question ignored), listed care in the
 * asked product's own Product: record was never quoted
 * ("Machine wash cold" vest), and unpublished dishwasher/
 * microwave got the generic canned decline. Typed care-method
 * facet: method vocabulary binds substance to the asked method
 * in the asked product's own record / generic care chunk;
 * unpublished method declines facet-named, never order push,
 * never invented safe/yes. Sibling product care never binds.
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
    tenantId: 'sup1832-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const fashion = { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' };
const fashionKb = '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.';
const fashionCareKb = '[Products] Product: Summer Dress\nPrice: EUR 79.95\nCare: Machine washable at 30 degrees. Do not tumble dry. Iron on low heat.';
const pet = { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' };
const petCareKb = '[Products] Product: Cooling Vest\nPrice: AUD 59.95\nMachine wash cold, hang to dry.';
const home = { companyName: 'HomeNest', businessType: 'home store', domain: 'homenest.example' };
const homeKb = '[Products] Product: Ceramic Dinner Set\nPrice: USD 120\nSet of 12 pieces. Free shipping.';
const homeCareKb = '[Products] Product: Ceramic Dinner Set\nPrice: USD 120\nDishwasher safe and microwave safe.';
const siblingKb = '[Products] Product: Summer Dress\nPrice: EUR 79.95\n[Products] Product: Silk Scarf\nPrice: EUR 39.95\nCare: Dry clean only, do not machine wash.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
  expect(text, q).not.toMatch(/machine details is/i);
}

describe('sup1832 care-method facet', () => {
  it('machine washable unpublished: facet-named honest, no order push/garble', async () => {
    const r = await ask(fashion, fashionKb, 'Is the dress machine washable?');
    expectClean(r, 'washable unlisted');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/machine wash/i);
    expect(r).not.toMatch(/\byes\b|machine washable hai/i);
  }, 60000);

  it('machine washable listed in own record: quoted, no order push', async () => {
    const r = await ask(fashion, fashionCareKb, 'Is the dress machine washable?');
    expectClean(r, 'washable listed');
    expect(r).toMatch(/machine washable at 30/i);
  }, 60000);

  it('listed "machine wash cold" substance answers washable ask (pet)', async () => {
    const r = await ask(pet, petCareKb, 'Is the cooling vest machine washable?');
    expectClean(r, 'vest washable');
    expect(r).toMatch(/machine wash cold/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('tumble dry + iron: unpublished honest facet-named, listed quoted', async () => {
    const t = await ask(fashion, fashionKb, 'Can I tumble dry the dress?');
    expectClean(t, 'tumble unlisted');
    expect(t).toMatch(HONEST);
    expect(t).toMatch(/tumble/i);
    const tl = await ask(fashion, fashionCareKb, 'Can I tumble dry the dress?');
    expectClean(tl, 'tumble listed');
    expect(tl).toMatch(/do not tumble dry/i);
    const i = await ask(fashion, fashionKb, 'Can I iron the dress?');
    expectClean(i, 'iron unlisted');
    expect(i).toMatch(HONEST);
    expect(i).toMatch(/iron/i);
    const il = await ask(fashion, fashionCareKb, 'Can I iron the dress?');
    expectClean(il, 'iron listed');
    expect(il).toMatch(/iron on low heat/i);
  }, 60000);

  it('dishwasher / microwave: unpublished facet-named not canned, listed quoted', async () => {
    const d = await ask(home, homeKb, 'Is the dinner set dishwasher safe?');
    expectClean(d, 'dishwasher unlisted');
    expect(d).toMatch(HONEST);
    expect(d).toMatch(/dishwasher/i);
    const dl = await ask(home, homeCareKb, 'Is the dinner set dishwasher safe?');
    expectClean(dl, 'dishwasher listed');
    expect(dl).toMatch(/dishwasher safe/i);
    const m = await ask(home, homeKb, 'Can I put the dinner set in the microwave?');
    expectClean(m, 'microwave unlisted');
    expect(m).toMatch(HONEST);
    expect(m).toMatch(/microwave/i);
    const ml = await ask(home, homeCareKb, 'Can I put the dinner set in the microwave?');
    expectClean(ml, 'microwave listed');
    expect(ml).toMatch(/microwave safe/i);
  }, 60000);

  it('bleach unpublished honest; dry-clean listed quoted', async () => {
    const b = await ask(fashion, fashionKb, 'Can I bleach the dress?');
    expectClean(b, 'bleach unlisted');
    expect(b).toMatch(HONEST);
    expect(b).toMatch(/bleach/i);
    const dc = await ask(fashion, siblingKb, 'Is the scarf dry clean only?');
    expectClean(dc, 'dry clean listed');
    expect(dc).toMatch(/dry clean only/i);
  }, 60000);

  it('sibling guard: scarf care never answers dress ask; scarf ask quotes own', async () => {
    const dress = await ask(fashion, siblingKb, 'Is the dress machine washable?');
    expectClean(dress, 'dress sibling');
    expect(dress).toMatch(HONEST);
    expect(dress).not.toMatch(/dry clean/i);
    const scarf = await ask(fashion, siblingKb, 'Is the scarf machine washable?');
    expectClean(scarf, 'scarf own');
    expect(scarf).toMatch(/do not machine wash|dry clean only/i);
  }, 60000);

  it('compound price + washable: both halves, no garble label', async () => {
    const r = await ask(fashion, fashionKb, 'How much is the dress and is it machine washable?');
    expectClean(r, 'compound unlisted');
    expect(r).toMatch(/79\.95/);
    expect(r).toMatch(/machine wash/i);
    expect(r).toMatch(HONEST);
    const rl = await ask(fashion, fashionCareKb, 'How much is the dress and is it machine washable?');
    expectClean(rl, 'compound listed');
    expect(rl).toMatch(/79\.95/);
    expect(rl).toMatch(/machine washable at 30/i);
  }, 60000);

  it('RU parity: machine dhona + istri honest, no order push', async () => {
    const r = await ask(fashion, fashionKb, 'dress machine mein dho sakte hain?');
    expectClean(r, 'ru machine');
    expect(r).toMatch(HONEST);
    const i = await ask(fashion, fashionKb, 'dress par istri kar sakte hain?');
    expectClean(i, 'ru istri');
    expect(i).toMatch(HONEST);
    expect(i).toMatch(/istri|iron/i);
  }, 60000);

  it('controls: wash how-to, price, generic care chunk unchanged', async () => {
    const w = await ask(fashion, fashionKb, 'How do I wash the dress?');
    expect(w).toMatch(HONEST);
    expect(w).not.toMatch(ORDER_PUSH);
    const p = await ask(fashion, fashionKb, 'How much is the summer dress?');
    expect(p).toMatch(/79\.95/);
    const kurtaKb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\n[Care] Machine wash cold, do not bleach. Hand wash recommended for embroidered kurtas.';
    const k = await ask({ companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' },
      kurtaKb, 'kurta ko washing machine mein dho sakta hun? care instructions?');
    expect(k).toMatch(/Machine wash cold/);
  }, 60000);
});
