import { describe, it, expect, beforeEach } from 'vitest';
import { buildAdminAnalyticsReport } from '../admin-api';
import { buttonTelemetry } from '@conversation-engine/conversation-orchestrator';
import type { SessionRecord } from '@conversation-engine/session-store';

/**
 * dash1432 — pipeline admin analytics coverage honesty.
 * GET /api/admin/analytics (pipeline-orchestrator) presented capped
 * aggregates as exact totals:
 *  - topObjections sliced to 5 kinds, topCtaClicks to 10 buttons,
 *    with no total saying how many kinds/buttons exist (the saas-api
 *    conversation-intel report already carries topObjectionsTotal /
 *    topCtaClicksTotal since dash1153; this report never got them).
 *  - the route loads only the first 500 sessions and discards
 *    listSessions' total, so totalSessions (sessions WITH intel,
 *    inside that window) read as the tenant's exact session count.
 *  - topCtaClicks comes from the process-global buttonTelemetry
 *    singleton, which has no tenant dimension at all — a per-tenant
 *    report silently included every other tenant's button events
 *    with nothing labelling the scope.
 *  - avgLeadScore / avgConversationScore summed only sessions that
 *    carry a numeric score but divided by ALL intel sessions, so a
 *    tenant with one scored chat at 90 and nine unscored read 9.
 */
function makeSession(intel: Record<string, unknown> | null, id = 's1'): SessionRecord {
  return {
    sessionId: id,
    tenantId: 't1',
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    stateMachine: 'default',
    sequenceCounter: 1,
    state: JSON.stringify(intel ? { conversationIntel: intel } : {}),
  } as SessionRecord;
}

function intel(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    turns: [{ message: 'Hi', response: 'Hello', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }],
    persona: 'ceo',
    funnelStage: 'decision',
    currentStage: 'decision',
    customerTemperature: 'hot',
    trustLevel: 'high',
    buyingIntentDetected: false,
    objections: [],
    qualificationState: {},
    repeatedPhraseCount: 0,
    topics: [],
    goalsAchieved: [],
    ...over,
  };
}

describe('pipeline admin analytics coverage (dash1432)', () => {
  beforeEach(() => {
    buttonTelemetry.reset();
  });

  it('topObjections carries the distinct-kind total behind the 5-cap', () => {
    const kinds = ['pricing', 'timing', 'trust', 'features', 'support', 'contract'];
    const report: any = buildAdminAnalyticsReport([
      makeSession(intel({ objections: kinds })),
    ]);
    expect(report.topObjections).toHaveLength(5);
    expect(report.topObjectionsTotal).toBe(6);
  });

  it('topObjectionsTotal equals the list length when complete, 0 when empty', () => {
    const some: any = buildAdminAnalyticsReport([
      makeSession(intel({ objections: ['pricing', 'pricing', 'timing'] })),
    ]);
    expect(some.topObjections).toHaveLength(2);
    expect(some.topObjectionsTotal).toBe(2);
    const none: any = buildAdminAnalyticsReport([makeSession(intel())]);
    expect(none.topObjections).toEqual([]);
    expect(none.topObjectionsTotal).toBe(0);
  });

  it('topCtaClicks carries the distinct-button total behind the 10-cap and labels its global scope', () => {
    for (let i = 0; i < 12; i++) {
      buttonTelemetry.recordShown(`btn-${i}`, `B${i}`, 'sales', 's1', 1);
      buttonTelemetry.recordClicked(`btn-${i}`, `B${i}`, 'sales', 's1', 1);
    }
    const report: any = buildAdminAnalyticsReport([makeSession(intel())]);
    expect(report.topCtaClicks).toHaveLength(10);
    expect(report.topCtaClicksTotal).toBe(12);
    // buttonTelemetry has no tenant dimension: the report must not
    // present these as this tenant's buttons.
    expect(report.topCtaClicksTenantScoped).toBe(false);
  });

  it('session scan coverage: scanned vs tenant total vs with-intel denominator', () => {
    const sessions = [
      makeSession(intel(), 'a'),
      makeSession(intel(), 'b'),
      makeSession(null, 'c'),
    ];
    const report: any = (buildAdminAnalyticsReport as any)(sessions, 900);
    expect(report.scannedSessions).toBe(3);
    expect(report.sessionsTotal).toBe(900);
    expect(report.sessionsWithIntel).toBe(2);
    expect(report.totalSessions).toBe(2);
  });

  it('sessionsTotal is null (unknown, not invented) when the caller does not supply it or it is corrupt', () => {
    const unknown: any = buildAdminAnalyticsReport([makeSession(intel())]);
    expect(unknown.scannedSessions).toBe(1);
    expect(unknown.sessionsTotal).toBeNull();
    const corrupt: any = (buildAdminAnalyticsReport as any)([makeSession(intel())], 0);
    expect(corrupt.sessionsTotal).toBeNull();
    const exact: any = (buildAdminAnalyticsReport as any)([makeSession(intel())], 1);
    expect(exact.sessionsTotal).toBe(1);
  });

  it('score averages divide by scored sessions only, not every intel session', () => {
    const sessions = [
      makeSession(intel({ leadScore: 90, conversationScore: 80 }), 'a'),
      ...Array.from({ length: 9 }, (_, i) => makeSession(intel(), `u${i}`)),
    ];
    const report: any = buildAdminAnalyticsReport(sessions);
    expect(report.avgLeadScore).toBe(90);
    expect(report.avgConversationScore).toBe(80);
  });

  it('score averages stay 0 when no session carries a score', () => {
    const report: any = buildAdminAnalyticsReport([makeSession(intel())]);
    expect(report.avgLeadScore).toBe(0);
    expect(report.avgConversationScore).toBe(0);
  });
});
