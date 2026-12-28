import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1753 (2026-12-28, live VM 1653): typed
 * "2 vest pack aur 1 single vest ka total kitna hoga?"
 * answered "2 x pack, A$39.95 + Single A$59.95 — total
 * A$139.85" live. Correct: one 2-pack A$99.95 + one
 * single A$59.95 = A$159.90, free shipping. Two class
 * faults: (1) quantity-parse: "<N> <noun> pack" (singular)
 * is a pack OF N (size label), while "<N> packs" (plural)
 * is a count of N packs — the segment parser counted the
 * size as a pack count (local deterministic A$259.85 once
 * the pack record is present); (2) when the pack record
 * was crowded out, a sibling amount was borrowed/invented
 * as the pack price (A$39.95) instead of an honest
 * singles total / not-listed note.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);
const SINGLE = 'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 109.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock';
const PACK = 'Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.';

async function seed(pages: any[], tenant = 't1', name = 'WagBreeze') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
const wag = (withPack = true) => seed([
  { title: 'Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest', content: desc(SINGLE) },
  ...(withPack ? [{ title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/vest-2pack', content: desc(PACK) }] : []),
  { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
    content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.") },
  { title: 'Dog Cooling Vest Harness — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/harness',
    content: desc('Product: Dog Cooling Vest Harness\nPrice: AUD 79.95\nVariant: M | Price: AUD 79.95 | Availability: In stock') },
  { title: 'Dog Cooling Bandana 2-Pack — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/bandana',
    content: desc('Product: Dog Cooling Bandana 2-Pack\nDescription: Christmas Sale: A$24.95, free shipping Australia-wide.') },
  { title: 'XL Pet Cooling Mat — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/mat',
    content: desc('Product: XL Pet Cooling Mat\nDescription: Christmas Sale: A$64.95, free shipping Australia-wide.') },
  // Stale sibling chunk carrying the amount live invented as
  // the pack price — it must never bind to the vest pack.
  { title: 'Dog Cooling Bandana — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/bandana-single',
    content: desc('Product: Dog Cooling Bandana\nDescription: Christmas Sale: A$39.95, free shipping Australia-wide.') },
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
]);
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong|konsa wala/i;

describe('hunt1753 pack size vs pack count', () => {
  it('exact live wording: one 2-pack + one single = 159.90, free shipping, no invented price', async () => {
    const out = await ask(await wag(), '2 vest pack aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).toMatch(/99\.95/);
    expect(out).toMatch(/free/i);
    expect(out).not.toMatch(/259\.85|139\.85|39\.95|179\.85/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('plural count stays a count: 2 vest packs + 1 single = 259.85', async () => {
    const out = await ask(await wag(), '2 vest packs aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/259\.85/);
    expect(out).not.toMatch(/159\.90/);
  });
  it('bare plural count: 2 packs aur 1 single vest = 259.85', async () => {
    const out = await ask(await wag(), 'vest ke 2 packs aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/259\.85/);
  });
  it('RU size word: do vest pack aur ek single vest = 159.90', async () => {
    const out = await ask(await wag(), 'do vest pack aur ek single vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/259\.85|39\.95/);
  });
  it('EN size form: a 2 vest pack and 1 single vest = 159.90', async () => {
    const out = await ask(await wag(), 'How much for a 2 vest pack and 1 single vest in total?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/259\.85|39\.95/);
  });
  it('neighbours: 3 vest = 159.90, do vest = 99.95', async () => {
    const p = await wag();
    expect(await ask(p, '3 vest ka total kitna hoga?')).toMatch(/159\.90/);
    expect(await ask(p, 'do vest ka total kitna hoga?')).toMatch(/99\.95/);
  });
  it('2-pack + 1 neighbour stays 159.90', async () => {
    const out = await ask(await wag(), 'vest 2-pack aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/259\.85/);
  });
  it('pack record absent: honest singles total, never a borrowed/invented pack price', async () => {
    const out = await ask(await wag(false), '2 vest pack aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/179\.85/);
    expect(out).not.toMatch(/39\.95|139\.85|99\.95/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('delivery-samet variant of the exact shape = 159.90', async () => {
    const out = await ask(await wag(), '2 vest pack aur 1 single vest delivery samet total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/259\.85|39\.95/);
  });
  it('single-item digit size form: 2 vest pack = 99.95; plural count: 2 vest packs = 199.90', async () => {
    const p = await wag();
    expect(await ask(p, '2 vest pack ka total kitna hoga?')).toMatch(/99\.95/);
    expect(await ask(p, '2 vest packs ka total kitna hoga?')).toMatch(/199\.90/);
  });
  it('brain45 guard: word-number pack count of a different product stays a count', async () => {
    const p = await wag();
    expect(await ask(p, 'ek vest aur do bandana pack, total kitna?')).toMatch(/109\.85/);
    expect(await ask(p, 'do bandana pack ka total kitna?')).toMatch(/49\.90/);
  });
  it('unseen product, same shape: 3 sock pack + 1 single sock = 34.00', async () => {
    const provider = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $24.00, free shipping. Three pairs.' },
      { title: 'Wool Socks', sourceUrl: 'https://sockshop.example/products/wool',
        content: 'Product: Wool Socks\nPrice: USD 14.00\nVariant: Single | Price: USD 14.00 | Availability: In stock\nWarm wool socks.' },
    ], 't2', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(provider, 'How much for a 3 cotton sock pack and 1 single cotton sock in total?', 't2', profile);
    expect(out).toMatch(/34\.00/);
    expect(out).not.toMatch(/82\.00|14\.00 \+ 10/);
    const out2 = await ask(provider, 'How much for 2 cotton sock packs and 1 single cotton sock in total?', 't2', profile);
    expect(out2).toMatch(/58\.00/);
    // Bare ambiguous head: both tied totals + which-one,
    // never the partial pack-only total.
    const out3 = await ask(provider, 'How much for a 3 sock pack and 1 single sock in total?', 't2', profile);
    expect(out3).toMatch(/34\.00/);
    expect(out3).toMatch(/56\.00/);
    expect(out3).toMatch(/which one/i);
  });
});
