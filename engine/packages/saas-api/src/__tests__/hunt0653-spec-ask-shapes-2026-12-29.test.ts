import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0653 brain (2026-12-29): spec-facet ask shapes beside
 * hunt0632 dimensions/weight/compatibility. The facet gate
 * only knew "compatible / works with / dimensions / weigh",
 * so natural asks missed the asked record's own listed spec
 * line: "Does the Phone Case fit an iPhone 15?" and "Will it
 * work with an iPhone 15?" drew a phone-NUMBER decline (the
 * product name carries "Phone"), RU "iPhone 14 par fit
 * hoga?" totalled 14 x $25, "How long/wide/tall is the Oak
 * Table?" and "How heavy is it?" dropped to an order push
 * beside listed dimensions/weight, and a price+fit compound
 * dropped the fit half. One typed class: widen the spec ask
 * shapes (fit/work-with/suitable-for/support, how-long/
 * wide/tall/deep, length/width/height/depth, how-heavy) in
 * both the everyday spec block and the compound completer,
 * binding only the named record's own spec line. Delivery/
 * lifespan duration, clothing fit-me, species suitability
 * and customer-support shapes keep their own facets.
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
const CASE = 'Phone Case $25. Compatible with iPhone 15 and iPhone 16. Not compatible with iPhone 14.';
const TABLE = 'Oak Table $499. Dimensions: 180 x 90 x 75 cm. Length: 180 cm. Width: 90 cm. Height: 75 cm. Weight: 32 kg.';

describe('hunt0653 spec ask shapes', () => {
  it('compatibility: fit / work with / suitable / RU fit-hoga quote the listed line', async () => {
    const s = await seed(CASE, 's1');
    for (const q of [
      'Does the Phone Case fit an iPhone 15?',
      'Will the Phone Case work with an iPhone 15?',
      'Is the Phone Case suitable for an iPhone 15?',
      'What phones does the Phone Case fit?',
    ]) {
      const a = await ask(s, q, 's1');
      expect(a, q).toMatch(/iPhone 15/);
      expect(a, q).not.toMatch(/phone number listed/i);
      expect(a, q).not.toMatch(NO_BAD);
    }
    const ru = await ask(s, 'Kya Phone Case iPhone 14 par fit hoga?', 's1');
    expect(ru).toMatch(/iPhone 14|not compatible/i);
    expect(ru).not.toMatch(/\$350/);
    expect(ru).not.toMatch(NO_BAD);
    const charger = await seed('Charger Cable $15. Works with USB-C devices. Supports fast charging up to 60W.', 's6');
    const support = await ask(charger, 'Does the Charger Cable support fast charging?', 's6');
    expect(support).toMatch(/fast charging|60W/i);
    expect(support).not.toMatch(/not listed/i);
    const compound = await ask(s, 'How much is the Phone Case, and does it fit an iPhone 15?', 's1');
    expect(compound).toMatch(/\$25/);
    expect(compound).toMatch(/iPhone 15/);
    expect(compound).not.toMatch(NO_BAD);
  });

  it('dimensions/weight: how long/wide/tall/heavy quote the listed spec', async () => {
    const s = await seed(TABLE, 's2', 'furniture');
    const long = await ask(s, 'How long is the Oak Table?', 's2');
    expect(long).toMatch(/180/);
    expect(long).not.toMatch(/how long the Oak Table takes is not listed/i);
    expect(long).not.toMatch(NO_BAD);
    const wide = await ask(s, 'How wide is the Oak Table?', 's2');
    expect(wide).toMatch(/90/);
    expect(wide).not.toMatch(NO_BAD);
    const tall = await ask(s, 'How tall is the Oak Table?', 's2');
    expect(tall).toMatch(/75/);
    expect(tall).not.toMatch(NO_BAD);
    const heavy = await ask(s, 'How heavy is the Oak Table?', 's2');
    expect(heavy).toMatch(/32 kg/);
    expect(heavy).not.toMatch(NO_BAD);
  });

  it('guards: unlisted spec honest, duration/fit-me keep their facets', async () => {
    const bare = await seed('Phone Case $25.', 's3');
    const unlisted = await ask(bare, 'Does the Phone Case fit an iPhone 15?', 's3');
    expect(unlisted).not.toMatch(/phone number listed/i);
    expect(unlisted).toMatch(/not listed|listed nahi/i);
    expect(unlisted).not.toMatch(NO_BAD);
    const table = await seed(TABLE + ' Delivery takes 5 days.', 's4', 'furniture');
    const delivery = await ask(table, 'How long does delivery of the Oak Table take?', 's4');
    expect(delivery).toMatch(/5 days/);
    expect(delivery).not.toMatch(NO_BAD);
    const lifespan = await ask(table, 'How long will the Oak Table last?', 's4');
    expect(lifespan).not.toMatch(/180 x 90/);
    expect(lifespan).not.toMatch(NO_BAD);
    const jacket = await seed('Trail Jacket $80. Sizes: S, M, L, XL.', 's5');
    const fitMe = await ask(jacket, 'Will the Trail Jacket fit me? I usually wear medium.', 's5');
    expect(fitMe).not.toMatch(/compatibility/i);
    expect(fitMe).not.toMatch(NO_BAD);
  });
});
