import { describe, expect, it } from 'vitest';
import { buildCapabilityAnswer } from '../capability-sales';
import { storeScopeReply, dealsReply } from '../advanced-sales';
import { deterministicDecline } from '../tenant-grounding';

// Live chip audit 2026-12-18: every chip the widget shows must have
// a working answer, chip and typed, on both tenant shapes.
const HOMEPAGE_KB = [
  '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month',
  '[Features] BurFlow scans your website, learns your offers. '
    + 'Answers are grounded in your content with verified answers and honest declines. '
    + 'Lead capture. Embed with a widget snippet. Book a demo.',
].join('\n\n');

const WAG_KB = [
  '[Sale] Christmas Sale is on. Sale ends 20 Dec.',
  '[Products] Product: Wet/Wring/Wear Dog Cooling Vest | Price: A$59.95 | was A$84.95 sale | Free shipping Australia-wide.',
  '[Products] Product: Wet/Wring/Wear Dog Cooling Vest 2-Pack | Price: A$99.95 sale.',
  '[Policy] Closure of certain information to third parties, such as login integrations.',
].join('\n\n');

const storeCap = { vertical: 'pet', trialDemo: false, ordering: true };
const saasCap = { vertical: 'saas', trialDemo: true, ordering: false };

describe('homepage product-do chip', () => {
  it.each(['What does your product do?', 'What does it do?', 'What do you offer?'])(
    '"%s" gets a deterministic capability answer, not a decline', (msg) => {
      const reply = buildCapabilityAnswer(msg, HOMEPAGE_KB);
      expect(reply).toBeTruthy();
      expect(reply).toMatch(/AI sales agent/i);
      expect(reply).toMatch(/scans your website/i);
      expect(reply).not.toMatch(/don't have that/i);
    });
});

describe('store scope gate for SaaS-funnel wording', () => {
  it.each(['View Pricing', 'See Features', 'Start Free',
    'What integrations do you support?', 'Do you support API access?', 'integrations', 'API'])(
    '"%s" on a store is a clean scope answer, no policy dump', (msg) => {
      const reply = storeScopeReply(msg, storeCap);
      expect(reply).toMatch(/This is a store/);
      expect(reply).not.toMatch(/third parties|privacy/i);
    });

  it('never intercepts SaaS tenants or product questions', () => {
    expect(storeScopeReply('View Pricing', saasCap)).toBeNull();
    expect(storeScopeReply('What features does the cooling vest have?', storeCap)).toBeNull();
    expect(storeScopeReply('How much is the vest?', storeCap)).toBeNull();
  });
});

describe('deals chip on a store', () => {
  it.each(['Deals & discounts', 'Any deals?', 'current offers'])(
    '"%s" surfaces the live sale honestly, no invented code', (msg) => {
      const reply = dealsReply(msg, storeCap, WAG_KB);
      expect(reply).toMatch(/Christmas Sale/);
      expect(reply).toMatch(/A\$59\.95/);
      expect(reply).toMatch(/do not have a discount code/i);
    });

  it('no sale evidence: honest no-sale answer, never invented', () => {
    const reply = dealsReply('Deals & discounts', storeCap,
      '[Products] Product: Vest | Price: A$59.95.');
    expect(reply).toMatch(/do not have a current sale/i);
  });

  it('code asks and SaaS tenants stay with their own paths', () => {
    expect(dealsReply('Any discount code?', storeCap, WAG_KB)).toBeNull();
    expect(dealsReply('Deals & discounts', saasCap, WAG_KB)).toBeNull();
  });
});

describe('residuals 2026-12-18 evening', () => {
  it('deals sale-end phrase never leaks the next page fragment', () => {
    const kb = '[Sale] Christmas Sale. Sale ends 20 Dec — prices go back up after 11:59pm AEDT Privacy policy closure of certain information. Free shipping Australia-wide.';
    const reply = dealsReply('Deals & discounts', storeCap, kb);
    expect(reply).toMatch(/Christmas Sale/);
    expect(reply).not.toMatch(/Privacy polic/i);
    expect(reply).toMatch(/AEDT\)/);
  });

  it.each(['Which vets endorse your cooling vest?', 'Do vets recommend this vest?', 'Is the cooling vest vet approved?'])(
    '"%s" declines cleanly, no product dump', (msg) => {
      const reply = deterministicDecline(msg, WAG_KB + '\nSeek vet help if signs persist. Wet wring wear.');
      expect(reply).toMatch(/vet endorsement/i);
      expect(reply).not.toMatch(/A\$59\.95|Bundle/);
    });

  it('pet-product price on a SaaS KB declines the product, no plan dump', () => {
    const reply = deterministicDecline('dog cooling vest price?', HOMEPAGE_KB);
    expect(reply).toMatch(/don't have that product/i);
    expect(reply).not.toMatch(/Starter|\$29/);
  });

  it('vest price with listed vest price stays grounded (no decline)', () => {
    expect(deterministicDecline('dog cooling vest price?', WAG_KB)).toBeNull();
  });
});
