import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * dash0453-dec29 — daily visitors chart silently cuts its window.
 *
 * The summary API ships every day the 30-day window touches (31
 * daily buckets, dash1432) so the chart can account for the
 * "X visits in the last 30 days" headline. Both panels then slice
 * to the last 14 days with no window label: VisitorInsights heads
 * it only "Visitors each day" under the 30-day title, OwnerPowers
 * shows the bars with no heading at all under "visits in 30 days"
 * — the bars silently sum to less than the headline whenever any
 * visit landed 15-30 days ago.
 *
 * Worse on the tenant panel: the section renders only when the
 * last 14 days contain a visit (`daily.some(...)`), so a business
 * whose traffic stopped over two weeks ago loses the daily section
 * entirely — the decline to zero is invisible, and DayBars'
 * "No visits in the last 14 days." empty text is dead code.
 *
 * Fix: one shared core helper names the chart's actual window in
 * its heading on both surfaces, and the tenant section renders
 * whenever daily data shipped (empty state reachable), so a
 * zero-traffic last fortnight reads as measured zero, not missing.
 */
const FRONTEND = join(__dirname, '../../../../../frontend/src');

const day = (date: string, sessions: number) => ({ date, sessions, pageViews: sessions });

/** 31 buckets as shipped for a 30-day window; visits only early. */
const staleTraffic = [
  day('2026-11-29', 40),
  day('2026-11-30', 0),
  ...Array.from({ length: 29 }, (_, i) =>
    day(`2026-12-${String(i + 1).padStart(2, '0')}`, 0)),
];

describe('dash0453-dec29 daily chart window honesty', () => {
  it('chart names its real 14-day window when the API shipped 31 days', () => {
    const chart = (visitorCore as any).visitorDailyChart(staleTraffic);
    expect(chart).not.toBeNull();
    expect(chart.days).toHaveLength(14);
    expect(chart.heading).toContain('last 14 days');
  });

  it('stale traffic still yields a chart (zero last fortnight is data, not absence)', () => {
    const chart = (visitorCore as any).visitorDailyChart(staleTraffic);
    expect(chart.days.every((d: any) => d.sessions === 0)).toBe(true);
    expect(chart.heading).toContain('last 14 days');
  });

  it('short shipped series names its actual length, never invents 14', () => {
    const week = Array.from({ length: 7 }, (_, i) => day(`2026-12-2${i}`, i));
    const chart = (visitorCore as any).visitorDailyChart(week);
    expect(chart.days).toHaveLength(7);
    expect(chart.heading).toContain('last 7 days');
    expect(chart.heading).not.toContain('14');
  });

  it('no daily data renders no chart section', () => {
    expect((visitorCore as any).visitorDailyChart([])).toBeNull();
    expect((visitorCore as any).visitorDailyChart(null)).toBeNull();
    expect((visitorCore as any).visitorDailyChart(undefined)).toBeNull();
  });

  it('VisitorInsights renders the section from the shared helper, no recent-visit gate', () => {
    const src = readFileSync(join(FRONTEND, 'components/dash/VisitorInsights.tsx'), 'utf8');
    expect(src).toContain('visitorDailyChart');
    expect(src).not.toContain('daily.some');
    expect(src).not.toContain('slice(-14)');
    // Empty state must stay reachable for the stale-traffic shape.
    expect(src).toContain('No visits in the last 14 days.');
  });

  it('OwnerPowers labels the same chart window instead of bare bars', () => {
    const src = readFileSync(join(FRONTEND, 'pages/admin/owner/OwnerPowers.tsx'), 'utf8');
    expect(src).toContain('visitorDailyChart');
    expect(src).not.toContain('slice(-14)');
    expect(src).toContain('chart.heading');
  });
});
