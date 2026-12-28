import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1653 BRAIN (2026-12-28, live PR #243 20649cf): typed
 * "3 vest ka total kitna hoga?" still answered A$179.85 (3
 * singles) on the API probe and a bundle dump A$74.90 in the
 * VM visual with persisted history, although df13114d passed
 * 16/16 locally and supervisor-1632 pack-form shapes pass on
 * the same base. Divergence reproduced here is corpus
 * crowding, not pack-form parsing:
 *  1. The query-less dump (36k budget, per-chunk 2000-char
 *     prose slices, priority then newest-first) evicts the
 *     pack record's price entirely once the catalogue carries
 *     duplicate-source records (Shopify + Whop, ~25 products
 *     x2) — the deterministic quantity path then depends on
 *     ranked retrieval rescuing the pack chunk.
 *  2. Ranked retrieval for the exact ask does not carry the
 *     pack price either (bundle/bandana chunks outrank it),
 *     and the decisive-fact pack injection is skipped whenever
 *     ANY "\d-pack" text is already ranked (bundle's bandana
 *     2-Pack), while its pack-chunk filter requires a typed
 *     "price:" line the description-priced pack record lacks.
 *  3. With retrieval empty/race-lost the exact live symptom
 *     returns: 3 singles A$179.85; history changes nothing.
 * Class rule, generic: every typed catalogue record's priced
 * forms survive the dump budget in compact form, and the
 * pack injection binds the named product's pack record
 * however its price is recorded. No business hardcode.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);

async function seed(pages: any[], tenantId = 't1') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES (?, 'u1','Shop','shop','2026-01-01','2026-01-01')`).run(tenantId);
  await persistCrawledPages({ db: db as any, tenantId, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null) as any;
}

async function ask(provider: any, message: string, turns: any[] = [], tenantId = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}

const HISTORY = [
  { message: 'vest ki price kya hai?', response: 'Dog Cooling Vest A$59.95 hai, free shipping Australia-wide.', polarity: 0, frustration: 0, urgency: 0, timestamp: 1 },
  { message: 'bundle mein kya hai?', response: 'Cooling Vest + Cooling Bandana Bundle A$74.90 hai — 1 x Dog Cooling Vest aur 1 x Dog Cooling Bandana 2-Pack shamil hai.', polarity: 0, frustration: 0, urgency: 0, timestamp: 2 },
];

function wagCatalogue() {
  const names = ['Dog Car Hammock', 'XL Pet Cooling Mat', 'Cat Water Fountain', 'Dog Cooling Bandana 2-Pack', 'Snuffle Mat', 'Portable Water Bottle', 'Splash Sprinkler Pad', 'Lick Mat', 'Road Trip Kit', 'Cooling Towel', 'Pet Hair Remover', 'Cat Litter Trapping Mat', 'Frozen Paw Treat Mould 2-Pack', 'Pet Hair Roller', 'Slow Feeder Bowl', 'Dog Paw Cleaner', 'Cat Scratcher', 'Pet Blanket', 'Dog Leash', 'Pet Shampoo', 'Cat Toy Wand', 'Dog Treat Pouch', 'Pet Nail Clipper', 'Dog Poop Bag Holder', 'Catnip Mouse'];
  const pages: any[] = [
    { title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest-2pack',
      content: desc('Product: Dog Cooling Vest 2-Pack\nDescription: Two cooling vests for two dogs. Christmas Sale price A$99.95, was A$119.90. Free shipping Australia-wide.') },
  ];
  for (const src of ['wagbreeze.store', 'whop.com/wagbreeze']) {
    names.forEach((name, i) => pages.push({
      title: `${name} — WagBreeze Australia`,
      sourceUrl: `https://${src}/products/p${i}`,
      content: desc(`Product: ${name}\nPrice: AUD ${(15 + i * 3).toFixed(2)}\nVariant: M | Price: AUD ${(15 + i * 3).toFixed(2)} | Availability: In stock\nDescription: Christmas Sale: A$${(15 + i * 3).toFixed(2)}, free shipping Australia-wide. Cooling vest bandana mat hammock summer essentials for dogs and cats.`),
    }));
  }
  pages.push(
    { title: 'Dog Cooling Vest Australia | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest',
      content: desc('Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock') },
    { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
      content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack. The cooling vest is soaked, wrung out and worn.") },
    { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
  );
  return pages;
}

const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt1653 dump crowding: pack record survives catalogue size', () => {
  it('dump carries the pack price beside duplicate-source catalogue', async () => {
    const provider = await seed(wagCatalogue());
    const dump = provider.getBusinessKnowledge('t1') as string;
    expect(dump.length).toBeLessThanOrEqual(36_500);
    expect(dump).toContain('99.95');
    expect(dump).toMatch(/Dog Cooling Vest 2-Pack/);
  });

  it('exact live RU ask, retrieval race lost: 3 = 159.90 not 179.85', async () => {
    const provider = await seed(wagCatalogue());
    provider.getRelevantKnowledge = async () => '';
    const out = await ask(provider, '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
    expect(out).not.toMatch(NO_BAD);
  });

  it('persisted history + retrieval race lost: still 159.90, no bundle dump', async () => {
    const provider = await seed(wagCatalogue());
    provider.getRelevantKnowledge = async () => '';
    const out = await ask(provider, '3 vest ka total kitna hoga?', HISTORY);
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });

  it('EN ask, retrieval race lost: 3 = 159.90; 2 = 99.95; 4 = 199.90', async () => {
    const provider = await seed(wagCatalogue());
    provider.getRelevantKnowledge = async () => '';
    expect(await ask(provider, 'How much for 3 cooling vests in total?')).toMatch(/159\.90/);
    expect(await ask(provider, '2 cooling vest lun to total kitna hoga?')).toMatch(/99\.95/);
    expect(await ask(provider, '4 cooling vest lun to total kitna hoga?')).toMatch(/199\.90/);
  });

  it('ranked retrieval itself carries named pack price (injection not skipped by bundle 2-Pack)', async () => {
    const provider = await seed(wagCatalogue());
    const text = await provider.getRelevantKnowledge('3 vest ka total kitna hoga? price how much', 't1');
    expect(text).toContain('99.95');
  });

  it('bundle ask still answers bundle price (guard)', async () => {
    const provider = await seed(wagCatalogue());
    provider.getRelevantKnowledge = async () => '';
    const out = await ask(provider, 'Cooling Vest + Bandana bundle ki price kya hai?');
    expect(out).toMatch(/74\.90/);
  });

  it('no-pack product totals singles honestly beside crowded dump (mat)', async () => {
    const provider = await seed(wagCatalogue());
    provider.getRelevantKnowledge = async () => '';
    const out = await ask(provider, '3 cooling mat lun to total kitna hoga?');
    expect(out).not.toMatch(/99\.95|74\.90/);
    expect(out).not.toMatch(NO_BAD);
  });
});

