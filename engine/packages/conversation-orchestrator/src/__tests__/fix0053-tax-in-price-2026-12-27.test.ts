import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Fix0053 (2026-12-27): tax-in-price facet, both directions.
 * Probe on base c15d88a2: the tax facet only bound KB lines
 * shaped "<tax> ... included/added" and only fired on asks
 * containing included/shamil/extra/price words, so the most
 * common published shapes fell through to a false honest:
 * "All prices include VAT", "Prices are inclusive of VAT at
 * 20%", "Prices shown are plus VAT" and "Price includes GST"
 * all answered "whether GST/tax is included ... is not
 * listed" beside the listed line; "Do prices include VAT?"
 * never reached the tax facet (generic included-or-extra
 * honest, listed and unlisted alike); "All prices exclude
 * VAT. VAT is added at checkout" quoted only the second
 * sentence and appended a bogus "What is included in Sonic
 * Headphones | Price: ..." contents honest. One typed facet
 * class: tax-in-price asks (include/exclude/plus/on-top/
 * shamil/alag paraphrases EN+RU) bind the tenant's own
 * tax-in-price line in either word order, unpublished tax
 * status declines tax-named, and the generic included-vs-
 * extra / contents completers never re-ask a tax question
 * the tax facet already owns. Tax-filing service-scope asks
 * and plain-price asks keep their own flows.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const GENERIC_INCLUDED = /whether this is included in the price\/package|what is included in [^?]*is not listed/i;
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
    tenantId: 'fix0053-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const elec = { companyName: 'VoltShop', businessType: 'electronics store', domain: 'volt.example' };
const furn = { companyName: 'OakHome', businessType: 'furniture store', domain: 'oak.example' };
const acct = { companyName: 'LedgerCo', businessType: 'accounting firm', domain: 'ledger.example' };
const includeVat = '[Products] Product: Sonic Headphones\nPrice: GBP 129\n[Policy] All prices include VAT.';
const plain = '[Products] Product: Sonic Headphones\nPrice: GBP 129\nBluetooth 5.3, 40 hours playback.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(GENERIC_INCLUDED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('fix0053 tax-in-price facet', () => {
  it('include-VAT listed: quoted, no false not-listed', async () => {
    const r = await ask(elec, includeVat, 'Is VAT included in the price of the sonic headphones?');
    expectClean(r, 'include listed');
    expect(r).toMatch(/include VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('"do prices include VAT" reaches the tax facet, listed', async () => {
    const r = await ask(elec, includeVat, 'Do prices include VAT?');
    expectClean(r, 'do prices include');
    expect(r).toMatch(/include VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('RU shamil ask binds include-VAT line', async () => {
    const r = await ask(elec, includeVat, 'sonic headphones ki price mein VAT shamil hai kya?');
    expectClean(r, 'ru shamil');
    expect(r).toMatch(/include VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('inclusive-of-VAT rate line quoted with its rate', async () => {
    const r = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: GBP 129\n[Policy] Prices are inclusive of VAT at 20%.',
      'Is VAT included in the price?');
    expectClean(r, 'inclusive of');
    expect(r).toMatch(/inclusive of VAT at 20%/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('exclude-VAT listed: exclude line quoted, no bogus contents appendage', async () => {
    const r = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: GBP 129\n[Policy] All prices exclude VAT. VAT is added at checkout.',
      'Is VAT included in the price of the sonic headphones?');
    expectClean(r, 'exclude listed');
    expect(r).toMatch(/exclude VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('plus-VAT listed (furniture): quoted, no false not-listed', async () => {
    const r = await ask(furn,
      '[Products] Product: Oak Table\nPrice: GBP 299\n[Policy] Prices shown are plus VAT.',
      'Is VAT included in the oak table price?');
    expectClean(r, 'plus vat');
    expect(r).toMatch(/plus VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('price-includes-GST listed: quoted; on-top ask binds added line', async () => {
    const g = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: AUD 199\n[Policy] Price includes GST.',
      'Is GST included in the price of the sonic headphones?');
    expectClean(g, 'includes gst');
    expect(g).toMatch(/includes GST/i);
    expect(g).not.toMatch(HONEST);
    const t = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: GBP 129\n[Policy] VAT is added at checkout.',
      'Do I have to pay VAT on top of the price?');
    expectClean(t, 'on top');
    expect(t).toMatch(/added at checkout/i);
  }, 60000);

  it('unlisted: tax-named honest for include paraphrase, never generic', async () => {
    const r = await ask(elec, plain, 'Do prices include VAT?');
    expectClean(r, 'unlisted include');
    expect(r).toMatch(/GST\/tax|VAT/i);
    expect(r).toMatch(HONEST);
    const e = await ask(elec, plain, 'Is tax extra on top of the sonic headphones price?');
    expectClean(e, 'unlisted extra');
    expect(e).toMatch(HONEST);
  }, 60000);

  it('compound price+VAT keeps both halves, no false honest', async () => {
    const r = await ask(elec, includeVat,
      'What is the price of the sonic headphones and is VAT included?');
    expectClean(r, 'compound');
    expect(r).toMatch(/129/);
    expect(r).toMatch(/include VAT/i);
    expect(r).not.toMatch(HONEST);
  }, 60000);

  it('controls: tax-filing service scope, plain price, already-working shape', async () => {
    const f = await ask(acct,
      '[Services] Service: Tax Filing\nPrice: USD 199\nWe file company tax returns.',
      'Do you also do tax filing for companies?');
    expect(f).toMatch(/tax filing|tax returns/i);
    expect(f).not.toMatch(/whether GST\/tax is included/i);
    const p = await ask(elec, includeVat, 'What is the price of the sonic headphones?');
    expect(p).toMatch(/129/);
    expect(p).not.toMatch(/VAT/i);
    const w = await ask(elec,
      '[Products] Product: Sonic Headphones\nPrice: GBP 129\n[Policy] VAT is included in all prices.',
      'Is VAT included in the price of the sonic headphones?');
    expectClean(w, 'vat included shape');
    expect(w).toMatch(/VAT is included/i);
    expect(w).not.toMatch(HONEST);
  }, 60000);
});
