import { describe, expect, it } from 'vitest';
import { composePlanPricingReply } from '../advanced-sales';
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
