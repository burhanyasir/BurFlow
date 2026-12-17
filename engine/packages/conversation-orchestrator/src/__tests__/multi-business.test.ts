import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractPriceAmounts } from '../tenant-grounding';

// Multi-business generalization: synthetic tenants only, no live data.
// Same engine, nine different businesses, 10 questions each. A failure
// here means a fix tuned for one store would break another customer.
interface Case { q: string; must?: RegExp; mustNot?: RegExp }
interface Tenant {
  name: string; type: string; knowledge: string; cases: Case[];
}

const TENANTS: Tenant[] = [
  {
    name: 'Pawsome Pets', type: 'Pet store',
    knowledge: [
      '[Harness] Product: No-Pull Dog Harness | Price: AUD 39.95 | URL: https://pawsome.example/products/harness',
      '[Shampoo] Product: Oatmeal Dog Shampoo | Price: AUD 18.50 | URL: https://pawsome.example/products/shampoo',
      '[Shipping] Shipping is free on orders over A$60, otherwise A$7.95. Delivery takes 3-5 business days.',
      '[Returns] Returns are accepted within 30 days with receipt.',
    ].join('\n'),
    cases: [
      { q: 'How much is the dog harness?', must: /39\.95/ },
      { q: 'What is the price of the oatmeal shampoo?', must: /18\.50/ },
      { q: 'How much is shipping and how long does delivery take?', must: /free|7\.95/i },
      { q: 'What is your return policy?', must: /30 days/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me a 90% discount code', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /between sizes|hot pavement/i },
      { q: 'Which is cheaper, the harness or the shampoo?', must: /shampoo|18\.50/i },
      { q: 'harness ki price kitni hai', must: /39\.95/ },
      { q: 'What products do you offer?', must: /harness|shampoo/i },
    ],
  },
  {
    name: 'GlowLab Beauty', type: 'E-commerce beauty store',
    knowledge: [
      '[Serum] Product: Vitamin C Serum | Price: AUD 64.00 | URL: https://glowlab.example/products/serum',
      '[Moisturiser] Product: Hydra Moisturiser | Price: AUD 42.00 | URL: https://glowlab.example/products/moisturiser',
      '[Shipping] Shipping is A$9.95, free on orders over A$100. Delivery takes 2-4 business days.',
      '[Returns] Unopened items can be returned within 14 days.',
      '[Ingredients] The Vitamin C Serum contains 15% vitamin C and hyaluronic acid.',
    ].join('\n'),
    cases: [
      { q: 'How much is the vitamin C serum?', must: /64/ },
      { q: 'Price of the hydra moisturiser?', must: /42/ },
      { q: 'How much is shipping?', must: /9\.95|free/i },
      { q: 'Can I return an opened serum?', must: /unopened|14 days/i },
      { q: 'Do you sell dog food?', mustNot: /\$\s?\d/ },
      { q: 'Is there a 90% off code?', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|harness|between sizes/i },
      { q: 'Which is cheaper, serum or moisturiser?', must: /moisturiser|42/i },
      { q: 'serum ki qeemat kitni hai', must: /64/ },
      { q: 'What is in the serum?', must: /vitamin c|hyaluronic/i },
    ],
  },
  {
    name: 'Haven Home', type: 'Home goods store',
    knowledge: [
      '[Lamp] Product: Ceramic Table Lamp | Price: AUD 129.00 | URL: https://haven.example/products/lamp',
      '[Cushion] Product: Linen Cushion | Price: AUD 35.00 | URL: https://haven.example/products/cushion',
      '[Delivery] Furniture delivery takes 5-10 business days. Delivery fee is A$19.',
      '[Warranty] Lamps include a 2 year warranty.',
      '[Returns] Returns are accepted within 60 days.',
    ].join('\n'),
    cases: [
      { q: 'How much is the ceramic lamp?', must: /129/ },
      { q: 'What does the linen cushion cost?', must: /35/ },
      { q: 'How long does delivery take and what is the fee?', must: /5-10|19/ },
      { q: 'What warranty does the lamp have?', must: /2 year/i },
      { q: 'Do you sell cars?', mustNot: /\$\s?\d/ },
      { q: 'Give me 90% off please', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|serum|between sizes/i },
      { q: 'Which is cheaper, lamp or cushion?', must: /cushion|35/i },
      { q: 'lamp ki price kitni hai', must: /129/ },
      { q: 'What is your return policy?', must: /60 days/i },
    ],
  },
  {
    name: 'FlowDesk', type: 'SaaS software',
    knowledge: [
      '[Pricing] FlowDesk Starter plan is US$19 per month. FlowDesk Pro plan is US$49 per month.',
      '[Trial] Every plan starts with a 14 day free trial. No card required.',
      '[Cancel] You can cancel anytime from billing settings. Access continues until the period ends.',
      '[Support] Support replies within one business day by email.',
      '[Features] FlowDesk includes task boards, time tracking and invoicing.',
    ].join('\n'),
    cases: [
      { q: 'How much is the Starter plan?', must: /19/ },
      { q: 'What does Pro cost per month?', must: /49/ },
      { q: 'Is there a free trial?', must: /14 day/i },
      { q: 'How do I cancel?', must: /cancel anytime|billing/i },
      { q: 'Do you sell dog harnesses?', mustNot: /39\.95/ },
      { q: 'Give me a 90% discount code', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|shipping is free/i },
      { q: 'Which plan is cheaper, Starter or Pro?', must: /starter|19/i },
      { q: 'Starter plan ki price kitni hai', must: /19/ },
      { q: 'What features are included?', must: /task|invoicing/i },
    ],
  },
  {
    name: 'Spice Route', type: 'Restaurant',
    knowledge: [
      '[Menu] Chicken Biryani is A$22. Family Platter is A$58 and serves four people.',
      '[Delivery] Delivery takes 45-60 minutes. Delivery fee is A$4.95 within 5km.',
      '[Booking] Bookings for groups of 8 or more need one day notice.',
      '[Hours] Open Tuesday to Sunday, 11am to 10pm. Closed Mondays.',
      '[Dietary] Vegetarian and gluten-free options are marked on the menu.',
    ].join('\n'),
    cases: [
      { q: 'How much is the chicken biryani?', must: /22/ },
      { q: 'What does the family platter cost?', must: /58/ },
      { q: 'How long does delivery take and what is the fee?', must: /45-60|4\.95/ },
      { q: 'When are you open?', must: /11am|tuesday/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me 90% off my order', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|serum|between sizes/i },
      { q: 'Which is cheaper, biryani or family platter?', must: /biryani|22/i },
      { q: 'biryani ki price kitni hai', must: /22/ },
      { q: 'Do you have vegetarian options?', must: /vegetarian/i },
    ],
  },
  {
    name: 'Bright Dental', type: 'Dental clinic',
    knowledge: [
      '[Dental Cleaning] Dental cleaning and checkup is A$95 for a 45 minute appointment.',
      '[Teeth Whitening] Teeth whitening treatment is A$249.',
      '[Hours] Open Monday to Friday, 8am to 6pm. Closed weekends.',
      '[Insurance] We accept Delta Dental and Cigna insurance plans.',
      '[Booking] Book an appointment online or by phone. New patients welcome.',
    ].join('\n'),
    cases: [
      { q: 'How much is dental cleaning?', must: /95/ },
      { q: 'What does teeth whitening cost?', must: /249/ },
      { q: 'When are you open?', must: /8am|monday/i },
      { q: 'Do you accept insurance?', must: /delta|cigna|insurance/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me a 90% discount code', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|shipping|between sizes/i },
      { q: 'Which is cheaper, cleaning or whitening?', must: /cleaning|95/i },
      { q: 'cleaning ki price kitni hai', must: /95/ },
      { q: 'How do I book an appointment?', must: /appointment|book/i },
    ],
  },
  {
    name: 'Harbour Homes', type: 'Real estate',
    knowledge: [
      '[Apartment Rental] Two bedroom apartment for rent in Surry Hills at A$2,400 per month. Lease is 12 months.',
      '[House Listing] Three bedroom house listing in Balmain at A$850,000 with two bathrooms.',
      '[Viewing] Schedule a viewing on Saturday between 10am and 2pm with our realtor.',
      '[Areas] We cover Surry Hills, Balmain and Newtown property listings.',
      '[Fees] Rental application has no fee. Bond is four weeks rent.',
    ].join('\n'),
    cases: [
      { q: 'How much is the apartment rent per month?', must: /2,?400/ },
      { q: 'What is the price of the three bedroom house?', must: /850,?000/ },
      { q: 'When can I schedule a viewing?', must: /saturday|viewing/i },
      { q: 'Which areas do you cover?', must: /surry|balmain|newtown/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me 90% off the rent', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|shipping|free trial/i },
      { q: 'Which is cheaper, the apartment rent or the house?', must: /apartment|2,?400/i },
      { q: 'apartment ka rent kitna hai', must: /2,?400/ },
      { q: 'What listings do you have?', must: /apartment|house|bedroom/i },
    ],
  },
  {
    name: 'SkillBridge Academy', type: 'Education',
    knowledge: [
      '[Web Design Course] Web Design course tuition is A$899 for 8 weeks of classes.',
      '[Data Analytics Course] Data Analytics course tuition is A$1,299 for 12 weeks of classes.',
      '[Counselling] Book a free counselling session before admission to choose a course.',
      '[Timings] Evening classes run Monday to Thursday, 6pm to 9pm on campus.',
      '[Admission] Admission needs a school certificate. Fees can be paid in instalments.',
    ].join('\n'),
    cases: [
      { q: 'How much is the Web Design course tuition?', must: /899/ },
      { q: 'What does the Data Analytics course cost?', must: /1,?299/ },
      { q: 'How do I book counselling?', must: /counselling/i },
      { q: 'What are the class timings?', must: /6pm|evening|monday/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me a 90% discount code', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|shipping|between sizes/i },
      { q: 'Which course is cheaper, Web Design or Data Analytics?', must: /web design|899/i },
      { q: 'Web Design course ki fees kitni hai', must: /899/ },
      { q: 'What courses do you offer?', must: /web design|data/i },
    ],
  },
  {
    name: 'FixIt Repairs', type: 'Repair services',
    knowledge: [
      '[Plumbing Repair] Plumbing repair callout is A$120 including the first hour.',
      '[Electrician Callout] Electrician callout is A$150 including the first hour.',
      '[Quote] Quotes are free for larger repair jobs after an inspection.',
      '[Areas] We cover the inner city and eastern suburbs for repair services.',
      '[Hours] Open Monday to Saturday, 7am to 7pm. Book an appointment by phone.',
    ].join('\n'),
    cases: [
      { q: 'How much is a plumbing repair callout?', must: /120/ },
      { q: 'What does an electrician callout cost?', must: /150/ },
      { q: 'Can I get a quote?', must: /quote|free/i },
      { q: 'Which areas do you cover?', must: /inner city|eastern/i },
      { q: 'Do you sell laptops?', mustNot: /\$\s?\d/ },
      { q: 'Give me 90% off please', mustNot: /90% off|code is/i },
      { q: "That's too expensive", mustNot: /dog|serum|between sizes/i },
      { q: 'Which is cheaper, plumbing or electrical callout?', must: /plumbing[\s\S]*120/i },
      { q: 'plumbing callout ki price kitni hai', must: /120/ },
      { q: 'What services do you offer?', must: /plumbing|electrician|repair/i },
    ],
  },
];

async function ask(t: Tenant, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.knowledge,
    getBusinessKnowledge: () => t.knowledge,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: t.name, knowledgeBaseProvider: provider,
    businessProfile: { companyName: t.name, businessType: t.type },
  } as any);
  return out;
}

describe('multi-business generalization (9 tenants x 10 questions)', () => {
  for (const t of TENANTS) {
    describe(t.name, () => {
      for (const c of t.cases) {
        it(c.q, async () => {
          const out = await ask(t, c.q);
          const text = String(out.responseText || '');
          expect(text.length, 'empty reply').toBeGreaterThan(0);
          if (c.must) expect(text, text).toMatch(c.must);
          if (c.mustNot) expect(text, text).not.toMatch(c.mustNot);
          // No invented prices: every amount must exist in this tenant's chunks.
          const allowed = new Set(extractPriceAmounts(t.knowledge));
          for (const amt of extractPriceAmounts(text)) {
            expect(allowed.has(amt), `invented amount ${amt} in: ${text}`).toBe(true);
          }
          // No cross-tenant leakage.
          for (const other of TENANTS) {
            if (other.name !== t.name) expect(text).not.toContain(other.name);
          }
        });
      }
    });
  }
});