describe('hunt1653 generic sibling tenant: crowded socks catalogue', () => {
  function sockCatalogue() {
    const pages: any[] = [
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: desc('Product: Cotton Socks 3-Pack\nDescription: Three pairs of cotton socks. Summer Sale price $24.00, was $30.00. Free shipping.') },
    ];
    for (const src of ['sockshop.example', 'market.example/sockshop']) {
      for (let i = 0; i < 25; i++) {
        pages.push({
          title: `Apparel Item ${i}`,
          sourceUrl: `https://${src}/products/a${i}`,
          content: desc(`Product: Apparel Item ${i}\nPrice: USD ${(12 + i * 2).toFixed(2)}\nVariant: M | Price: USD ${(12 + i * 2).toFixed(2)} | Availability: In stock\nDescription: Summer Sale: $${(12 + i * 2).toFixed(2)}, free shipping. Cotton socks shirts hats everyday essentials.`),
        });
      }
    }
    pages.push(
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: desc('Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks for everyday wear.') },
      { title: 'Cotton Socks + Ceramic Mug Bundle', sourceUrl: 'https://sockshop.example/products/bundle',
        content: desc("Product: Cotton Socks + Ceramic Mug Bundle\nDescription: Summer Sale: $19.95 ($25.00 bought separately) What's included: 1 x Cotton Socks and 1 x Ceramic Mug.") },
    );
    return pages;
  }
  const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };

  it('dump carries socks pack price; retrieval lost: 3 = 24.00, 4 = 34.00', async () => {
    const provider = await seed(sockCatalogue(), 't2');
    expect(provider.getBusinessKnowledge('t2')).toContain('24.00');
    provider.getRelevantKnowledge = async () => '';
    const three = await ask(provider, 'How much for 3 cotton socks in total?', [], 't2', profile);
    expect(three).toMatch(/24\.00/);
    expect(three).not.toMatch(/30\.00|19\.95/);
    const four = await ask(provider, '4 cotton socks ka total kitna hoga?', [], 't2', profile);
    expect(four).toMatch(/34\.00/);
    expect(four).not.toMatch(/40\.00|19\.95/);
  });
});
