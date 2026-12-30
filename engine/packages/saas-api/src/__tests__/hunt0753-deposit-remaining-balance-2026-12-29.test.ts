import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0753 brain (2026-12-29): deposit remaining-balance
 * conclusions — the residual hunt0553 named. A listed
 * deposit record beside a named priced item only quoted
 * the policy line: "If I pay the $50 deposit for the Oak
 * Sofa, how much will I still owe?" answered the deposit
 * sentence plus "The price of still owe is not in the
 * listed details", "How much is left to pay after the
 * deposit?" answered the bare $400 price, the Roman-Urdu
 * baqi ask quoted the policy only, and a listed 20%
 * deposit on a $1000 package derived neither the $200
 * deposit nor the $800 balance. Typed records only: a
 * fixed or percent deposit parsed from KB units against
 * the named basket's listed total, same currency only.
 * A security-deposit hold is not part of the price, two
 * conflicting deposits name both without a figure, a
 * discount cut also applying blocks the figure (which
 * total the deposit comes off is unlisted), and a
 * deposit refund ask keeps its own facet.
 */
async function seed(content: string, tenant = 't1', type = 'ecommerce') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','TrailShop','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages: [{ title: 'TrailShop', sourceUrl: 'https://shop.example/', content }] });
  return { p: new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null), type };
}
async function ask(s: any, message: string, tenant = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: s.p, businessProfile: { companyName: 'TrailShop', businessType: s.type, industry: 'Retail' } } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt0753 deposit remaining balance conclusions', () => {
  it('fixed deposit derives the remaining balance (EN explicit + implicit, RU baqi)', async () => {
    const s = await seed('Oak Sofa $400. A $50 deposit is required to reserve the Oak Sofa, with the balance due on delivery.', 'd1');
    const explicit = await ask(s, 'If I pay the $50 deposit for the Oak Sofa, how much will I still owe?', 'd1');
    expect(explicit).toMatch(/\$350\b/);
    expect(explicit).not.toMatch(/not in the listed|not listed/i);
    expect(explicit).not.toMatch(NO_BAD);
    const implicit = await ask(s, 'How much is left to pay after the deposit for the Oak Sofa?', 'd1');
    expect(implicit).toMatch(/\$350\b/);
    expect(implicit).not.toMatch(NO_BAD);
    const ru = await ask(s, 'Oak Sofa ke liye deposit de dun to baqi kitne dene honge?', 'd1');
    expect(ru).toMatch(/\$350\b/);
    expect(ru).not.toMatch(NO_BAD);
  });

  it('percent deposit derives deposit amount and balance; compound keeps delivery half', async () => {
    const s = await seed('Wedding Photography Package $1000. A 20% deposit is required to book, balance due on the day.', 'd2');
    const pct = await ask(s, 'How much deposit do I pay for the Wedding Photography Package and how much balance is left?', 'd2');
    expect(pct).toMatch(/\$200\b/);
    expect(pct).toMatch(/\$800\b/);
    expect(pct).not.toMatch(NO_BAD);
    const plain = await seed('Oak Sofa $400. A $50 deposit is required to reserve the Oak Sofa. Delivery takes 3 days.', 'd3');
    const compound = await ask(plain, 'How much is left to pay after the deposit for the Oak Sofa, and how long does delivery take?', 'd3');
    expect(compound).toMatch(/\$350\b/);
    expect(compound).toMatch(/3 days/i);
    expect(compound).not.toMatch(NO_BAD);
  });

  it('guards: security hold, conflicting deposits, discount stacking, refund facet invent no balance', async () => {
    const rental = await seed('Compact Car $80 per day. A $500 security deposit is held on your card and released after return.', 'd4');
    const hold = await ask(rental, 'How much is left to pay after the deposit for the Compact Car?', 'd4');
    expect(hold).not.toMatch(/\$420\b|-\$|remaining[^.]*\$/i);
    expect(hold).not.toMatch(NO_BAD);
    const conflict = await seed('Oak Sofa $400. A $50 deposit is required to reserve the Oak Sofa. A $100 deposit is required to reserve the Oak Sofa.', 'd5');
    const both = await ask(conflict, 'How much is left to pay after the deposit for the Oak Sofa?', 'd5');
    expect(both).not.toMatch(/remaining[^.]*\$(350|300)\b|left[^.]*\$(350|300)\b/i);
    expect(both).toMatch(/\$50\b/);
    expect(both).toMatch(/\$100\b/);
    expect(both).not.toMatch(NO_BAD);
    const sale = await seed('Oak Sofa $400. A $50 deposit is required to reserve the Oak Sofa. Sale: 10% off everything.', 'd6');
    const stacked = await ask(sale, 'How much is left to pay after the deposit for the Oak Sofa?', 'd6');
    expect(stacked).not.toMatch(/remaining[^.]*\$350\b|left[^.]*\$350\b/i);
    expect(stacked).toMatch(/10%|discount/i);
    expect(stacked).not.toMatch(NO_BAD);
    const refund = await seed('Oak Sofa $400. A $50 deposit is required to reserve the Oak Sofa. The deposit is non-refundable if you cancel.', 'd7');
    const facet = await ask(refund, 'Is the $50 deposit refundable if I cancel the Oak Sofa?', 'd7');
    expect(facet).toMatch(/non-refundable|not refundable/i);
    expect(facet).not.toMatch(/\$350\b/);
    expect(facet).not.toMatch(NO_BAD);
  });
});
