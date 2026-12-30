import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0253 brain (2026-12-29): pay-in-N instalment
 * conclusion derivation, the residual hunt0153 named
 * after the BOGO basket conclusions. A listed
 * "pay in 4 interest-free instalments" record beside a
 * named item only ever quoted the policy line — the
 * per-instalment amount (listed price / listed count)
 * was never derived, and a minimum-spend instalment
 * record never concluded whether this basket qualifies.
 * Class-level, typed records only: instalment count
 * (+ provider / minimum / interest-free shape) parsed
 * from KB units, derived against the named basket's
 * listed total. No listed count, interest/fees on top,
 * two different counts unnamed, or a discount cut also
 * applying (which total is split is unlisted) invents
 * no per-instalment figure.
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

describe('hunt0253 pay-in-N instalment conclusions', () => {
  it('pay in 4 derives each instalment (EN + RU, qty basket, pay-in-3 shape)', async () => {
    const p = await seed('Canvas Cap $80. Trail Jacket $120. Pay in 4 interest-free instalments with Afterpay. Shipping charge is $9. Delivery takes 3-5 business days.');
    const en = await ask(p, 'If I buy the Canvas Cap, how much is each instalment?');
    expect(en).toMatch(/\$20\b/);
    expect(en).toMatch(/4 (interest-free )?instalments/i);
    expect(en).not.toMatch(NO_BAD);
    const ru = await ask(p, 'Canvas Cap ki har qist kitni hogi?');
    expect(ru).toMatch(/\$20\b/);
    expect(ru).toMatch(/qist/i);
    expect(ru).not.toMatch(NO_BAD);
    const payInQty = await ask(p, 'Pay in 4 for the Canvas Cap — how much is each instalment?');
    expect(payInQty).toMatch(/\$20\b/);
    expect(payInQty).not.toMatch(/\$80 (each|per instalment)/i);
    const two = await ask(p, '2 Trail Jackets pay in 4 mein loon to har instalment kitni hogi?');
    expect(two).toMatch(/\$60\b/);
    expect(two).not.toMatch(NO_BAD);
    const three = await seed('Wool Scarf $90. Split your payment into 3 monthly payments at checkout. Shipping charge is $9.', 't2');
    const b = await ask(three, 'How much would each payment be for the Wool Scarf?', 't2');
    expect(b).toMatch(/\$30\b/);
    expect(b).not.toMatch(NO_BAD);
  });

  it('minimum-spend instalment record concludes qualify / miss against the basket', async () => {
    const p = await seed('Canvas Cap $80. Trail Jacket $120. Pay in 4 interest-free instalments on orders over $100. Shipping charge is $9.', 't3');
    const miss = await ask(p, 'Can I pay for the Canvas Cap in 4 instalments, and how much is each instalment?', 't3');
    expect(miss).not.toMatch(/each instalment[^.]*\$20\b|\$20 (each|per instalment)/i);
    expect(miss).toMatch(/over \$100|threshold|minimum|does not|nahi/i);
    expect(miss).not.toMatch(NO_BAD);
    const hit = await ask(p, 'If I buy the Trail Jacket, how much is each instalment?', 't3');
    expect(hit).toMatch(/\$30\b/);
    expect(hit).not.toMatch(NO_BAD);
  });

  it('guards: no count listed, interest on top, two counts, discount stacking invent no figure', async () => {
    const noCount = await seed('Canvas Cap $80. Instalments are available through Afterpay at checkout. Shipping charge is $9.', 't4');
    const a = await ask(noCount, 'If I buy the Canvas Cap, how much is each instalment?', 't4');
    expect(a).not.toMatch(/\$20\b/);
    expect(a).not.toMatch(NO_BAD);
    const interest = await seed('Canvas Cap $80. Pay in 4 instalments; interest and fees apply. Shipping charge is $9.', 't5');
    const b = await ask(interest, 'If I buy the Canvas Cap, how much is each instalment?', 't5');
    expect(b).not.toMatch(/each instalment[^.]*\$20\b|\$20 (each|per instalment)/i);
    expect(b).not.toMatch(NO_BAD);
    const two = await seed('Canvas Cap $80. Pay in 4 interest-free instalments with Afterpay. Or pay in 3 interest-free instalments with Klarna. Shipping charge is $9.', 't6');
    const c = await ask(two, 'If I buy the Canvas Cap, how much is each instalment?', 't6');
    expect(c).not.toMatch(/each instalment[^.]*\$(20|26\.67)\b|\$(20|26\.67) (each|per instalment)/i);
    expect(c).not.toMatch(NO_BAD);
    const named = await ask(two, 'With Afterpay, how much is each instalment for the Canvas Cap?', 't6');
    expect(named).toMatch(/\$20\b/);
    expect(named).not.toMatch(NO_BAD);
    const stacking = await seed('Canvas Cap $80. Sale: 25% off everything. Pay in 4 interest-free instalments with Afterpay. Shipping charge is $9.', 't7');
    const d = await ask(stacking, 'If I buy the Canvas Cap, how much is each instalment?', 't7');
    expect(d).not.toMatch(/each instalment[^.]*\$(20|15)\b|\$(20|15) (each|per instalment)/i);
    expect(d).not.toMatch(NO_BAD);
    const scoped = await seed('Canvas Cap $80. Trail Jacket $120. Pay in 4 interest-free instalments on Trail Jackets. Shipping charge is $9.', 't9');
    const f = await ask(scoped, 'If I buy the Canvas Cap, how much is each instalment?', 't9');
    expect(f).not.toMatch(/each instalment[^.]*\$20\b|\$20 (each|per instalment)/i);
    expect(f).not.toMatch(NO_BAD);
    const g = await ask(scoped, 'Can I pay in 6 instalments for the Trail Jacket, and how much is each instalment?', 't9');
    expect(g).toMatch(/pay in 4/i);
    expect(g).toMatch(/\$30\b/);
    expect(g).not.toMatch(NO_BAD);
    const none = await seed('Canvas Cap $80. Shipping charge is $9.', 't8');
    const e = await ask(none, 'If I buy the Canvas Cap, how much is each instalment?', 't8');
    expect(e).not.toMatch(/\$20\b/);
    expect(e).not.toMatch(NO_BAD);
  });
});
