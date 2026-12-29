import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1953 brain (2026-12-28): period-price binding in a
 * dual-period sentence. A pricing page listing
 * "Pro plan $49 per month or $470 per year" answered the
 * annual ask with "$49/year, $4.08 per month, saving $539"
 * — the MONTHLY amount bound as the yearly price because
 * only a "/month" tail was skipped, not "per month" /
 * "monthly" / "a month", and the yearly amount after it
 * carried no repeated plan name. Same class every
 * business with monthly+annual records (SaaS, gym,
 * membership): the amount whose own period marker says
 * year binds as yearly, the monthly amount never does,
 * and saving = monthly x12 - yearly from listed figures.
 */
async function seed(pages: any[], tenant = 't1', name = 'Acme SaaS') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'Acme SaaS', businessType: 'saas', industry: 'Software' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

const saas = () => seed([
  { title: 'Pricing', sourceUrl: 'https://saas.example/pricing',
    content: 'Starter plan $29 per month or $278 per year. Pro plan $49 per month or $470 per year. Advanced plan $99 per month or $950 per year. All plans include email support. Phone support is only on the Advanced plan.' },
]);

describe('hunt1953 annual period-price binding', () => {
  it('per month or per year sentence: yearly amount binds, saving exact', async () => {
    const p = await saas();
    const pro = await ask(p, 'Pro ka annual kitna hai aur monthly se kitna bachta hai?');
    expect(pro).toMatch(/\$470\/year/);
    expect(pro).toMatch(/saving \$118/);
    expect(pro).not.toMatch(/\$49\/year|\$4\.08|\$539/);
    expect(pro).not.toMatch(NO_BAD);
    const starter = await ask(p, 'Starter ka annual kitna hai aur kitni saving hogi?');
    expect(starter).toMatch(/\$278\/year/);
    expect(starter).toMatch(/saving \$70/);
    expect(starter).not.toMatch(/\$29\/year|\$319/);
    const proEn = await ask(p, 'How much is Pro annually and how much do I save versus monthly?');
    expect(proEn).toMatch(/\$470\/year/);
    expect(proEn).toMatch(/saving (?:is )?\$118/);
    expect(proEn).not.toMatch(/Pro plan:[^.]*(?:yearly price is \$278|not listed)/);
    const adv = await ask(p, 'How much is Advanced annually and how much do I save versus monthly?');
    expect(adv).toMatch(/\$950\/year/);
    expect(adv).toMatch(/saving (?:is )?\$238/);
    expect(adv).not.toMatch(/\$99\/year|\$1,089/);
  });

  it('other vertical, monthly/annually adjectives: gym membership', async () => {
    const g = await seed([
      { title: 'Membership', sourceUrl: 'https://gym.example/pricing',
        content: 'Basic membership $40 monthly or $384 annually. Premium membership $70 monthly or $672 annually. Joining fee $25.' },
    ], 'tg', 'FitGym');
    const profile = { companyName: 'FitGym', businessType: 'gym', industry: 'Fitness' };
    const premium = await ask(g, 'Premium ka annual kitna hai aur monthly se kitna bachta hai?', 'tg', profile);
    expect(premium).toMatch(/\$672\/year/);
    expect(premium).toMatch(/saving \$168/);
    expect(premium).not.toMatch(/\$70\/year|\$5\.83/);
    const basic = await ask(g, 'How much is Basic yearly and what is the saving?', 'tg', profile);
    expect(basic).toMatch(/\$384\/year/);
    expect(basic).toMatch(/saving \$96/);
    expect(basic).not.toMatch(/\$40\/year/);
  });

  it('period word before amount and reverse order keep binding', async () => {
    const p = await seed([
      { title: 'Pricing', sourceUrl: 'https://club.example/pricing',
        content: 'Growth plan yearly $576, monthly $60. Scale plan $1,152 per year or $120 a month.' },
    ], 'tc', 'ClubSoft');
    const profile = { companyName: 'ClubSoft', businessType: 'saas', industry: 'Software' };
    const growth = await ask(p, 'Growth annual price and saving?', 'tc', profile);
    expect(growth).toMatch(/\$576\/year/);
    expect(growth).toMatch(/saving \$144/);
    expect(growth).not.toMatch(/\$60\/year/);
    const scale = await ask(p, 'Scale ka annual kitna hai, bachat kitni?', 'tc', profile);
    expect(scale).toMatch(/\$1,152\/year/);
    expect(scale).toMatch(/saving \$288/);
    expect(scale).not.toMatch(/\$120\/year/);
  });

  it('guards: /month billed annually equivalent never binds; monthly ask unchanged', async () => {
    const p = await seed([
      { title: 'Pricing', sourceUrl: 'https://saas2.example/pricing',
        content: 'Starter $29/month. Pro $49/month. Advanced $99/month. Annual billing: Starter $278/year, Pro $470/year ($39.17/month billed annually), Advanced $950/year.' },
    ], 't2', 'Acme SaaS');
    const pro = await ask(p, 'Pro ka annual kitna hai aur monthly se kitna bachta hai?', 't2');
    expect(pro).toMatch(/\$470\/year/);
    expect(pro).toMatch(/saving \$118/);
    expect(pro).not.toMatch(/\$39\.17\/year|\$49\/year/);
    const monthly = await ask(p, 'Pro monthly price kitni hai?', 't2');
    expect(monthly).toMatch(/\$49/);
    expect(monthly).not.toMatch(NO_BAD);
  });
});
