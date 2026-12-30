import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { computeInsightTrends, insightTrendWindows } from '../services/conversation-intel';

/**
 * dash1353 — the Insights trend table ("How things are changing")
 * mislabelled its own measures three ways:
 *  - the window was unnamed ("this period / previous") although each
 *    period is only HALF the requested window (15d vs 15d at the
 *    default days=30), while the notes above it count the full
 *    30 days — the trend counts could never reconcile with them;
 *  - the intent-rate row shipped a percent (50 = 50%) rendered as a
 *    bare count beside real counts;
 *  - every increase rendered green, so more human handoffs — the
 *    one row where up is bad — read as good news, "New" included.
 * The server now ships each row's unit + polarity and the exact
 * window lengths; the page labels all three from that payload.
 */

const DAY = 86_400_000;
const entry = (daysAgo: number, opts: { handoff?: boolean; text?: string } = {}) => ({
  conversation: {
    startedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
    sessionState: opts.handoff ? 'human_takeover' : 'ai_managed',
    takeoverAt: opts.handoff ? new Date(Date.now() - daysAgo * DAY).toISOString() : null,
    lastTakeoverAt: opts.handoff ? new Date(Date.now() - daysAgo * DAY).toISOString() : null,
    status: 'active',
  } as any,
  messages: [
    { role: 'user', content: opts.text || 'hello there' },
    { role: 'assistant', content: 'hi, how can I help?' },
  ] as any,
  lead: null,
});

describe('insight trend rows carry unit + polarity (dash1353)', () => {
  it('intent rate is a percent, counts are counts, avg turns is an average', () => {
    const trends = computeInsightTrends(
      [entry(1, { text: 'I want to buy this, what is the price?' }), entry(20)],
      30,
    );
    const byMetric = Object.fromEntries(trends.map((t) => [t.metric, t]));
    expect(byMetric['Conversations'].unit).toBe('count');
    expect(byMetric['Messages'].unit).toBe('count');
    expect(byMetric['Avg turns per conversation'].unit).toBe('average');
    expect(byMetric['Buying intent rate'].unit).toBe('percent');
    expect(byMetric['Human handoffs'].unit).toBe('count');
    // The rate value itself is unchanged (1 of 1 current chats).
    expect(byMetric['Buying intent rate'].currentPeriod).toBe(100);
  });

  it('only human handoffs are lower-is-better', () => {
    const trends = computeInsightTrends([entry(1, { handoff: true })], 30, 'booking');
    for (const t of trends) {
      expect(t.lowerIsBetter).toBe(t.metric === 'Human handoffs');
    }
    // Per-kind intent wording keeps its percent unit (demo/booking).
    const intent = trends.find((t) => /intent rate$/.test(t.metric));
    expect(intent?.unit).toBe('percent');
  });

  it('window lengths are the two halves actually compared', () => {
    expect(insightTrendWindows(30)).toEqual({ currentDays: 15, previousDays: 15 });
    // Odd windows split unevenly — the label must say so, not "half".
    expect(insightTrendWindows(31)).toEqual({ currentDays: 15, previousDays: 16 });
    expect(insightTrendWindows(7)).toEqual({ currentDays: 3, previousDays: 4 });
  });

  it('route ships the window lengths and the page labels from them', () => {
    const route = readFileSync(
      resolve(__dirname, '../routes/admin-activation.ts'), 'utf8',
    );
    expect(route).toContain('currentPeriodDays');
    expect(route).toContain('previousPeriodDays');
    expect(route).toContain('insightTrendWindows(days)');

    const page = readFileSync(
      resolve(__dirname, '../../../../../frontend/src/pages/admin/insights/InsightsDashboard.tsx'),
      'utf8',
    );
    expect(page).toContain('insightTrendPeriodLabel');
    expect(page).toContain('insightTrendValueLabel');
    expect(page).toContain('insightTrendChangeTone');
    expect(page).toContain('lowerIsBetter');
  });
});
