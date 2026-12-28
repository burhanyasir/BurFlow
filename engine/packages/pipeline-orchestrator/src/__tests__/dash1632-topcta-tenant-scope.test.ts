import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAdminAnalyticsReport } from '../admin-api';
import { buttonTelemetry } from '@conversation-engine/conversation-orchestrator';
import type { SessionRecord } from '@conversation-engine/session-store';

/**
 * dash1632 (sup1432 residual) — pipeline topCtaClicks tenant scope.
 * dash1432 labelled the leak (topCtaClicksTenantScoped:false) but the
 * per-tenant GET /admin/analytics report still shipped every tenant's
 * button events because buttonTelemetry had no tenant dimension and
 * the brain recording paths never tagged one. This slice tags events
 * at record time and scopes the report to the requesting tenant.
 * Untagged (legacy / tenant-less) events must never be attributed to
 * a tenant; the no-tenant builder call keeps the honest global label.
 */
function makeSession(tenantId = 'tA'): SessionRecord {
  return {
    sessionId: 's1',
    tenantId,
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    stateMachine: 'default',
    sequenceCounter: 1,
    state: JSON.stringify({
      conversationIntel: {
        turns: [{ message: 'Hi', response: 'Hello', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }],
        persona: 'ceo', funnelStage: 'decision', currentStage: 'decision',
        customerTemperature: 'hot', trustLevel: 'high', buyingIntentDetected: false,
        objections: [], qualificationState: {}, repeatedPhraseCount: 0, topics: [], goalsAchieved: [],
      },
    }),
  } as SessionRecord;
}

const rec = buttonTelemetry as any;

describe('pipeline topCtaClicks tenant scope (dash1632)', () => {
  beforeEach(() => { buttonTelemetry.reset(); });

  it('scoped report shows only the requesting tenant buttons, labelled scoped', () => {
    rec.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    rec.recordClicked('btn-a', 'A', 'sales', 's1', 1, 'tA');
    rec.recordShown('btn-b', 'B', 'sales', 's2', 1, 'tB');
    rec.recordClicked('btn-b', 'B', 'sales', 's2', 1, 'tB');
    const report: any = (buildAdminAnalyticsReport as any)([makeSession('tA')], 1, 'tA');
    expect(report.topCtaClicks.map((b: any) => b.buttonId)).toEqual(['btn-a']);
    expect(report.topCtaClicksTotal).toBe(1);
    expect(report.topCtaClicksTenantScoped).toBe(true);
  });

  it('same buttonId across tenants counts only own shown/clicked/ctr', () => {
    for (let i = 0; i < 4; i++) rec.recordShown('btn-x', 'X', 'sales', 's1', 1, 'tA');
    rec.recordClicked('btn-x', 'X', 'sales', 's1', 1, 'tA');
    for (let i = 0; i < 10; i++) {
      rec.recordShown('btn-x', 'X', 'sales', 's2', 1, 'tB');
      rec.recordClicked('btn-x', 'X', 'sales', 's2', 1, 'tB');
    }
    const report: any = (buildAdminAnalyticsReport as any)([makeSession('tA')], 1, 'tA');
    expect(report.topCtaClicks).toHaveLength(1);
    expect(report.topCtaClicks[0].shown).toBe(4);
    expect(report.topCtaClicks[0].clicked).toBe(1);
    expect(report.topCtaClicks[0].ctr).toBe(25);
  });

  it('untagged legacy events are never attributed to a tenant', () => {
    buttonTelemetry.recordShown('btn-legacy', 'L', 'sales', 's0', 1);
    buttonTelemetry.recordClicked('btn-legacy', 'L', 'sales', 's0', 1);
    const report: any = (buildAdminAnalyticsReport as any)([makeSession('tA')], 1, 'tA');
    expect(report.topCtaClicks).toEqual([]);
    expect(report.topCtaClicksTotal).toBe(0);
    expect(report.topCtaClicksTenantScoped).toBe(true);
  });

  it('no-tenant builder call stays global and honestly labelled unscoped (dash1432 pin)', () => {
    rec.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    rec.recordShown('btn-b', 'B', 'sales', 's2', 1, 'tB');
    const report: any = buildAdminAnalyticsReport([makeSession('tA')]);
    expect(report.topCtaClicksTotal).toBe(2);
    expect(report.topCtaClicksTenantScoped).toBe(false);
  });

  it('snapshot(tenantId) filters; snapshot() stays global', () => {
    rec.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    rec.recordShown('btn-b', 'B', 'sales', 's2', 1, 'tB');
    buttonTelemetry.recordShown('btn-legacy', 'L', 'sales', 's0', 1);
    const scoped = (buttonTelemetry as any).snapshot('tB');
    expect(Object.keys(scoped.byButton)).toEqual(['btn-b']);
    expect(scoped.totalEvents).toBe(1);
    expect(Object.keys(buttonTelemetry.snapshot().byButton).sort())
      .toEqual(['btn-a', 'btn-b', 'btn-legacy']);
  });

  it('route and brain recording paths thread tenantId (wiring pin)', () => {
    const adminApi = readFileSync(join(__dirname, '..', 'admin-api.ts'), 'utf8');
    expect(adminApi).toContain('buildAdminAnalyticsReport(sessions, total, tenantId)');
    const brain = readFileSync(
      join(__dirname, '..', '..', '..', 'conversation-orchestrator', 'src', 'conversation-brain.ts'),
      'utf8',
    );
    expect(brain).toContain('recordClicked(buttonId, buttonId, undefined, undefined, memory.turnCount + 1, tenantId)');
    expect(brain).toContain('recordIgnored(buttonId, buttonId, undefined, undefined, memory.turnCount + 1, tenantId)');
    expect(brain).toContain('recordShown(button.id, button.label, button.category, undefined, memory.turnCount + 1, tenantId)');
  });
});
