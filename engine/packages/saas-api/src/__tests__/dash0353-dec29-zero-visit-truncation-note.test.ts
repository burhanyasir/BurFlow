import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * dash0353-dec29 — zero-visit branch drops the partial-count note.
 *
 * The recorded lead/booking/bought counts and the order-feed counts
 * come from bounded scans that are independent of visitor sessions:
 * a clinic/store can have >5,000 leads active (or a truncated order
 * feed) while totalSessions is still 0 (chat/API/manual leads, no
 * tracked page views). VisitorInsights then takes its total===0
 * branch, which renders recordedOutcomeRows + revenue as exact and
 * never renders visitorTruncationNote — the note only exists inside
 * the total>0 funnel block. OwnerPowers renders it unconditionally.
 * Worse, when every outcome sits in the unscanned older leads the
 * scanned counts read 0, recordedOutcomes is empty, and the panel
 * says only "No visits recorded yet" — real bookings/sales hidden
 * behind a partial scan presented as nothing.
 *
 * Fix: render the shared truncation note in the zero-visit branch
 * too, unconditionally (not nested under recorded outcomes).
 */
const FRONTEND = join(__dirname, '../../../../../frontend/src');

const zeroVisitTruncated = {
  totalSessions: 0,
  engagementFunnel: {
    stages: [
      { type: 'lead', count: 5000 },
      { type: 'booking', count: 12 },
      { type: 'purchase', count: 3 },
    ],
    recordedTruncated: true,
    recordedScannedLeads: 5000,
    recordedTotalLeads: 9000,
  },
  orderFeed: { orders: 3 },
};

describe('dash0353-dec29 zero-visit truncation honesty', () => {
  it('core note exists for a zero-session truncated summary', () => {
    const note = (visitorCore as any).visitorTruncationNote(zeroVisitTruncated);
    expect(note).toContain('5,000 of 9,000');
  });

  it('zero-visit branch still shows recorded booking/bought rows', () => {
    const rows = (visitorCore as any).recordedOutcomeRows(zeroVisitTruncated, 'booking');
    expect(rows).toContainEqual({ label: 'Asked to book', value: 12 });
    const storeRows = (visitorCore as any).recordedOutcomeRows(zeroVisitTruncated, 'store');
    expect(storeRows).toContainEqual({ label: 'Bought (orders reported)', value: 3 });
  });

  it('VisitorInsights zero-visit branch renders the truncation note', () => {
    const src = readFileSync(join(FRONTEND, 'components/dash/VisitorInsights.tsx'), 'utf8');
    const zeroStart = src.indexOf('{total === 0 ? (');
    const elseStart = src.indexOf(') : (', zeroStart);
    expect(zeroStart).toBeGreaterThan(-1);
    expect(elseStart).toBeGreaterThan(zeroStart);
    const zeroBranch = src.slice(zeroStart, elseStart);
    expect(zeroBranch).toContain('visitorTruncationNote(v)');
    // Not nested under recorded outcomes: a truncated scan whose
    // scanned window holds no outcome must still disclose.
    const noteAt = zeroBranch.indexOf('visitorTruncationNote(v)');
    const outcomesAt = zeroBranch.indexOf('recordedOutcomes.length > 0');
    expect(outcomesAt).toBeGreaterThan(-1);
    expect(noteAt).toBeLessThan(outcomesAt);
  });

  it('total>0 funnel branch keeps its truncation note', () => {
    const src = readFileSync(join(FRONTEND, 'components/dash/VisitorInsights.tsx'), 'utf8');
    const elseStart = src.indexOf(') : (', src.indexOf('{total === 0 ? ('));
    expect(src.slice(elseStart)).toContain('visitorTruncationNote(v)');
  });
});
