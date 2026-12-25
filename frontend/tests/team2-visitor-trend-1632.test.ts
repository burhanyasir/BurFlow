// Run: node --test tests/team2-visitor-trend-1632.test.ts   (from frontend/)
//
// Team 2 2026-12-24 16:32 PKT — visitor/bought audit, next gap.
// The visitor-funnel API returns a previous-window comparison
// (totalSessionsDelta/Pct + per-stage stageDeltas, commerce types
// already gated server-side for booking/SaaS), but VisitorInsights
// only rendered the previous total: the owner could not see
// whether visits/chat/cart activity went up or down, or by how
// much. Reproduces below before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorTrendSummary } from '../src/lib/visitor-insights-core.ts';

const comparison = {
  days: 30,
  current: {
    totalSessions: 120,
    stages: [
      { type: 'page_view', events: 200, sessions: 110 },
      { type: 'product_view', events: 60, sessions: 50 },
      { type: 'add_to_cart', events: 20, sessions: 18 },
      { type: 'checkout_view', events: 8, sessions: 7 },
      { type: 'widget_open', events: 30, sessions: 25 },
      { type: 'message_sent', events: 15, sessions: 12 },
    ],
  },
  previous: {
    totalSessions: 100,
    stages: [
      { type: 'page_view', events: 170, sessions: 95 },
      { type: 'product_view', events: 70, sessions: 60 },
      { type: 'add_to_cart', events: 10, sessions: 9 },
      { type: 'checkout_view', events: 8, sessions: 7 },
      { type: 'widget_open', events: 20, sessions: 20 },
      { type: 'message_sent', events: 15, sessions: 12 },
    ],
  },
  stageDeltas: [
    { type: 'page_view', sessionsDelta: 15, sessionsDeltaPct: 15.8 },
    { type: 'product_view', sessionsDelta: -10, sessionsDeltaPct: -16.7 },
    { type: 'add_to_cart', sessionsDelta: 9, sessionsDeltaPct: 100 },
    { type: 'checkout_view', sessionsDelta: 0, sessionsDeltaPct: 0 },
    { type: 'widget_open', sessionsDelta: 5, sessionsDeltaPct: 25 },
    { type: 'message_sent', sessionsDelta: 0, sessionsDeltaPct: 0 },
  ],
  totalSessionsDelta: 20,
  totalSessionsDeltaPct: 20,
};

test('compact Home headline states direction and size, no invented %', () => {
  const s = visitorTrendSummary(comparison, 'store', 75, true);
  assert.ok(s);
  assert.equal(s.headline, 'Visits are up 20 (+20%) on the 30 days before.');
  assert.deepEqual(s.rows, []); // per-stage split is a full-report extra
});

test('full report adds per-stage change for a store', () => {
  const s = visitorTrendSummary(comparison, 'store', 75, false);
  assert.ok(s);
  assert.deepEqual(s.rows, [
    { label: 'Visited your website', display: '110 (was 95, +15 · +15.8%)' },
    { label: 'Looked at a product', display: '50 (was 60, −10 · −16.7%)' },
    { label: 'Added to cart', display: '18 (was 9, +9 · +100%)' },
    { label: 'Reached checkout', display: '7 (was 7, no change)' },
    { label: 'Opened the chat', display: '25 (was 20, +5 · +25%)' },
    { label: 'Sent a message', display: '12 (was 12, no change)' },
  ]);
});

test('booking/SaaS never see commerce trend rows, even if API leaked them', () => {
  for (const kind of ['booking', 'saas'] as const) {
    const s = visitorTrendSummary(comparison, kind, 75, false);
    assert.ok(s);
    const labels = s.rows.map((r) => r.label).join(' ');
    assert.doesNotMatch(labels, /product|cart|checkout/i, kind);
    assert.deepEqual(s.rows.map((r) => r.label),
      ['Visited your website', 'Opened the chat', 'Sent a message']);
  }
});

test('unknown kind: commerce rows only with recorded store events (rescue parity)', () => {
  const hidden = visitorTrendSummary(comparison, 'unknown', 0, false);
  assert.ok(hidden);
  assert.doesNotMatch(hidden.rows.map((r) => r.label).join(' '), /product|cart|checkout/i);
  const shown = visitorTrendSummary(comparison, 'unknown', 75, false);
  assert.ok(shown);
  assert.match(shown.rows.map((r) => r.label).join(' '), /Added to cart/);
});

test('down / flat / no-baseline headlines stay honest', () => {
  const down = visitorTrendSummary(
    { ...comparison, totalSessionsDelta: -30, totalSessionsDeltaPct: -25 },
    'booking', 0, true);
  assert.equal(down?.headline, 'Visits are down 30 (−25%) on the 30 days before.');
  const flat = visitorTrendSummary(
    { ...comparison, totalSessionsDelta: 0, totalSessionsDeltaPct: 0 },
    'booking', 0, true);
  assert.equal(flat?.headline, 'Visits are the same as the 30 days before.');
  // Previous window empty: pct is null server-side, never invent one.
  const fresh = visitorTrendSummary(
    { ...comparison, previous: { totalSessions: 0, stages: [] },
      totalSessionsDelta: 120, totalSessionsDeltaPct: null },
    'store', 75, true);
  assert.equal(fresh?.headline,
    'No visits in the 30 days before, so there is nothing to compare yet.');
  // Nothing in either window, or no comparison at all: render nothing.
  assert.equal(visitorTrendSummary(
    { ...comparison, current: { totalSessions: 0, stages: [] },
      previous: { totalSessions: 0, stages: [] },
      totalSessionsDelta: 0, totalSessionsDeltaPct: null },
    'store', 0, false), null);
  assert.equal(visitorTrendSummary(null, 'store', 0, false), null);
  assert.equal(visitorTrendSummary(undefined, 'store', 0, false), null);
});

test('VisitorInsights wires the trend on compact and full, incl. zero-visits', () => {
  const src = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url), 'utf8');
  assert.match(src, /visitorTrendSummary\(v\.comparison, kind, visitorStoreEventTotal\(v\), compact\)/);
  assert.match(src, /\{trend &&/);
});
