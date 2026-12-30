import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0453 brain (2026-12-29): flat per-group / per-session /
 * per-family / per-boat price conclusions — the price-basis
 * shape beside per-person quantity maths that was never
 * typed: "Private Group Session $180 per group of up to 6
 * people" answered a group of 4 as 4 x $180 = $720, 8 people
 * as $1440, a $90 per-family pass for 4 as $360, $120
 * per-session studio hire for 3 as $360 and a $400 per-boat
 * charter for 6 passengers as $2400. Typed records only:
 * title + flat price + basis noun + optional capacity parsed
 * from KB units; a people count inside capacity derives the
 * flat price once, never per head. Per-person pricing and a
 * count of basis units (2 sessions) keep multiplying; over
 * capacity and discount stacking invent no combined total.
 */
async function seed(content: string, tenant = 't1', type = 'education') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','Shop','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages: [{ title: 'Shop', sourceUrl: 'https://shop.example/', content }] });
  return { p: new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null), type };
}
async function ask(s: any, message: string, tenant = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: s.p, businessProfile: { companyName: 'Shop', businessType: s.type, industry: 'Retail' } } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt0453 per-group flat price conclusions', () => {
  it('people inside capacity pay the flat price once (EN + RU, group/family/session/boat)', async () => {
    const s = await seed('Cooking Class $45 per person. Private Group Session $180 per group of up to 6 people. Sessions run 2 hours.', 'g1');
    const four = await ask(s, 'How much for a group of 4 in the Private Group Session?', 'g1');
    expect(four).toMatch(/\$180\b/);
    expect(four).not.toMatch(/\$720\b/);
    expect(four).not.toMatch(NO_BAD);
    const five = await ask(s, 'We are 5 people. How much is the Private Group Session?', 'g1');
    expect(five).toMatch(/\$180\b/);
    expect(five).not.toMatch(/\$900\b/);
    expect(five).not.toMatch(NO_BAD);
    const ru = await ask(s, 'Private Group Session 4 logon ke liye kitne ka hoga?', 'g1');
    expect(ru).toMatch(/\$180\b/);
    expect(ru).not.toMatch(/\$720\b/);
    expect(ru).not.toMatch(NO_BAD);
    const fam = await seed('Family Pass $90 per family (up to 5 people). Adult Ticket $25 per person.', 'g2');
    const f = await ask(fam, 'How much for 4 people with the Family Pass?', 'g2');
    expect(f).toMatch(/\$90\b/);
    expect(f).not.toMatch(/\$360\b/);
    expect(f).not.toMatch(NO_BAD);
    const studio = await seed('Studio Hire $120 per session. Extra guests are welcome.', 'g3');
    const st = await ask(studio, 'How much for 3 people for Studio Hire?', 'g3');
    expect(st).toMatch(/\$120\b/);
    expect(st).not.toMatch(/\$360\b/);
    expect(st).not.toMatch(NO_BAD);
    const boat = await seed('Boat Charter $400 per boat, up to 8 passengers. Life jackets included.', 'g4', 'travel');
    const b = await ask(boat, 'How much for 6 passengers on the Boat Charter?', 'g4');
    expect(b).toMatch(/\$400\b/);
    expect(b).not.toMatch(/\$2400\b/);
    expect(b).not.toMatch(NO_BAD);
  });

  it('guards: per-person and basis-unit counts still multiply', async () => {
    const s = await seed('Cooking Class $45 per person. Private Group Session $180 per group of up to 6 people.', 'g5');
    const pp = await ask(s, 'How much for 4 people in the Cooking Class?', 'g5');
    expect(pp).toMatch(/\$180\b/);
    expect(pp).not.toMatch(NO_BAD);
    const two = await ask(s, 'How much for 2 Private Group Sessions?', 'g5');
    expect(two).toMatch(/\$360\b/);
    expect(two).not.toMatch(NO_BAD);
  });

  it('guards: over capacity and discount stacking invent no total; compound keeps its half', async () => {
    const s = await seed('Cooking Class $45 per person. Private Group Session $180 per group of up to 6 people. Sessions run 2 hours.', 'g6');
    const eight = await ask(s, 'How much for 8 people in the Private Group Session?', 'g6');
    expect(eight).not.toMatch(/\$1440\b/);
    expect(eight).toMatch(/\$180\b/);
    expect(eight).toMatch(/up to 6|6 people/i);
    expect(eight).not.toMatch(NO_BAD);
    const sale = await seed('Private Group Session $180 per group of up to 6 people. Sale: 25% off everything.', 'g7');
    const d = await ask(sale, 'How much for a group of 4 in the Private Group Session?', 'g7');
    expect(d).not.toMatch(/\$720\b/);
    expect(d).not.toMatch(/pay \$135\b|total[^.]*\$135\b/i);
    expect(d).toMatch(/25%|discount/i);
    expect(d).not.toMatch(NO_BAD);
    const compound = await ask(s, 'How much for a group of 4 in the Private Group Session, and how long does it run?', 'g6');
    expect(compound).toMatch(/\$180\b/);
    expect(compound).toMatch(/2 hours|how long|not listed/i);
    expect(compound).not.toMatch(NO_BAD);
  });
});
