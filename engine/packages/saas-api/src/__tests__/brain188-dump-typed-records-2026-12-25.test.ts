import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { featuresReply } from '../../../conversation-orchestrator/src/advanced-sales';

/**
 * Brain188 (ship batch 2026-12-25 15:03): the consultant chip
 * "What services do you offer?" listed only 2 services. The
 * query-less dump (the brain's rescue corpus) recognised only
 * "Product:" as a labelled record and capped every source at
 * 3 chunks, so a single-source catalogue of Service:/Dish:/
 * Course:/Treatment: records lost every record after the
 * intro + first two. Typed records of every business type must
 * survive the dump; prose from one source stays capped so
 * legal boilerplate still cannot eat the budget.
 */
async function seed(pages: any[]) {
  const db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('u1', 'o@example.com', 'x', 'O', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES ('t1', 'u1', 'Demo', 'demo', '2026-01-01', '2026-01-01')`,
  ).run();
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  const provider = new DbKnowledgeBaseProvider(
    { findByTenant: () => [] } as any, db as any, undefined, db as any, null,
  );
  return provider.getBusinessKnowledge('t1');
}

const CONSULTANT_PAGES = [
  {
    title: 'DEMO NorthPeak Test Consulting',
    sourceUrl: 'https://demo.example/consulting',
    content: 'DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  },
  {
    title: 'Strategy Consultation',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  },
  {
    title: 'Discovery Call',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  },
  {
    title: 'Marketing Audit',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  },
  {
    title: 'Operations Review',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  },
  {
    title: 'Monthly Advisory',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  },
  {
    title: 'Booking policy',
    sourceUrl: 'https://demo.example/consulting',
    content: 'Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule.',
  },
];

describe('brain188 dump: typed records survive a single-source catalogue', () => {
  it('consultant: all 5 Service records reach the dump and the list answer', async () => {
    const dump = await seed(CONSULTANT_PAGES);
    console.log('B188 dump =>', dump);
    for (const t of [
      'Strategy Consultation', 'Discovery Call', 'Marketing Audit',
      'Operations Review', 'Monthly Advisory',
    ]) {
      expect(dump, `dump missing ${t}`).toContain(`Service: ${t}`);
    }
    const reply = featuresReply(
      'What services do you offer?', { vertical: 'services' }, dump,
    ) || '';
    console.log('B188 dump list =>', reply);
    for (const t of [
      'Strategy Consultation', 'Discovery Call', 'Marketing Audit',
      'Operations Review', 'Monthly Advisory',
    ]) {
      expect(reply.split(t).length - 1, t).toBe(1);
    }
  });

  it('unseen variant: restaurant Dish records from one menu source all survive', async () => {
    const dishes = [
      ['Margherita Pizza', 'EUR 12.50'], ['Pepperoni Pizza', 'EUR 15.50'],
      ['Spaghetti Pomodoro', 'EUR 14.00'], ['Caesar Salad', 'EUR 9.00'],
      ['Tiramisu', 'EUR 6.50'],
    ];
    const dump = await seed([
      {
        title: 'DEMO OliveTable Test Restaurant',
        sourceUrl: 'https://demo.example/menu',
        content: 'Italian restaurant, prices in euros, located in Berlin, Germany.',
      },
      ...dishes.map(([name, price]) => ({
        title: name,
        sourceUrl: 'https://demo.example/menu',
        content: `Dish: ${name}\nPrice: ${price}\nDetails: House speciality.`,
      })),
    ]);
    for (const [name] of dishes) {
      expect(dump, `dump missing ${name}`).toContain(`Dish: ${name}`);
    }
  });

  it('guard: same-source prose stays capped (legal boilerplate cannot flood)', async () => {
    const filler = (i: number) =>
      `Privacy section ${i}: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation.`;
    const dump = await seed([
      ...Array.from({ length: 8 }, (_, i) => ({
        title: 'Privacy policy',
        sourceUrl: 'https://demo.example/privacy',
        content: filler(i),
      })),
      {
        title: 'Strategy Consultation',
        sourceUrl: 'https://demo.example/consulting',
        content: 'Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call.',
      },
    ]);
    const privacyChunks = (dump.match(/\[Privacy policy\]/g) || []).length;
    expect(privacyChunks).toBeLessThanOrEqual(3);
    expect(dump).toContain('Service: Strategy Consultation');
  });
});
