import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1353 brain (2026-12-29): fractional/article dozen
 * quantities mis-total. "half a dozen cooling vests total
 * kitna?" answered TWELVE (A$599.70) instead of six
 * (A$299.85): the half-dozen rule only matched the adjacent
 * "half dozen" spelling, so the bare-dozen rule read the
 * same ask as 12. Same grammar class, other shapes:
 * "a half dozen" (article first), "one and a half dozen"
 * and "a dozen and a half" (18, read as 6 / 12), and
 * decimal "1.5 dozen" / "0.5 dozen" (read as 5 dozen = 60,
 * the fractional digit binding as a counted dozen).
 * Class rule, generic: a dozen quantity composes its
 * article, fraction and counted multiplier — half a dozen
 * is 6 in every spelling, X-and-a-half dozen is
 * (X + 0.5) x 12, a decimal multiplier multiplies 12 —
 * while plain, counted and Roman-Urdu dozen forms stay
 * exactly as before.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim. Wet it, wring it out, wear it. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026. ';
const desc = (s: string) => s + LONG.repeat(3);
async function seed(pages: any[], tenant = 't1', name = 'WagBreeze') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;
const whop = (title: string, slug: string, body: string) => ({
  title: `${title} — WagBreeze Australia`, sourceUrl: `https://whop.com/wagbreeze/${slug}`,
  content: desc(`Product: ${title}\nDescription: ${body}`),
});
const pages = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt1353 half-a-dozen quantity grammar', () => {
  it('half a dozen / a half dozen is six, not twelve', async () => {
    const p = await seed(pages);
    // Six vests: 3 x 2-pack A$99.95 = A$299.85 (not 12 = A$599.70).
    const vest = await ask(p, 'half a dozen cooling vests total kitna?');
    expect(vest).toMatch(/299\.85/);
    expect(vest).not.toMatch(/599\.70/);
    expect(vest).not.toMatch(NO_BAD);
    // Six bandanas: 6 x A$24.95 = A$149.70.
    const bandana = await ask(p, 'how much for half a dozen cooling bandanas in total?');
    expect(bandana).toMatch(/149\.70/);
    expect(bandana).not.toMatch(NO_BAD);
    const articleFirst = await ask(p, 'a half dozen cooling bandanas, whats the total?');
    expect(articleFirst).toMatch(/149\.70/);
    expect(articleFirst).not.toMatch(NO_BAD);
  });

  it('X and a half dozen / a dozen and a half is eighteen', async () => {
    const p = await seed(pages);
    // 18 bandanas x A$24.95 = A$449.10.
    const oneHalf = await ask(p, 'one and a half dozen cooling bandanas total?');
    expect(oneHalf).toMatch(/449\.10/);
    expect(oneHalf).not.toMatch(NO_BAD);
    const dozenHalf = await ask(p, 'a dozen and a half cooling bandanas, total kitna hoga?');
    expect(dozenHalf).toMatch(/449\.10/);
    expect(dozenHalf).not.toMatch(NO_BAD);
    // 2.5 dozen = 30 bandanas x A$24.95 = A$748.50.
    const twoHalf = await ask(p, 'two and a half dozen cooling bandanas total?');
    expect(twoHalf).toMatch(/748\.50/);
    expect(twoHalf).not.toMatch(NO_BAD);
  });

  it('decimal dozen multiplier multiplies twelve, fractional digit never binds alone', async () => {
    const p = await seed(pages);
    const onePointFive = await ask(p, '1.5 dozen cooling bandanas total?');
    expect(onePointFive).toMatch(/449\.10/); // 18, not 5 dozen = 60
    expect(onePointFive).not.toMatch(NO_BAD);
    const zeroPointFive = await ask(p, '0.5 dozen cooling bandanas total kitna?');
    expect(zeroPointFive).toMatch(/149\.70/); // 6, not 60
    expect(zeroPointFive).not.toMatch(NO_BAD);
  });

  it('guards: plain, counted and Roman-Urdu dozen unchanged, generic tenant', async () => {
    const p = await seed(pages);
    const half = await ask(p, 'half dozen cooling bandanas kitne ke?');
    expect(half).toMatch(/149\.70/);
    const plain = await ask(p, 'a dozen cooling bandanas total?');
    expect(plain).toMatch(/299\.40/); // 12 x 24.95
    const counted = await ask(p, 'two dozen cooling bandanas total?');
    expect(counted).toMatch(/598\.80/); // 24 x 24.95
    const ru = await ask(p, 'adha darjan cooling bandana chahiye total batao');
    expect(ru).toMatch(/149\.70/);
    const ruCounted = await ask(p, 'do darjan cooling bandana kitne ke paren ge?');
    expect(ruCounted).toMatch(/598\.80/);
    for (const out of [half, plain, counted, ru, ruCounted]) {
      expect(out).not.toMatch(NO_BAD);
    }

    const socks = await seed([
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nSoft cotton socks. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'How much for half a dozen pairs of cotton socks in total?', 't4', profile);
    expect(out).toMatch(/60\.00/);
    expect(out).not.toMatch(NO_BAD);
  });
});
