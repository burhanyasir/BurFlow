import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1853a (2026-12-26): voltage / RU-EMI canned-parity defect
 * (vertical1553 skipped assertion). Two typed facet gaps, proved
 * generic across verticals/currencies before fixing:
 *  - Voltage was not in the spec-attribute vocabulary and the
 *    power handler's line regex missed "voltage"/"220-240V", so a
 *    LISTED voltage false-declined named and generic-canned bare,
 *    EN + RU (electronics USD; appliance GBP below).
 *  - The EMI acronym was in no installment vocabulary (only
 *    instalment/qist words), so "EMI par milega?" generic-canned
 *    RU, garbled EN, and a named-product EMI ask order-push dumped
 *    even when EMI was listed (furniture GBP, fashion EUR).
 * Fix: voltage joins the typed spec facet (substance binds the
 * asked product's own record, sibling never binds, unpublished =
 * facet-named honest EN+RU); EMI joins the typed installment
 * facet everywhere instalment/qist already lived.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi|isn't listed|not in the listed/i;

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
    tenantId: 'brain1853a-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const elec = { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' };
const elecNoV = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days.';
const elecV = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nInput voltage 220-240V, AU plug. Bluetooth 5.3.\n[Products] Product: Travel Speaker\nPrice: USD 49.95\nInput voltage 110V only.';
const appliance = { companyName: 'HomeKit', businessType: 'appliance store' };
const applianceKb = '[Products] Product: Electric Kettle\nPrice: GBP 39.95\nRated voltage 230V, 3000W rapid boil.';
const furn = { companyName: 'Casa Living', businessType: 'furniture store' };
const furnNoEmi = '[Products] Product: Oak Sofa\nPrice: GBP 899\nSolid oak frame. Delivery within 7 days.';
const furnEmi = '[Products] Product: Oak Sofa\nPrice: GBP 899\nEMI available: pay in 12 monthly instalments of GBP 74.92 with no interest.';
const fashion = { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' };
const fashionKb = '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Returns within 30 days.';

describe('voltage: listed quoted bound to asked product, unpublished facet-named', () => {
  it('unpublished voltage declines facet-named EN + RU, zero invented/canned', async () => {
    const en = await ask(elec, elecNoV, 'What voltage do they support?');
    expect(en).toMatch(HONEST); expect(en).toMatch(/voltage/i);
    expect(en).not.toMatch(CANNED);
    expect(en).not.toMatch(/\b(110|220|230|240)\s*v\b/i);
    const ru = await ask(elec, elecNoV, 'voltage kitna hai?');
    expect(ru).toMatch(HONEST); expect(ru).toMatch(/voltage/i);
    expect(ru).not.toMatch(CANNED);
    expect(ru).not.toMatch(/\b(110|220|230|240)\s*v\b/i);
  }, 60000);

  it('listed voltage answered named EN + RU, sibling never binds', async () => {
    const en = await ask(elec, elecV, 'What voltage do the wireless headphones support?');
    expect(en).toMatch(/220-240V/); expect(en).not.toMatch(/110V/);
    expect(en).not.toMatch(/not listed/i);
    const ru = await ask(elec, elecV, 'travel speaker ka voltage kitna hai?');
    expect(ru).toMatch(/110V/); expect(ru).not.toMatch(/220/);
    const bare = await ask(appliance, applianceKb, 'What voltage does it run on?');
    expect(bare).toMatch(/230V/); expect(bare).not.toMatch(CANNED);
  }, 60000);

  it('unseen paraphrase + compound price/voltage both halves land', async () => {
    const para = await ask(elec, elecV, 'headphones kis voltage par chalte hain?');
    expect(para).toMatch(/220-240V/); expect(para).not.toMatch(/110V/);
    const comp = await ask(elec, elecV, 'headphones ki price aur voltage batao');
    expect(comp).toMatch(/89\.95/); expect(comp).toMatch(/220-240V/);
    expect(comp).not.toMatch(CANNED);
  }, 60000);
});

describe('EMI: acronym parity with instalment/qist, EN + RU', () => {
  it('unpublished EMI declines facet-named EN + RU, no canned/order-push', async () => {
    const ru = await ask(elec, elecNoV, 'EMI par milega?');
    expect(ru).toMatch(HONEST); expect(ru).toMatch(/installment|instalment|emi|qist/i);
    expect(ru).not.toMatch(CANNED);
    const en = await ask(furn, furnNoEmi, 'Can I buy the sofa on EMI?');
    expect(en).toMatch(HONEST); expect(en).toMatch(/installment|instalment|emi/i);
    expect(en).not.toMatch(/share your email|complete the order/i);
    const ruF = await ask(fashion, fashionKb, 'dress EMI par mil sakti hai?');
    expect(ruF).toMatch(HONEST); expect(ruF).not.toMatch(CANNED);
  }, 60000);

  it('listed EMI quoted EN + RU, no invented figure, no order dump', async () => {
    const en = await ask(furn, furnEmi, 'Can I buy the sofa on EMI?');
    expect(en).toMatch(/74\.92/); expect(en).toMatch(/12/);
    expect(en).not.toMatch(/share your email|complete the order/i);
    const ru = await ask(furn, furnEmi, 'sofa EMI par milega?');
    expect(ru).toMatch(/74\.92/);
    expect(ru).not.toMatch(CANNED);
  }, 60000);

  it('neighbours intact: qist word, instalment word, price ask', async () => {
    const qist = await ask(fashion, fashionKb, 'kya dress qiston par mil sakti hai?');
    expect(qist).toMatch(HONEST); expect(qist).not.toMatch(CANNED);
    const inst = await ask(fashion, fashionKb, 'Do you offer EMI instalments?');
    expect(inst).toMatch(HONEST);
    expect(inst).not.toMatch(/\byes\b|available hai|mil jayegi/i);
    const price = await ask(elec, elecV, 'How much are the wireless headphones?');
    expect(price).toMatch(/89\.95/);
  }, 60000);
});
