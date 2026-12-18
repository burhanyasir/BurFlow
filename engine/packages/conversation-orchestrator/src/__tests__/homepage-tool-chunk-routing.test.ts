import { describe, expect, it } from 'vitest';
import { composePlanPricingReply, saasCapabilityReply, burflowProductKnowledge } from '../advanced-sales';
import { buildGroundedExtractiveAnswer, deterministicDecline } from '../tenant-grounding';
import { filterToolPageKnowledge, isToolPageChunk, queryAsksAboutTool } from '../tool-chunks';

// Homepage-tenant shape: real pricing/features chunks crawled beside
// free-tool pages (FAQ generator, ROI calculator). Live failures:
// seats -> pricing template, Shopify sync -> FAQ-generator dump,
// analytics -> leaked-revenue chunk, two websites -> "Up to 3 URLs",
// takeover/support hours -> ROI-calculator dump.
const HOMEPAGE_KB = [
  '[Pricing] Free $0/month\n100 conversations/mo\n5 documents\n1 knowledge base\n1 team member\n'
    + 'Starter $29/month\n3,000 conversations/mo\n50 documents\n5 knowledge bases\n5 team members\n'
    + 'Pro $49/month\n10,000 conversations/mo\n200 documents\n20 knowledge bases\n20 team members\n'
    + 'Advanced $99/month\n25,000 conversations/mo\n1,000 documents\n50 knowledge bases\n50 team members',
  '[Features] BurFlow answers visitor questions, qualifies leads and captures contact details '
    + 'on your website. Embed variants are provided for Shopify, WordPress and Webflow.',
  '[Website FAQ Generator] How many pages can I use as sources? Up to 3 URLs. The generator '
    + 'combines them into one question set covering what, how, pricing, setup, and support. '
    + 'https://example.com/tools/website-faq-generator · Free to use · No sign-up required.',
  '[Chatbot ROI Calculator] Estimate your company’s potential savings with an AI-powered chat '
    + 'solution across your support and sales stack. Leaked revenue is the pipeline value of '
    + 'qualified leads your site should have generated — based on benchmark conversion rates — '
    + 'but never captured because visitors left without converting or qualifying.',
  '[FAQ Generator] A: HTML, plain text, and CSV — paste them directly or upload a file. '
    + 'The converter detects the format automatically. BurFlow’s AI FAQ generator crawls up '
    + 'to 5 sources and outputs schema-ready FAQs automatically.',
].join('\n\n');

const WAG_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest',
  'Price: A$59.95',
  'Variant: Single',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack',
  'Price: A$99.95',
  'Variant: 2-Pack',
  '[Shipping] Free shipping Australia-wide. Orders are usually dispatched within 1-3 business days.',
].join('\n');

describe('tool-page chunk exclusion', () => {
  it('detects generator/calculator chunks by label, URL and body', () => {
    expect(isToolPageChunk('Website FAQ Generator', 'Up to 3 URLs.')).toBe(true);
    expect(isToolPageChunk('', 'see https://example.com/tools/roi-calculator now')).toBe(true);
    expect(isToolPageChunk('Features', 'Leaked revenue is the pipeline value.')).toBe(true);
    expect(isToolPageChunk('Pricing', 'Pro $49/month 20 team members.')).toBe(false);
    expect(isToolPageChunk('Dog Cooling Vest', 'Wet, wring and wear. Price: A$59.95')).toBe(false);
  });

  it('strips tool chunks unless the visitor asked about the tool', () => {
    const filtered = filterToolPageKnowledge(HOMEPAGE_KB, 'What does the analytics dashboard show?');
    expect(filtered).toContain('Pro $49/month');
    expect(filtered).not.toMatch(/generator|Leaked revenue|Up to 3 URLs/i);
    const kept = filterToolPageKnowledge(HOMEPAGE_KB, 'How does the FAQ generator work?');
    expect(kept).toContain('Up to 3 URLs');
    expect(queryAsksAboutTool('show me the ROI calculator')).toBe(true);
    expect(queryAsksAboutTool('how many seats in Pro?')).toBe(false);
  });

  it('tool chunks cannot poison plan pricing', () => {
    const kb = `[FAQ Generator] Pro $0 free to use, no sign-up required.\n\n${HOMEPAGE_KB}`;
    expect(composePlanPricingReply(kb)).toContain(
      'Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month');
  });
});

