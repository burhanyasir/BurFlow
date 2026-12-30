import { describe, expect, it } from 'vitest';
import {
  effectiveSaleWindow, formatSaleAutoExtendLines, formatSaleDateText,
  formatSaleTimeText, honestSaleWording, parseSaleAutoExtend,
} from '../services/sale-auto-extend';
import {
  formatSalePolicyRecord, parseSaleRecords, pickSaleRecord, saleStatusAt,
} from '../services/kb-data-integrity';

// Burhan order 2026-12-30: sale auto-extends every week. Anchor is
// the verified current end, Thu 31 Dec 2026 23:59 AEDT; periods
// roll Thu 7/14/21/28 Jan ... 23:59 Australia/Sydney.
const ANCHOR = '2026-12-31T23:59:00+11:00';
const weekly = { endsAt: ANCHOR, timezone: 'Australia/Sydney', autoExtend: 'weekly' as const };

describe('sale auto-extend weekly window', () => {
  it('before the anchor the first period is the anchor itself', () => {
    const w = effectiveSaleWindow(weekly, new Date('2026-12-30T10:00:00+11:00'));
    expect(w.status).toBe('active');
    expect(w.extensionsApplied).toBe(0);
    expect(formatSaleDateText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('31 Dec 2026');
  });
  it('rolls one week at a time past the anchor, still active', () => {
    const w = effectiveSaleWindow(weekly, new Date('2027-01-03T10:00:00+11:00'));
    expect(w.status).toBe('active');
    expect(w.extensionsApplied).toBe(1);
    expect(formatSaleDateText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('7 Jan 2027');
    expect(formatSaleTimeText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('11:59pm AEDT');
  });
  it('a month later it has rolled four periods, never ended', () => {
    const w = effectiveSaleWindow(weekly, new Date('2027-01-25T10:00:00+11:00'));
    expect(w.status).toBe('active');
    expect(w.extensionsApplied).toBe(4);
    expect(formatSaleDateText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('28 Jan 2027');
  });
  it('exact period-end instant is still that period; 1s later rolls', () => {
    const at = effectiveSaleWindow(weekly, new Date(ANCHOR));
    expect(at.extensionsApplied).toBe(0);
    expect(at.status).toBe('active');
    const after = effectiveSaleWindow(weekly, new Date(new Date(ANCHOR).getTime() + 1000));
    expect(after.extensionsApplied).toBe(1);
    expect(after.status).toBe('active');
  });
  it('keeps 23:59 local across the April DST change (AEDT -> AEST)', () => {
    // Thu 1 Apr 2027 is AEDT, Thu 8 Apr 2027 is AEST (DST ends 4 Apr).
    const w = effectiveSaleWindow(weekly, new Date('2027-04-05T10:00:00+10:00'));
    expect(formatSaleDateText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('8 Apr 2027');
    expect(formatSaleTimeText(w.effectiveEndsAt, 'Australia/Sydney')).toBe('11:59pm AEST');
  });
  it('hard cap stops the roll and ends the sale after it', () => {
    const capped = { ...weekly, autoExtendUntil: '2027-01-21T23:59:00+11:00' };
    const inside = effectiveSaleWindow(capped, new Date('2027-01-20T10:00:00+11:00'));
    expect(inside.status).toBe('active');
    expect(formatSaleDateText(inside.effectiveEndsAt, 'Australia/Sydney')).toBe('21 Jan 2027');
    const after = effectiveSaleWindow(capped, new Date('2027-01-22T10:00:00+11:00'));
    expect(after.status).toBe('ended');
    expect(after.capped).toBe(true);
  });
  it('fixed sale (no opt-in) is unchanged: ended after its end', () => {
    const fixed = effectiveSaleWindow(
      { endsAt: ANCHOR, timezone: 'Australia/Sydney' },
      new Date('2027-01-03T10:00:00+11:00'));
    expect(fixed.status).toBe('ended');
    expect(fixed.extensionsApplied).toBe(0);
    expect(fixed.autoExtend).toBeNull();
  });
  it('upcoming sale does not roll before it starts', () => {
    const w = effectiveSaleWindow(
      { ...weekly, startsAt: '2027-01-10T00:00:00+11:00' },
      new Date('2027-01-03T10:00:00+11:00'));
    expect(w.status).toBe('upcoming');
    expect(w.extensionsApplied).toBe(0);
  });
  it('generic tenant, other timezone: weekly roll in Europe/London', () => {
    const w = effectiveSaleWindow(
      { endsAt: '2027-01-15T23:59:00+00:00', timezone: 'Europe/London', autoExtend: 'weekly' },
      new Date('2027-01-20T10:00:00+00:00'));
    expect(w.status).toBe('active');
    expect(formatSaleDateText(w.effectiveEndsAt, 'Europe/London')).toBe('22 Jan 2027');
  });
});

describe('sale auto-extend parsing (published opt-in only)', () => {
  it('structured line opts in, structured none opts out', () => {
    expect(parseSaleAutoExtend('Sale auto-extends: weekly').autoExtend).toBe('weekly');
    expect(parseSaleAutoExtend('Sale auto-extends: none. Extended week to week sale')
      .autoExtend).toBeNull();
  });
  it('human banner sentence opts in', () => {
    const banner = 'Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT';
    expect(parseSaleAutoExtend(banner).autoExtend).toBe('weekly');
  });
  it('one-off extension and negated extension never opt in', () => {
    expect(parseSaleAutoExtend('Christmas Sale extended until 31 Jan 2027.').autoExtend)
      .toBeNull();
    expect(parseSaleAutoExtend('The sale will not be extended week to week.').autoExtend)
      .toBeNull();
    expect(parseSaleAutoExtend('Sale ends 31 Dec 2026.').autoExtend).toBeNull();
  });
  it('structured cap is read; lines round-trip', () => {
    const parsed = parseSaleAutoExtend(
      'Sale auto-extends: weekly\nSale auto-extends until: 2027-03-31T23:59:00+11:00');
    expect(parsed.autoExtendUntil).toBe('2027-03-31T12:59:00.000Z');
    expect(formatSaleAutoExtendLines(parsed)).toEqual([
      'Sale auto-extends: weekly',
      'Sale auto-extends until: 2027-03-31T12:59:00.000Z',
    ]);
    expect(formatSaleAutoExtendLines({ autoExtend: null })).toEqual([]);
  });
});

describe('honest sale wording (no countdown, no fake deadline)', () => {
  it('rolling wording discloses the weekly extension beside the date', () => {
    const w = effectiveSaleWindow(weekly, new Date('2027-01-03T10:00:00+11:00'));
    const text = honestSaleWording({ name: 'Summer Sale', window: w, timezone: 'Australia/Sydney' });
    expect(text).toMatch(/current sale period runs until 7 Jan 2027, 11:59pm AEDT/);
    expect(text).toMatch(/extended week to week/);
    expect(text).toMatch(/not a final deadline/);
    expect(text).not.toMatch(/hurry|countdown|last chance|prices go back up|ends soon/i);
  });
  it('roman-urdu rolling wording discloses too', () => {
    const w = effectiveSaleWindow(weekly, new Date('2027-01-03T10:00:00+11:00'));
    const text = honestSaleWording({
      name: 'Summer Sale', window: w, timezone: 'Australia/Sydney', language: 'roman-urdu',
    });
    expect(text).toMatch(/7 Jan 2027/);
    expect(text).toMatch(/week to week extend/);
    expect(text).toMatch(/final deadline nahi/);
  });
});

describe('kb-data-integrity wiring', () => {
  const RECORD = [
    'Sale policy: Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT.',
    'Sale ends at: 2027-01-07T23:59:00+11:00',
    'Sale timezone: Australia/Sydney',
    'Sale auto-extends: weekly',
  ].join('\n');
  it('structured record parses auto-extend and stays active past anchor', () => {
    const [record] = parseSaleRecords(RECORD);
    expect(record.autoExtend).toBe('weekly');
    expect(saleStatusAt(record, new Date('2027-01-20T10:00:00+11:00'))).toBe('active');
    const picked = pickSaleRecord(RECORD, new Date('2027-01-20T10:00:00+11:00'));
    expect(picked?.status).toBe('active');
  });
  it('formatSalePolicyRecord emits the structured auto-extend line', () => {
    const out = formatSalePolicyRecord(
      'Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT',
      new Date('2026-12-30T10:00:00+11:00'));
    expect(out).toMatch(/Sale ends at: 2027-01-07T23:59:00\+11:00/);
    expect(out).toMatch(/Sale auto-extends: weekly/);
  });
  it('fixed record formatting is unchanged (no invented extension)', () => {
    const out = formatSalePolicyRecord(
      'Christmas Sale ends 31 Dec 2026 — 11:59pm AEDT',
      new Date('2026-12-30T10:00:00+11:00'));
    expect(out).not.toMatch(/auto-extends/);
  });
});
