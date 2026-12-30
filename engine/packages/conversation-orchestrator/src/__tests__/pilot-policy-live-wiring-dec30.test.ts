import { describe, expect, it, beforeEach } from 'vitest';
import {
  guardBundleAnswer, applyFactChange, suppressedFactKeys, pendingFactChanges,
  approveFactChange, clearFactChangesForTest, safeUnavailableClientCode,
  classifyUnavailable,
} from '../pilot-policy';

// Slice B live wiring: bundle prove-or-suppress on the answer path,
// fact-change publish vs suppress+queue, unavailable reason codes.
const KB_FULL = '[Products] Cooling Vest — £59.95 including VAT. 2-Pack — £99.95 including VAT. Sale ends 31 Dec. Annual plan £470 billed annually.';
const KB_PRICE_ONLY = '[Products] Cooling Vest — £59.95. 2-Pack — £99.95.';

describe('guardBundleAnswer (live answer path)', () => {
  beforeEach(() => clearFactChangesForTest());

  it('proven price+VAT+sale bundle passes unchanged', () => {
    const answer = '3 vests would be £159.90 in total including VAT — £99.95 + £59.95 = £159.90, sale ends 31 Dec.';
    const v = guardBundleAnswer({ answer, question: 'price for 3 vests including VAT, sale kab tak?', kb: KB_FULL });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.answer).toBe(answer);
  });

  it('unproven VAT suppresses whole quote, no partial total leaks', () => {
    const v = guardBundleAnswer({
      answer: '3 vests would be £159.90 in total including VAT.',
      question: 'price for 3 vests including VAT?', kb: KB_PRICE_ONLY,
    });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.missing).toContain('vat');
      expect(v.message).not.toContain('159');
      expect(v.message).not.toContain('£');
    }
  });

  it('VAT polarity conflict (answer incl, KB plus) suppresses', () => {
    const v = guardBundleAnswer({
      answer: 'The chair is £100 including VAT.',
      question: 'chair price?', kb: '[Products] Chair — £100 plus VAT.',
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.missing).toContain('vat');
  });

  it('unproven sale date suppresses; proven sale date passes', () => {
    const bad = guardBundleAnswer({
      answer: 'The vest is £59.95, sale ends 15 Jan.',
      question: 'vest price, sale kab tak?', kb: KB_FULL,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.missing).toContain('sale date');
    const good = guardBundleAnswer({
      answer: 'The vest is £59.95 including VAT, sale ends 31 Dec.',
      question: 'vest price?', kb: KB_FULL,
    });
    expect(good.ok).toBe(true);
  });

  it('unproven condition (billed annually) suppresses; proven passes', () => {
    const bad = guardBundleAnswer({
      answer: 'Pro is £470 billed annually.',
      question: 'annual price?', kb: '[Plans] Pro £49 per month.',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.missing).toContain('condition');
    const good = guardBundleAnswer({
      answer: 'Pro is £470 billed annually.',
      question: 'annual price?', kb: KB_FULL,
    });
    expect(good.ok).toBe(true);
  });

  it('plain proven price with no VAT/sale/condition asserted passes (non-VAT tenant not broken)', () => {
    const v = guardBundleAnswer({
      answer: '3 vests would be A$159.90 in total — A$99.95 + A$59.95 = A$159.90.',
      question: '3 vest ka total kitna hoga?',
      kb: '[Products] Vest A$59.95. 2-Pack A$99.95.',
    });
    expect(v.ok).toBe(true);
  });

  it('requireVat tenant: price quote without proven VAT suppresses', () => {
    const v = guardBundleAnswer({
      answer: 'The vest is £59.95.',
      question: 'vest price?', kb: KB_PRICE_ONLY, requireVat: true,
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.missing).toContain('vat');
  });

  it('no money quoted => no bundle, passes; stale sale date alone suppresses', () => {
    const v = guardBundleAnswer({
      answer: 'Sale ends 31 Dec, sizes S to XL are listed.',
      question: 'sale kab tak?', kb: KB_FULL,
    });
    expect(v.ok).toBe(true);
    const stale = guardBundleAnswer({
      answer: 'Sale ends 22 Dec, sizes S to XL are listed.',
      question: 'sale kab tak?', kb: KB_FULL,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.missing).toContain('sale date');
  });

  it('derived saving amount (unlisted) does not suppress a proven bundle', () => {
    const v = guardBundleAnswer({
      answer: 'Pro is £470 billed annually, a saving of £118 against monthly.',
      question: 'annual price?', kb: KB_FULL,
    });
    expect(v.ok).toBe(true);
  });

  it('suppressed fact (scan change pending) suppresses the quote', () => {
    applyFactChange({ tenantId: 't1', factKey: 'price', source: 'scan', newValue: '£64.95' });
    const v = guardBundleAnswer({
      answer: 'The vest is £59.95 including VAT.',
      question: 'vest price?', kb: KB_FULL,
      suppressedFacts: suppressedFactKeys('t1'),
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.missing).toContain('price');
  });
});

describe('fact-change routing interface', () => {
  beforeEach(() => clearFactChangesForTest());

  it('store-api publishes immediately and clears suppression', () => {
    applyFactChange({ tenantId: 't1', factKey: 'price', source: 'scan', newValue: '£64.95' });
    expect(suppressedFactKeys('t1')).toContain('price');
    const action = applyFactChange({ tenantId: 't1', factKey: 'price', source: 'store-api', newValue: '£64.95' });
    expect(action).toBe('publish');
    expect(suppressedFactKeys('t1')).not.toContain('price');
    expect(pendingFactChanges('t1')).toHaveLength(0);
  });

  it('scan suppresses at once and queues for owner approval via injected queue', () => {
    const queued: any[] = [];
    const action = applyFactChange(
      { tenantId: 't2', factKey: 'sale date', source: 'scan', newValue: '15 Jan' },
      { enqueue: (c) => { queued.push(c); } },
    );
    expect(action).toBe('suppress-and-queue');
    expect(suppressedFactKeys('t2')).toContain('sale date');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ tenantId: 't2', factKey: 'sale date', source: 'scan' });
    expect(pendingFactChanges('t2')).toHaveLength(1);
    // Owner approval publishes the queued fact.
    expect(approveFactChange('t2', 'sale date')).toBe(true);
    expect(suppressedFactKeys('t2')).not.toContain('sale date');
    expect(pendingFactChanges('t2')).toHaveLength(0);
  });

  it('upload suppresses+queues, owner publishes; tenants isolated', () => {
    expect(applyFactChange({ tenantId: 't3', factKey: 'vat', source: 'upload' })).toBe('suppress-and-queue');
    expect(applyFactChange({ tenantId: 't4', factKey: 'vat', source: 'owner' })).toBe('publish');
    expect(suppressedFactKeys('t3')).toContain('vat');
    expect(suppressedFactKeys('t4')).not.toContain('vat');
  });
});

describe('unavailable reason codes', () => {
  it('classifies live failure shapes incl chat deadline', () => {
    expect(classifyUnavailable(new Error('chat deadline 12000ms exceeded'))).toBe('provider-timeout');
    expect(classifyUnavailable({ status: 429, message: 'rate limit sk-secret' })).toBe('provider-429');
    expect(classifyUnavailable(new Error('monthly quota exceeded'))).toBe('quota');
    expect(classifyUnavailable(new Error('ECONNRESET'))).toBe('provider-down');
    expect(classifyUnavailable(new Error('postgres pool timeout acquiring client'))).toBe('database');
    expect(classifyUnavailable(new Error('server restarting'))).toBe('restart');
  });

  it('client code is coarse and never carries the internal detail', () => {
    expect(safeUnavailableClientCode('provider-429')).toBe('rate_limited');
    expect(safeUnavailableClientCode('quota')).toBe('rate_limited');
    expect(safeUnavailableClientCode('provider-timeout')).toBe('timeout');
    expect(safeUnavailableClientCode('cold-start')).toBe('warming_up');
    expect(safeUnavailableClientCode('database')).toBe('temporarily_unavailable');
    expect(safeUnavailableClientCode('provider-down')).toBe('temporarily_unavailable');
    expect(safeUnavailableClientCode('unknown')).toBe('temporarily_unavailable');
  });
});
