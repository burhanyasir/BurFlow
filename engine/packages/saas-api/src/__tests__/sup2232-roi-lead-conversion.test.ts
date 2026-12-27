import { describe, it, expect } from 'vitest';
import { buildRoiReport, renderRoiReportText } from '../services/copilot-autopilot';

/**
 * sup2232: ROI report leadConversionPct could exceed 100%.
 * Period leads are not a subset of period conversations: demo-form,
 * manual/webhook and returning-visitor leads are created in the
 * period with no conversation started in it, so the emailed report
 * claimed e.g. "Leads captured: 3 (150% of conversations)".
 * Same honesty rule as the visitor funnel: a ratio over a base it
 * can exceed is null, never a >100% conversion.
 */
const NOW = new Date('2026-12-26T12:00:00.000Z');
const IN_PERIOD = '2026-12-25T12:00:00.000Z';

function entry(id: string) {
  return {
    conversation: {
      id, tenantId: 't', sessionId: `s-${id}`, startedAt: IN_PERIOD,
      messageCount: 2, status: 'active', sessionState: 'ai_managed',
    } as any,
    messages: [],
    lead: null,
  };
}
function lead(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, tenantId: 't', sessionId: `s-${id}`, qualificationStatus: 'new',
    leadScore: 10, buyingIntent: 'low', source: 'chat',
    createdAt: IN_PERIOD, updatedAt: IN_PERIOD, metadata: {}, ...extra,
  } as any;
}
function report(entries: any[], leads: any[]) {
  return buildRoiReport({
    entries, leads, periodDays: 7, avgDealValue: null,
    closeRatePct: null, monthlyCost: null, currency: 'USD', now: NOW,
  });
}

describe('sup2232 ROI lead conversion pct', () => {
  it('leads beyond period conversations read null, never >100%', () => {
    const r = report(
      [entry('c1'), entry('c2')],
      [lead('l1'), lead('l2', { source: 'demo_form' }), lead('l3', { source: 'manual' })],
    );
    expect(r.conversations).toBe(2);
    expect(r.leads).toBe(3);
    expect(r.leadConversionPct).toBeNull();
    const text = renderRoiReportText(r, 'Clinic');
    expect(text).toContain('Leads captured: 3');
    expect(text).not.toMatch(/150%|—% of conversations/);
  });

  it('leads with no period conversations read null (existing guard)', () => {
    const r = report([], [lead('l1')]);
    expect(r.leadConversionPct).toBeNull();
    expect(renderRoiReportText(r, 'Clinic')).not.toMatch(/—% of conversations/);
  });

  it('normal subset conversion still reports the real pct', () => {
    const r = report([entry('c1'), entry('c2'), entry('c3'), entry('c4')], [lead('l1')]);
    expect(r.leadConversionPct).toBe(25);
    expect(renderRoiReportText(r, 'Clinic')).toContain('Leads captured: 1 (25% of conversations)');
  });

  it('every conversation converting reads 100, not null', () => {
    const r = report([entry('c1')], [lead('l1')]);
    expect(r.leadConversionPct).toBe(100);
  });
});
