import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { computeInsightTrends } from '../services/conversation-intel';

/**
 * dash0053 — Insight Trends fabricated "+100%" growth from a zero
 * previous period. pctChange returned 100 whenever prev===0 and
 * cur>0, so a brand-new tenant's first conversation, first handoff
 * and first buying-intent chat all read "↑ 100.0%" — the same
 * invented percent whether growth was 0→1 or 0→50. Percent change
 * from zero is undefined, not 100. The visitor-funnel comparison
 * already refuses this shape with null (deltaPct in
 * visitor-behavior); the trends table was the remaining surface.
 * Counts stay exact; only the change percent is refused.
 */

const DAY = 86_400_000;
const entry = (daysAgo: number, opts: { handoff?: boolean; text?: string } = {}) => ({
  conversation: {
    startedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
    sessionState: opts.handoff ? 'human_takeover' : 'ai_managed',
    takeoverAt: opts.handoff ? new Date(Date.now() - daysAgo * DAY).toISOString() : null,
    status: 'active',
  } as any,
  messages: [
    { role: 'user', content: opts.text || 'hello there' },
    { role: 'assistant', content: 'hi, how can I help?' },
  ] as any,
  lead: null,
});

const byMetric = (trends: ReturnType<typeof computeInsightTrends>) =>
  Object.fromEntries(trends.map(t => [t.metric, t]));

describe('insight trend change refuses zero-base growth (dash0053)', () => {
  it('first-ever activity: change is null, counts exact, never +100%', () => {
    const trends = byMetric(computeInsightTrends(
      [entry(1, { handoff: true, text: 'I want to buy this, what is the price?' })],
      30,
    ));
    expect(trends['Conversations']).toMatchObject({ currentPeriod: 1, previousPeriod: 0, change: null });
    expect(trends['Messages']).toMatchObject({ currentPeriod: 2, previousPeriod: 0, change: null });
    expect(trends['Avg turns per conversation'].previousPeriod).toBe(0);
    expect(trends['Avg turns per conversation'].change).toBeNull();
    expect(trends['Human handoffs']).toMatchObject({ currentPeriod: 1, previousPeriod: 0, change: null });
    for (const t of Object.values(trends)) expect(t.change).not.toBe(100);
  });

  it('0→50 reads the same refusal as 0→1 (no invented magnitude)', () => {
    const many = Array.from({ length: 50 }, () => entry(2));
    const trends = byMetric(computeInsightTrends(many, 30));
    expect(trends['Conversations']).toMatchObject({ currentPeriod: 50, previousPeriod: 0, change: null });
  });

  it('both periods zero: honest 0 change', () => {
    const trends = byMetric(computeInsightTrends([], 30));
    for (const t of Object.values(trends)) {
      expect(t.currentPeriod).toBe(0);
      expect(t.previousPeriod).toBe(0);
      expect(t.change).toBe(0);
    }
  });

  it('real previous base: exact percents unchanged', () => {
    // 2 previous (20d ago), 3 current (1d ago) → +50% conversations.
    const up = byMetric(computeInsightTrends(
      [entry(20), entry(20), entry(1), entry(1), entry(1)], 30,
    ));
    expect(up['Conversations']).toMatchObject({ currentPeriod: 3, previousPeriod: 2, change: 50 });
    // 4 previous, 1 current → -75%.
    const down = byMetric(computeInsightTrends(
      [entry(20), entry(20), entry(20), entry(20), entry(1)], 30,
    ));
    expect(down['Conversations']).toMatchObject({ currentPeriod: 1, previousPeriod: 4, change: -75 });
    // Drop to zero from a real base is a real -100%.
    const gone = byMetric(computeInsightTrends([entry(20), entry(20)], 30));
    expect(gone['Conversations']).toMatchObject({ currentPeriod: 0, previousPeriod: 2, change: -100 });
  });

  it('frontend honours null change instead of rendering a percent', () => {
    const fe = readFileSync(
      resolve(__dirname, '../../../../../frontend/src/pages/admin/insights/InsightsDashboard.tsx'),
      'utf8',
    );
    expect(fe).toContain('change: number | null');
    expect(fe).toContain('value === null');
    expect(fe).toContain('New');
  });
});
