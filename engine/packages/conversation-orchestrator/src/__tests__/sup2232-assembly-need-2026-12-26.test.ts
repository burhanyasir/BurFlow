import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup2232 (2026-12-26): assembly-NEED vs assembly-CHARGE
 * confusion (sup2032 probe candidate; allergen-contains was
 * already fixed in brain2053). "Does the oak table need
 * assembly?" unlisted shipped an order push + "assembly charge
 * is not listed"; listed in its own record ("Assembly
 * required.") shipped an absent-offering decline + charge
 * honest; beside a GBP 49 assembly service it quoted the
 * charge and dropped the need fact; a sibling chair's
 * assembly line bound to the table; "come assembled?" and RU
 * "khud jorna parega?" dropped to price/order-push. The charge
 * ask itself ("how much is assembly for the oak table?")
 * answered the table price only. One typed facet class:
 * need asks bind the asked record's own need/pre-assembled
 * line (sibling/service-charge lines never bind), unpublished
 * need declines facet-named; charge asks quote the listed
 * service charge or decline charge-named — never the product
 * price, never an order push.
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
    tenantId: 'sup2232-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const furn = { companyName: 'OakHome', businessType: 'furniture store', domain: 'oak.example' };
const plain = '[Products] Product: Oak Table\nPrice: GBP 299\nSolid oak, seats six. Free delivery.';
const need = '[Products] Product: Oak Table\nPrice: GBP 299\nAssembly required. Allen key and instructions included.';
const pre = '[Products] Product: Oak Table\nPrice: GBP 299\nArrives fully assembled, no assembly needed.';
const both = '[Products] Product: Oak Table\nPrice: GBP 299\nAssembly required. Allen key included.\n[Policy] Assembly service is available for GBP 49 per item.';
const sibling = '[Products] Product: Oak Table\nPrice: GBP 299\n[Products] Product: Pine Chair\nPrice: GBP 79\nAssembly required for the pine chair.';

function expectClean(text: string, q: string) {
  expect(text, q).not.toMatch(CANNED);
  expect(text, q).not.toMatch(ORDER_PUSH);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup2232 assembly-need vs charge facet', () => {
  it('need unlisted: facet-named honest, no order push, no charge facet', async () => {
    const r = await ask(furn, plain, 'Does the oak table need assembly?');
    expectClean(r, 'need unlisted');
    expect(r).toMatch(HONEST);
    expect(r).toMatch(/assembly/i);
    expect(r).not.toMatch(/assembly charge/i);
  }, 60000);

  it('need listed in own record: quoted, no absent decline', async () => {
    const r = await ask(furn, need, 'Does the oak table need assembly?');
    expectClean(r, 'need listed');
    expect(r).toMatch(/assembly required/i);
    expect(r).not.toMatch(HONEST);
    expect(r).not.toMatch(/not listed here\. The items/i);
  }, 60000);

  it('come-assembled shape binds pre-assembled line; unlisted honest', async () => {
    const l = await ask(furn, pre, 'Does the oak table come assembled?');
    expectClean(l, 'pre listed');
    expect(l).toMatch(/fully assembled|no assembly needed/i);
    const u = await ask(furn, plain, 'Does the oak table come assembled?');
    expectClean(u, 'pre unlisted');
    expect(u).toMatch(HONEST);
  }, 60000);

  it('need beside priced service: need fact wins, charge not quoted as need', async () => {
    const r = await ask(furn, both, 'Does the oak table need assembly?');
    expectClean(r, 'both need');
    expect(r).toMatch(/assembly required/i);
    expect(r).not.toMatch(/49/);
  }, 60000);

  it('charge ask quotes service charge, never product price alone; unlisted charge honest', async () => {
    const l = await ask(furn, both, 'How much is assembly for the oak table?');
    expectClean(l, 'charge listed');
    expect(l).toMatch(/49/);
    const u = await ask(furn, need, 'How much is assembly for the oak table?');
    expectClean(u, 'charge unlisted');
    expect(u).toMatch(/assembly charge/i);
    expect(u).toMatch(HONEST);
  }, 60000);

  it('sibling guard: chair assembly line never answers table ask; chair ask quotes own', async () => {
    const t = await ask(furn, sibling, 'Does the oak table need assembly?');
    expectClean(t, 'table sibling');
    expect(t).toMatch(HONEST);
    expect(t).not.toMatch(/pine chair/i);
    const c = await ask(furn, sibling, 'Does the pine chair need assembly?');
    expectClean(c, 'chair own');
    expect(c).toMatch(/assembly required/i);
  }, 60000);

  it('RU parity: khud jorna parega + assembly karni paregi listed/unlisted', async () => {
    const l = await ask(furn, need, 'kya oak table ko khud jorna parega?');
    expectClean(l, 'ru listed');
    expect(l).toMatch(/assembly required/i);
    const u = await ask(furn, plain, 'oak table ki assembly karni paregi kya?');
    expectClean(u, 'ru unlisted');
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/assembly charge/i);
  }, 60000);

  it('compound price + need: both halves, no charge honest', async () => {
    const l = await ask(furn, need, 'How much is the oak table and does it need assembly?');
    expectClean(l, 'compound listed');
    expect(l).toMatch(/299/);
    expect(l).toMatch(/assembly required/i);
    const u = await ask(furn, plain, 'How much is the oak table and does it need assembly?');
    expectClean(u, 'compound unlisted');
    expect(u).toMatch(/299/);
    expect(u).toMatch(HONEST);
    expect(u).not.toMatch(/assembly charge/i);
  }, 60000);

  it('controls: offer-assembly chip, negated assembly, plain price unchanged', async () => {
    const o = await ask(furn, both, 'Do you offer assembly?');
    expectClean(o, 'offer');
    expect(o).toMatch(/49/);
    const n = await ask(furn, both, 'assembly nahi chahiye, sirf oak table ki price batao');
    expect(n).toMatch(/299/);
    expect(n).not.toMatch(/assembly required|49/);
    const p = await ask(furn, plain, 'How much is the oak table?');
    expect(p).toMatch(/299/);
  }, 60000);
});
