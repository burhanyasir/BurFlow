import { describe, it, expect } from 'vitest';
import {
  tasksFromLeads, performanceFromLeads, type AgentLead,
} from '../src/pages/admin/agent/workspace/agent-workspace-core';

const NOW = new Date('2027-01-01T12:00:00');

function lead(partial: Partial<AgentLead> & { crm?: Partial<AgentLead['crm']> }): AgentLead {
  const { crm, ...rest } = partial;
  return {
    id: 'lead-1',
    name: 'Test Lead',
    leadScore: 50,
    qualificationStatus: 'marketing_qualified',
    buyingIntent: 'medium',
    source: 'widget',
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2027-01-01T10:00:00.000Z',
    scoring: null,
    ...rest,
    crm: {
      stage: 'new',
      tags: [],
      assignedToUserId: 'agent-1',
      assignedToEmail: 'a@test.com',
      nextFollowUpAt: null,
      lastContactedAt: null,
      expectedValue: null,
      activity: [],
      ...crm,
    },
  };
}

describe('agent workspace tasks', () => {
  it('buckets follow-ups overdue/today/coming and skips won/lost', () => {
    const tasks = tasksFromLeads([
      lead({ id: 'a', crm: { nextFollowUpAt: '2026-12-30T09:00:00' } }),
      lead({ id: 'b', crm: { nextFollowUpAt: '2027-01-01T15:00:00' } }),
      lead({ id: 'c', crm: { nextFollowUpAt: '2027-01-03T09:00:00' } }),
      lead({ id: 'd', crm: { stage: 'won', nextFollowUpAt: '2027-01-01T09:00:00' } }),
      lead({ id: 'e' }),
    ], NOW);
    expect(tasks.map((t) => [t.leadId, t.bucket])).toEqual([
      ['a', 'overdue'], ['b', 'today'], ['c', 'coming'],
    ]);
  });

  it('task title comes from the latest note activity', () => {
    const tasks = tasksFromLeads([
      lead({
        crm: {
          nextFollowUpAt: '2027-01-01T15:00:00',
          activity: [
            { type: 'note', at: '2026-12-31T10:00:00.000Z', by: 'a@test.com', detail: 'Send Tom his quote' },
          ],
        },
      }),
    ], NOW);
    expect(tasks[0].title).toBe('Send Tom his quote');
  });
});

describe('agent workspace performance', () => {
  it('counts only this agent\'s cleared follow-ups, not scheduled ones', () => {
    const perf = performanceFromLeads([
      lead({
        crm: {
          activity: [
            { type: 'follow_up', at: '2027-01-01T09:00:00.000Z', by: 'a@test.com', detail: '2027-01-02T09:00:00.000Z' },
            { type: 'follow_up', at: '2027-01-01T10:00:00.000Z', by: 'a@test.com', detail: '(cleared)' },
            { type: 'follow_up', at: '2027-01-01T10:30:00.000Z', by: 'b@test.com', detail: '(cleared)' },
          ],
        },
      }),
    ], 'a@test.com', NOW);
    expect(perf.followUpsDoneThisWeek).toBe(1);
  });

  it('won this week + value from recorded/expected only', () => {
    const perf = performanceFromLeads([
      lead({
        id: 'w1',
        crm: {
          stage: 'won',
          expectedValue: { amount: 240, currency: 'USD' },
          activity: [{ type: 'stage', at: '2026-12-31T10:00:00.000Z', by: 'a@test.com', detail: 'qualified -> won' }],
        },
      }),
      lead({ id: 'open', crm: { stage: 'contacted' } }),
    ], 'a@test.com', NOW);
    expect(perf.wonThisWeek).toBe(1);
    expect(perf.wonValueLabel).toBe('USD 240');
    expect(perf.openLeads).toBe(1);
    expect(perf.recentWins.map((l) => l.id)).toEqual(['w1']);
    expect(perf.activityPerDay).toHaveLength(7);
  });
});
