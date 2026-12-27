import { describe, it, expect } from 'vitest';
import { getActionInbox } from '../services/action-inbox';

/**
 * sup0032 (Team 2): a hot lead the team already closed in the CRM
 * pipeline (stage won/lost) still appeared in the action inbox bell
 * as "Follow up — …" forever, inflating counts.followup/total.
 * Every other surface treats won/lost as closed: the pipeline open
 * check and overdue queue exclude them (lead-crm), lead scoring
 * stops freshness decay / reads lost as 0, and the follow-up
 * overdue reason never fires for them. Closing the deal must close
 * the bell item too — but a pending booking request on such a lead
 * is still a recorded booking awaiting a team decision (dash1653)
 * and must keep surfacing as a booking, never as a follow-up.
 */
function fakeDb(businessType: string, leads: any[]) {
  return {
    prepare(sql: string) {
      return {
        get: () => (sql.includes('onboarding_progress')
          ? { business_type: businessType }
          : { c: 0 }),
        all: () => (sql.includes('FROM leads') ? leads : []),
        run: () => undefined,
      };
    },
  } as any;
}

function lead(id: string, overrides: Record<string, any> = {}) {
  return {
    id,
    name: id,
    email: `${id}@example.com`,
    qualification_status: overrides.qualification_status || 'unqualified',
    lead_score: overrides.lead_score ?? 0,
    buying_intent: overrides.buying_intent || 'low',
    metadata: JSON.stringify(overrides.metadata || {}),
    created_at: overrides.created_at || '2026-12-01T00:00:00.000Z',
  };
}

describe('sup0032 closed (won/lost) leads in the action inbox', () => {
  it('won/lost hot leads are not follow-ups; open hot lead still is', () => {
    const leads = [
      lead('won-hot', {
        buying_intent: 'high', lead_score: 90,
        metadata: { crm: { stage: 'won' } },
      }),
      lead('lost-qualified', {
        qualification_status: 'sales_qualified', lead_score: 80,
        metadata: { crm: { stage: 'lost' } },
      }),
      lead('open-hot', {
        buying_intent: 'high', lead_score: 85,
        metadata: { crm: { stage: 'proposal' } },
      }),
      lead('plain-hot', { buying_intent: 'high', lead_score: 70 }),
    ];
    const inbox = getActionInbox(fakeDb('clinic', leads), 'tenant-1', {
      now: new Date('2026-12-27T00:32:00.000Z'),
    });
    expect(inbox.counts.followup).toBe(2);
    const followupIds = inbox.items
      .filter((i) => i.kind === 'followup')
      .map((i) => i.id)
      .sort();
    expect(followupIds).toEqual(['followup:open-hot', 'followup:plain-hot']);
    expect(inbox.total).toBe(2);
  });

  it('pending booking on a won lead still surfaces as booking, not follow-up', () => {
    const leads = [
      lead('won-booked', {
        buying_intent: 'high', lead_score: 90,
        metadata: {
          crm: { stage: 'won' },
          bookingRequests: [{
            id: 'bk-won', kind: 'appointment', status: 'requested',
            service: 'Checkup', date: '2026-12-28', time: '10:00',
            requestedAt: '2026-12-26T10:00:00.000Z',
          }],
        },
      }),
    ];
    const inbox = getActionInbox(fakeDb('clinic', leads), 'tenant-1', {
      now: new Date('2026-12-27T00:32:00.000Z'),
    });
    expect(inbox.counts.booking).toBe(1);
    expect(inbox.counts.followup).toBe(0);
    expect(inbox.items.map((i) => i.kind)).toEqual(['booking']);
  });
});
