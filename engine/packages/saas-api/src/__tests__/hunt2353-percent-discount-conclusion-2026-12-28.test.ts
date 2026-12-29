import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2353 brain (2026-12-28): percent-off discount
 * conclusion derivation, residual from hunt2153/2253
 * (minimum / free-returns / free-shipping conclusions
 * derived from the named item's listed price). The same
 * class was not done for a listed percent discount, and
 * worse: "after the 25% discount?" read the percent as a
 * quantity ("25 singles come to $2000", bulk decline),
 * a threshold discount ("10% off orders over $100") drew
 * the same bulk misread for a single item and for a
 * qualifying basket, a stated-student ask quoted the
 * full price with no derivation, and the Roman-Urdu
 * discount ask was answered with the shipping charge.
 * Class-level, typed records only: percent record
 * (storewide / order-threshold / named group) + named
 * priced record(s), "over" strict / "at least"
 * inclusive, "up to X%" and already-applied prices
 * never derived, no listed record = no invented cut.
 */
async function seed(content: string, tenant = 't1', name = 'TrailShop') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages: [{ title: 'Shop', sourceUrl: 'https://shop.example/', content }] });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: { companyName: 'TrailShop', businessType: 'ecommerce', industry: 'Retail' } } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt2353 percent-discount conclusions', () => {
  it('storewide percent derives the pay amount (EN + RU, percent is not a quantity)', async () => {
    const p = await seed('Trail Jacket $80. Canvas Cap $45. Sale now on: 25% off everything. Shipping charge is $9. Delivery takes 3-5 business days.');
    const en = await ask(p, 'How much will I pay for the Trail Jacket after the 25% discount?');
    expect(en).toMatch(/25%/);
    expect(en).toMatch(/\$60/);
    expect(en).not.toMatch(/singles come to|\$2000|bulk\/wholesale/i);
    expect(en).not.toMatch(NO_BAD);
    const ru = await ask(p, 'Trail Jacket discount ke baad kitne ki paregi?');
    expect(ru).toMatch(/\$60/);
    expect(ru).toMatch(/discount ke baad|25%/i);
    expect(ru).not.toMatch(NO_BAD);
    const two = await ask(p, 'How much will I pay for 2 Canvas Caps after the discount?');
    expect(two).toMatch(/\$67\.50/);
    expect(two).not.toMatch(NO_BAD);
  });

  it('threshold percent concludes qualify / not-qualify from the named basket', async () => {
    const p = await seed('Trail Jacket $80. Canvas Cap $45. Wool Scarf $35. Get 10% off orders over $100. Shipping charge is $9.', 't2');
    const miss = await ask(p, 'If I buy the Trail Jacket, do I get the 10% discount?', 't2');
    expect(miss).toMatch(/\$80/);
    expect(miss).toMatch(/does not (qualify|meet|cross)|below|not.*over the \$100/i);
    expect(miss).not.toMatch(/\$72\b|singles come to|bulk\/wholesale/i);
    expect(miss).not.toMatch(NO_BAD);
    const hit = await ask(p, 'If I buy the Trail Jacket and the Wool Scarf, do I get the 10% discount? How much would I pay?', 't2');
    expect(hit).toMatch(/\$115/);
    expect(hit).toMatch(/\$103\.50/);
    expect(hit).not.toMatch(/singles come to|bulk\/wholesale/i);
    expect(hit).not.toMatch(NO_BAD);
  });

  it('named-group percent derives only when the visitor states the group', async () => {
    const p = await seed('Trail Jacket $80. Canvas Cap $45. Students get 10% off with a valid student card. Shipping charge is $9.', 't3');
    const student = await ask(p, 'I am a student. How much will I pay for the Trail Jacket?', 't3');
    expect(student).toMatch(/10%/);
    expect(student).toMatch(/\$72\b/);
    expect(student).not.toMatch(NO_BAD);
    const plain = await ask(p, 'How much is the Trail Jacket?', 't3');
    expect(plain).toMatch(/\$80/);
    expect(plain).not.toMatch(/\$72\b/);
    expect(plain).not.toMatch(NO_BAD);
  });

  it('equality: "over $75" excludes a $75 basket, "at least $75" includes it', async () => {
    const over = await seed('Denim Jacket $75. Get 10% off orders over $75. Shipping charge is $9.', 't4');
    const a = await ask(over, 'If I buy the Denim Jacket, do I get the 10% discount?', 't4');
    expect(a).toMatch(/does not|not.*qualify|does not exceed/i);
    expect(a).not.toMatch(/\$67\.50/);
    const atLeast = await seed('Denim Jacket $75. Get 10% off orders of at least $75. Shipping charge is $9.', 't5');
    const b = await ask(atLeast, 'If I buy the Denim Jacket, do I get the 10% discount?', 't5');
    expect(b).toMatch(/\$67\.50/);
    expect(b).not.toMatch(NO_BAD);
  });

  it('guards: no record, "up to", already-applied and unknown item invent no cut', async () => {
    const none = await seed('Trail Jacket $80. Shipping charge is $9.', 't6');
    const a = await ask(none, 'How much will I pay for the Trail Jacket after a 50% discount?', 't6');
    expect(a).not.toMatch(/\$40\b/);
    expect(a).not.toMatch(NO_BAD);
    const upTo = await seed('Trail Jacket $80. Sale: up to 25% off everything. Shipping charge is $9.', 't7');
    const b = await ask(upTo, 'How much will I pay for the Trail Jacket after the discount?', 't7');
    expect(b).not.toMatch(/\$60\b/);
    expect(b).not.toMatch(NO_BAD);
    const applied = await seed('Trail Jacket $80. Sale prices already include the 25% discount. Shipping charge is $9.', 't8');
    const c = await ask(applied, 'How much will I pay for the Trail Jacket after the discount?', 't8');
    expect(c).not.toMatch(/\$60\b/);
    expect(c).not.toMatch(NO_BAD);
    const store = await seed('Trail Jacket $80. Sale now on: 25% off everything. Shipping charge is $9.', 't9');
    const d = await ask(store, 'How much will I pay for the Leather Boots after the discount?', 't9');
    expect(d).not.toMatch(/\$60\b/);
    expect(d).not.toMatch(NO_BAD);
  });
});