describe('plan seats / team members', () => {
  it('quotes the listed Pro count and declines unlisted extra-seat pricing', () => {
    const reply = deterministicDecline(
      'How many seats are included in the Pro plan, and how much is an extra seat?', HOMEPAGE_KB);
    expect(reply).toContain('Pro plan includes 20 team members');
    expect(reply).toMatch(/don't have extra-seat pricing listed/i);
    expect(reply).not.toContain('Here are the plans');
  });

  it('declines without inventing when no count is listed', () => {
    const kb = '[Pricing] Starter $29/month. Pro $49/month. Advanced $99/month.';
    const reply = deterministicDecline('How many seats does the Pro plan include?', kb);
    expect(reply).toMatch(/don't have the seat or team-member count for the Pro plan listed/i);
    expect(reply).not.toMatch(/\d+\s*(seats|team members)/i);
  });

  it('quotes listed extra-seat pricing', () => {
    const kb = `${HOMEPAGE_KB}\n\n[Pricing] Extra seat $9/month.`;
    const reply = deterministicDecline('How much is an extra seat on the Pro plan?', kb);
    expect(reply).toContain('extra seat is $9');
  });

  it('restaurant seating is not a plan-seat ask', () => {
    const kb = '[About] A cosy dining room in the city centre.';
    expect(deterministicDecline('How many seats does the restaurant have?', kb)).toBeNull();
  });
});

describe('capability attributes unlisted -> honest decline, not chunk dump', () => {
  it('Shopify catalog sync', () => {
    const q = 'Does it sync my Shopify catalog automatically, and how often does it refresh?';
    expect(deterministicDecline(q, HOMEPAGE_KB)).toMatch(/don't have automatic catalog sync/i);
    const extractive = buildGroundedExtractiveAnswer(q, HOMEPAGE_KB);
    expect(extractive || '').not.toMatch(/generator|HTML, plain text/i);
  });

  it('two websites / brands on one account', () => {
    const q = 'Can I use one account for two websites or brands?';
    expect(deterministicDecline(q, HOMEPAGE_KB)).toMatch(/don't have multi-website/i);
    const extractive = buildGroundedExtractiveAnswer(q, HOMEPAGE_KB);
    expect(extractive || '').not.toContain('Up to 3 URLs');
  });

  it('human takeover + support hours: both halves declined', () => {
    const q = 'Can a human take over the chat, and what are your support hours?';
    const reply = deterministicDecline(q, HOMEPAGE_KB) || '';
    expect(reply).toMatch(/don't have human takeover listed/i);
    expect(reply).toMatch(/don't have support hours listed/i);
    expect(reply).not.toMatch(/potential savings|support and sales stack/i);
  });

  it('analytics: no leaked-revenue dump when journeys are unlisted', () => {
    const q = 'What does the analytics dashboard show — conversion and visitor journeys?';
    const extractive = buildGroundedExtractiveAnswer(q, HOMEPAGE_KB);
    expect(extractive || '').not.toMatch(/Leaked revenue|instant demo/i);
  });

  it('listed capability evidence clears the decline', () => {
    const kb = `${HOMEPAGE_KB}\n\n[Features] Human takeover lets your team take over the chat. `
      + 'Support hours are Monday to Friday, 9am to 5pm.';
    expect(deterministicDecline('Can a human take over the chat?', kb)).toBeNull();
    expect(deterministicDecline('What are your support hours?', kb)).toBeNull();
  });
});

describe('WagBreeze / pricing unaffected', () => {
  it('vest and two-vest prices still answer exactly', () => {
    expect(buildGroundedExtractiveAnswer('How much is the cooling vest?', WAG_KB))
      .toContain('A$59.95');
    expect(buildGroundedExtractiveAnswer('How much are two cooling vests?', WAG_KB))
      .toContain('A$99.95');
    expect(buildGroundedExtractiveAnswer('How much is the cooling vest 2-pack?', WAG_KB))
      .toContain('A$99.95');
  });

  it('generic pricing still composes from listed plans', () => {
    expect(composePlanPricingReply(HOMEPAGE_KB)).toContain('Pro $49/month');
  });
});

describe('homepage capability answers (grounded, no chunk dump)', () => {
  const SAAS = { vertical: 'saas', trialDemo: true };
  // Live homepage shape: crawl has pricing but misses team counts etc.
  const LIVE_KB = '[Pricing] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month.\n'
    + '[Features] BurFlow answers visitor questions and captures leads on your website.';
  const KB = `${LIVE_KB}\n${burflowProductKnowledge(LIVE_KB, 'BurFlow bur-flow.vercel.app')}`;

  it('supplement is identity-gated to BurFlow itself', () => {
    expect(burflowProductKnowledge(LIVE_KB, 'BurFlow')).toContain('[BurFlow product knowledge]');
    expect(burflowProductKnowledge(LIVE_KB, '')).toContain('[BurFlow product knowledge]');
    expect(burflowProductKnowledge('[Pricing] Starter $19/month. Pro $39/month. Powered by BurFlow.', 'Acme'))
      .toBe('');
    expect(burflowProductKnowledge(WAG_KB, 'WagBreeze')).toBe('');
  });

  it('seats: counts by plan, extra-seat price honestly declined', () => {
    const reply = saasCapabilityReply(
      'How many team seats are included in each plan, and what does an extra seat cost?', SAAS, KB) || '';
    expect(reply).toContain('Free: 1 team member');
    expect(reply).toContain('Starter: 5 team members');
    expect(reply).toContain('Pro: 20 team members');
    expect(reply).toContain('Advanced: 50 team members');
    expect(reply).toMatch(/don't have extra-seat pricing listed/i);
    expect(reply).not.toMatch(/\$\d+\s*(per|\/)\s*(extra\s*)?seat/i);
  });

  it('multi-website: workspaces yes, entitlement number not promised', () => {
    const reply = saasCapabilityReply(
      'Can I use one BurFlow account for two different websites or brands?', SAAS, KB) || '';
    expect(reply).toMatch(/multi-workspace|workspaces/i);
    expect(reply).toMatch(/not listed|will not promise/i);
    expect(reply).not.toContain('Up to 3 URLs');
  });

  it('analytics: dashboard contents, aggregate journeys, no conversion invention', () => {
    const reply = saasCapabilityReply(
      'What analytics does BurFlow provide? Can I track conversions and see visitor journeys?', SAAS, KB) || '';
    expect(reply).toMatch(/analytics dashboard shows/i);
    expect(reply).toMatch(/top journeys/i);
    expect(reply).toMatch(/aggregate only/i);
    expect(reply).not.toMatch(/leaked revenue/i);
  });

  it('human takeover yes + support hours declined, both halves', () => {
    const reply = saasCapabilityReply(
      'Can a human take over a conversation from the AI agent, and what are your support hours?', SAAS, KB) || '';
    expect(reply).toMatch(/take over a conversation from the agent inbox/i);
    expect(reply).toMatch(/don't have support hours listed/i);
    expect(reply).toMatch(/priority support/i);
  });

  it('comparison: differentiation, no competitor prices, honest limits', () => {
    const reply = saasCapabilityReply(
      'How does BurFlow compare to Intercom and Tidio?', SAAS, KB) || '';
    expect(reply).toMatch(/not a full help desk/i);
    expect(reply).toMatch(/verified answers/i);
    expect(reply).toContain('Pro $49/month');
    expect(reply).not.toMatch(/\$39|\$195|\$2,500/);
  });

  it('API + channels: REST/webhooks yes, WhatsApp/Facebook honest', () => {
    const reply = saasCapabilityReply(
      'Do you offer API access, and can BurFlow work on WhatsApp and Facebook as well as my website?', SAAS, KB) || '';
    expect(reply).toMatch(/REST API/i);
    expect(reply).toMatch(/webhooks/i);
    expect(reply).toMatch(/WhatsApp exists but is operator-configured/i);
    expect(reply).toMatch(/Facebook and Instagram channels are not available/i);
    expect(reply).not.toMatch(/contact details listed/i);
  });

  it('catalog sync: rescan, no auto-sync promise', () => {
    const reply = saasCapabilityReply(
      'Does BurFlow sync my Shopify catalog automatically?', SAAS, KB) || '';
    expect(reply).toMatch(/rescanning|rescan/i);
    expect(reply).toMatch(/No automatic sync schedule is listed/i);
  });

  it('non-capability asks and non-SaaS tenants return null', () => {
    expect(saasCapabilityReply('What is the pricing?', SAAS, KB)).toBeNull();
    expect(saasCapabilityReply('Can I book a demo?', SAAS, KB)).toBeNull();
    expect(saasCapabilityReply('What analytics do you provide?',
      { vertical: 'pet', trialDemo: false }, WAG_KB)).toBeNull();
    expect(saasCapabilityReply('How many seats in Pro?',
      { vertical: 'pet', trialDemo: false }, WAG_KB)).toBeNull();
  });

  it('customer SaaS tenant without evidence: specific decline, no BurFlow facts', () => {
    const kb = '[Pricing] Basic $19/month. Growth $79/month.';
    const reply = saasCapabilityReply('What analytics do you provide?', SAAS, kb) || '';
    expect(reply).toMatch(/don't have analytics details listed/i);
    expect(reply).not.toMatch(/BurFlow|top journeys/i);
  });
});
