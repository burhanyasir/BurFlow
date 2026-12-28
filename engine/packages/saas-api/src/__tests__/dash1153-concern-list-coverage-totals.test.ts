// dash1153 — Results "concerns" list coverage totals. aggregateAnalytics
// caps topObjections at 5 but detectObjections has 6 distinct concern
// kinds, so a tenant whose chats raised all six silently lost the 6th
// concern with no total shipped for the dashboard to disclose the cut
// (same class as dash0953 entry/exit/journey totals). The payload must
// ship the distinct total before the cap; complete lists total=length.
import { describe, expect, it } from 'vitest';
import { aggregateAnalytics } from '../services/conversation-intel';

const entry = (text: string) => ({
  conversation: { status: 'active' } as any,
  messages: [{ role: 'user', content: text }] as any,
  lead: null,
});

// One phrase per OBJECTION_PATTERNS kind, no cross-triggering words.
const SIX_CONCERNS = [
  'the price is expensive',
  'integration setup worries me',
  'it feels slow and laggy',
  'the page is broken with a bug',
  'security and privacy matter',
  'I want a human agent',
];

describe('dash1153 concern-list coverage totals', () => {
  it('all six concern kinds: list capped at 5, total ships 6', () => {
    const out = aggregateAnalytics(SIX_CONCERNS.map(entry));
    expect(out.topObjections).toHaveLength(5);
    expect((out as any).topObjectionsTotal).toBe(6);
  });

  it('complete list: total equals shipped length (note stays silent)', () => {
    const out = aggregateAnalytics(SIX_CONCERNS.slice(0, 3).map(entry));
    expect(out.topObjections).toHaveLength(3);
    expect((out as any).topObjectionsTotal).toBe(3);
  });

  it('empty: totals are honest zeroes, cta list/total agree', () => {
    const out = aggregateAnalytics([]);
    expect(out.topObjections).toEqual([]);
    expect((out as any).topObjectionsTotal).toBe(0);
    expect(out.topCtaClicks).toEqual([]);
    expect((out as any).topCtaClicksTotal).toBe(0);
  });
});
