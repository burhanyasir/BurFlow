import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1453 brain (2026-12-29): collective quantifiers never
 * parsed as a quantity, so the quantity total never claimed
 * the ask. "I need cooling vests for both my dogs, total?"
 * garbled into a false unlisted decline ("A cooling itself
 * is not listed here"), "cooling vest teenon ka total" and
 * "both cooling vests ka total" canned-declined, "dono
 * cooling vest ka total" quoted a raw snippet, "cooling
 * bandana teenon ka total" answered the single price.
 * Class rule, generic: "both" / dono / donon is two of the
 * named thing and the Roman-Urdu collectives
 * (teenon/chaaron/paanchon…) are all-N of it, gated on a
 * total/price/buy marker. A conjunction means the
 * collective joins distinct items — the mixed basket owns
 * that ask ("vest aur bandana dono ka total" stays the
 * basket sum). Attribute nouns ("both sizes", "dono size")
 * are never a purchase quantity, and explicit counts win.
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
const NO_BAD = /temporarily unavailable|something went wrong|don't have that in the details|not listed here/i;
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

describe('hunt1453 collective quantity grammar', () => {
  it('both / dono is two of the named product', async () => {
    const p = await seed(pages);
    for (const q of [
      'I need cooling vests for both my dogs, total?',
      'both cooling vests ka total',
      'I want both cooling vests, how much in total?',
      'cooling vests for both dogs total kitna?',
      'dono cooling vest ka total?',
      'vest dono dogs ke liye total kitna?',
    ]) {
      const out = await ask(p, q);
      expect(out, q).toMatch(/99\.95/); // the 2-pack, not 2 singles
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('Roman-Urdu collectives teenon/chaaron are all-N of the named product', async () => {
    const p = await seed(pages);
    const teenon = await ask(p, 'cooling vest teenon ka total');
    expect(teenon).toMatch(/159\.90/); // 2-pack + single
    expect(teenon).not.toMatch(NO_BAD);
    const bandana = await ask(p, 'cooling bandana teenon ka total kitna?');
    expect(bandana).toMatch(/74\.85/); // 3 x A$24.95
    expect(bandana).not.toMatch(NO_BAD);
    const chaaron = await ask(p, 'cooling bandana chaaron ka total?');
    expect(chaaron).toMatch(/99\.80/); // 4 x A$24.95
    expect(chaaron).not.toMatch(NO_BAD);
  });

  it('guards: basket conjunction, attribute both/dono, explicit counts unchanged', async () => {
    const p = await seed(pages);
    // Collective joining distinct items stays the basket sum.
    const basketRu = await ask(p, 'cooling vest aur cooling bandana dono ka total?');
    expect(basketRu).toMatch(/84\.90/);
    const basketEn = await ask(p, 'both the cooling vest and the cooling bandana, total?');
    expect(basketEn).toMatch(/84\.90/);
    const basketTeenon = await ask(p, 'cooling vest, cooling bandana aur dog car hammock teenon ka total?');
    expect(basketTeenon).toMatch(/204\.85/);
    // Attribute collective never totals two units.
    const bothSizes = await ask(p, 'both sizes mein cooling vest available hai, price?');
    expect(bothSizes).not.toMatch(/99\.95 in total|total A\$99\.95/);
    const donoSize = await ask(p, 'dono size available hain kya, vest ki price?');
    expect(donoSize).not.toMatch(/total A\$99\.95/);
    // Explicit counts unchanged.
    const explicit = await ask(p, 'teen cooling vest ka total');
    expect(explicit).toMatch(/159\.90/);
    const explicitEn = await ask(p, 'two cooling vests total?');
    expect(explicitEn).toMatch(/99\.95/);
    for (const out of [basketRu, basketEn, basketTeenon, explicit, explicitEn]) {
      expect(out).not.toMatch(NO_BAD);
    }
  });

  it('generic tenant: both/teenon total from its own listed price', async () => {
    const socks = await seed([
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nSoft cotton socks. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const both = await ask(socks, 'I need cotton socks for both my kids, total?', 't4', profile);
    expect(both).toMatch(/20\.00/);
    expect(both).not.toMatch(NO_BAD);
    const teenon = await ask(socks, 'cotton socks teenon ka total kitna?', 't4', profile);
    expect(teenon).toMatch(/30\.00/);
    expect(teenon).not.toMatch(NO_BAD);
  });
});
