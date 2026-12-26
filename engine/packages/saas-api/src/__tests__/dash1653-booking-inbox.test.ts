import { describe, it, expect } from 'vitest';
import { getActionInbox } from '../services/action-inbox';

/**
 * dash1653: a pending booking request is a recorded booking row the
 * owner must decide — it shows in the bookings list and the visitor
 * funnel's booking stage regardless of the lead's CRM follow-up
 * state. The action inbox (bell + Home "Booking requests waiting"
 * tile) skipped the whole lead when its follow-up was completed /
 * snoozed or the lead was disqualified, so a visitor who booked
 * after the team closed/snoozed the follow-up never surfaced.
 * The count also counted leads, not requests: one lead with two
 * pending requests read "1 booking request waiting" while the
 * bookings list showed 2.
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

const pending = (id: string, requestedAt = '2026-12-26T10:00:00.000Z') => ({
  id, kind: 'appointment', status: 'requested',
  service: 'Checkup', date: '2026-12-28', time: '10:00', requestedAt,
});

describe('dash1653 pending booking requests in the action inbox', () => {
  it('surfaces pending bookings on snoozed/completed/disqualified leads and counts requests', () => {
    const leads = [
      lead('snoozed', {
        buying_intent: 'high',
        metadata: {
          followUp: { status: 'snoozed', snoozedUntil: '2027-01-05T00:00:00.000Z' },
          bookingRequests: [pending('bk-snoozed')],
        },
      }),
      lead('completed', {
        buying_intent: 'high',
        metadata: {
          followUp: { status: 'completed' },
          bookingRequests: [pending('bk-completed')],
        },
      }),
      lead('disqualified', {
        buying_intent: 'high', qualification_status: 'disqualified',
        metadata: { bookingRequests: [pending('bk-disqualified')] },
      }),
      // Two pending requests on one lead = two requests waiting,
      // matching the bookings list; a decided one does not count.
      lead('twice', {
        metadata: {
          bookingRequests: [
            pending('bk-a'),
            { ...pending('bk-b'), date: '2026-12-29' },
            { ...pending('bk-old'), status: 'confirmed' },
          ],
        },
      }),
      // Follow-up exclusions still apply to hot-lead follow-ups.
      lead('hot-snoozed', {
        buying_intent: 'high',
        metadata: { followUp: { status: 'snoozed', snoozedUntil: '2027-01-05T00:00:00.000Z' } },
      }),
      lead('hot-disqualified', { buying_intent: 'high', qualification_status: 'disqualified' }),
    ];
    const inbox = getActionInbox(fakeDb('clinic', leads), 'tenant-1', {
      now: new Date('2026-12-26T12:00:00.000Z'),
    });
    expect(inbox.counts.booking).toBe(5);
    expect(inbox.counts.followup).toBe(0);
    const bookingItems = inbox.items.filter((i) => i.kind === 'booking');
    // One action item per lead (the decision queue), count is requests.
    expect(bookingItems).toHaveLength(4);
    // Item recency is the booking request time, not the old lead's.
    expect(bookingItems[0].createdAt).toBe('2026-12-26T10:00:00.000Z');
  });

  it('known store still gets no booking count/item (per-type gate)', () => {
    const leads = [
      lead('stray', {
        buying_intent: 'high',
        metadata: {
          followUp: { status: 'completed' },
          bookingRequests: [pending('bk-stray')],
        },
      }),
    ];
    const inbox = getActionInbox(fakeDb('ecommerce', leads), 'tenant-1', {
      now: new Date('2026-12-26T12:00:00.000Z'),
    });
    expect(inbox.counts.booking).toBe(0);
    expect(inbox.items.some((i) => i.kind === 'booking')).toBe(false);
  });
});
