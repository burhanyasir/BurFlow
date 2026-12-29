import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0053 brain (2026-12-29): fixed-amount discount
 * conclusion derivation, the residual hunt2353 named
 * after percent-off conclusions. Probed on base
 * 9c1417c0: "How much will I pay for the Trail Jacket
 * after the $10 discount?" beside "$10 off orders over
 * $50" read the money amount as a quantity ("Ten x the
 * Trail Jacket would be $800.00... No bulk discount is
 * listed"), a qualifying basket drew a false "I don't
 * have a discount code listed" decline, storewide
 * "$15 off everything" was answered with the shipping
 * charge, and the Roman-Urdu discount ask drew a false
 * no-code decline. Class-level, typed records only:
 * fixed-amount record (storewide / order-threshold /
 * named group) + named priced record(s), same currency,
 * "over" strict / "at least" inclusive, "up to $X off"
 * and already-applied prices never derived, a percent
 * plus a fixed cut together derive neither (stacking
 * unlisted), no listed record = no invented cut.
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

describe('hunt0053 fixed-amount discount conclusions', () => {
  it('threshold fixed amount derives the pay amount (EN + RU, amount is not a quantity)', async () => {
    const p = await seed('Trail Jacket $80. Canvas Cap $45. Get $10 off orders over $50. Shipping charge is $9. Delivery takes 3-5 business days.');
    const en = await ask(p, 'How much will I pay for the Trail Jacket after the $10 discount?');
    expect(en).toMatch(/\$70\b/);
    expect(en).not.toMatch(/\$800|bulk|Ten ×/i);
    expect(en).not.toMatch(NO_BAD);
    const ru = await ask(p, 'Trail Jacket discount ke baad kitne ki paregi?');
    expect(ru).toMatch(/\$70\b/);
    expect(ru).toMatch(/discount ke baad|\$10/i);
    expect(ru).not.toMatch(/listed nahi hai/i);
    expect(ru).not.toMatch(NO_BAD);
    const two = await ask(p, 'How much will I pay for 2 Canvas Caps after the discount?');
    expect(two).toMatch(/\$80\b/);
    expect(two).not.toMatch(NO_BAD);
    const mismatch = await ask(p, 'How much will I pay for the Trail Jacket after the $20 discount?');
    expect(mismatch).toMatch(/listed discount is \$10, not \$20/i);
    expect(mismatch).toMatch(/\$70\b/);
    expect(mismatch).not.toMatch(/\$60\b/);
  });

  it('threshold miss concludes not-qualify; qualifying basket sums then cuts once', async () => {
    const p = await seed('Trail Jacket $80. Wool Scarf $35. Get $10 off orders over $100. Shipping charge is $9.', 't2');
    const miss = await ask(p, 'If I buy the Trail Jacket, do I get the $10 discount? How much would I pay?', 't2');
    expect(miss).toMatch(/\$80/);
    expect(miss).toMatch(/does not (qualify|meet|cross)|below|not.*over the \$100/i);
    expect(miss).not.toMatch(/\$70\b|\$800|bulk/i);
    expect(miss).not.toMatch(NO_BAD);
    const hit = await ask(p, 'If I buy the Trail Jacket and the Wool Scarf, how much would I pay after the discount?', 't2');
    expect(hit).toMatch(/\$115/);
    expect(hit).toMatch(/\$105\b/);
    expect(hit).not.toMatch(/don't have a discount code listed/i);
    expect(hit).not.toMatch(NO_BAD);
  });

  it('storewide, code and named-group fixed amounts derive; group only when stated', async () => {
    const store = await seed('Trail Jacket $80. Sale: $15 off everything. Shipping charge is $9.', 't3');
    const a = await ask(store, 'How much will I pay for the Trail Jacket after the discount?', 't3');
    expect(a).toMatch(/\$65\b/);
    expect(a).not.toMatch(NO_BAD);
    const code = await seed('Trail Jacket $80. Use code SAVE10 for $10 off orders over $50. Shipping charge is $9.', 't4');
    const b = await ask(code, 'How much will I pay for the Trail Jacket with the discount code?', 't4');
    expect(b).toMatch(/SAVE10/);
    expect(b).toMatch(/\$70\b/);
    expect(b).not.toMatch(NO_BAD);
    const grp = await seed('Trail Jacket $80. Students get $10 off with a valid student card. Shipping charge is $9.', 't5');
    const c = await ask(grp, 'I am a student. How much will I pay for the Trail Jacket?', 't5');
    expect(c).toMatch(/\$70\b/);
    expect(c).not.toMatch(NO_BAD);
    const plain = await ask(grp, 'How much is the Trail Jacket?', 't5');
    expect(plain).toMatch(/\$80/);
    expect(plain).not.toMatch(/\$70\b/);
  });

  it('equality: "over $75" excludes a $75 basket, "at least $75" includes it', async () => {
    const over = await seed('Denim Jacket $75. Get $10 off orders over $75. Shipping charge is $9.', 't6');
    const a = await ask(over, 'If I buy the Denim Jacket, do I get the $10 discount?', 't6');
    expect(a).toMatch(/does not|not.*qualify|does not exceed/i);
    expect(a).not.toMatch(/\$65\b/);
    const atLeast = await seed('Denim Jacket $75. Get $10 off orders of at least $75. Shipping charge is $9.', 't7');
    const b = await ask(atLeast, 'If I buy the Denim Jacket, do I get the $10 discount?', 't7');
    expect(b).toMatch(/\$65\b/);
    expect(b).not.toMatch(NO_BAD);
  });

  it('guards: no record, "up to", already-applied, unknown item and percent+fixed invent no cut', async () => {
    const none = await seed('Trail Jacket $80. Shipping charge is $9.', 't8');
    const a = await ask(none, 'How much will I pay for the Trail Jacket after a $50 discount?', 't8');
    expect(a).not.toMatch(/\$30\b/);
    expect(a).not.toMatch(NO_BAD);
    const upTo = await seed('Trail Jacket $80. Sale: up to $10 off everything. Shipping charge is $9.', 't9');
    const b = await ask(upTo, 'How much will I pay for the Trail Jacket after the discount?', 't9');
    expect(b).not.toMatch(/\$70\b/);
    expect(b).not.toMatch(NO_BAD);
    const applied = await seed('Trail Jacket $80. Sale prices already include the $10 discount. Shipping charge is $9.', 't10');
    const c = await ask(applied, 'How much will I pay for the Trail Jacket after the discount?', 't10');
    expect(c).not.toMatch(/\$70\b/);
    expect(c).not.toMatch(NO_BAD);
    const store = await seed('Trail Jacket $80. Sale now on: $10 off everything. Shipping charge is $9.', 't11');
    const d = await ask(store, 'How much will I pay for the Leather Boots after the discount?', 't11');
    expect(d).not.toMatch(/\$70\b/);
    expect(d).not.toMatch(NO_BAD);
    const both = await seed('Trail Jacket $80. Sale: 25% off everything. Plus $10 off orders over $50. Shipping charge is $9.', 't12');
    const e = await ask(both, 'How much will I pay for the Trail Jacket after the discount?', 't12');
    expect(e).not.toMatch(/you would pay \$60\b|you would pay \$70\b|aap ko \$60|aap ko \$70/i);
    expect(e).not.toMatch(NO_BAD);
  });
});
