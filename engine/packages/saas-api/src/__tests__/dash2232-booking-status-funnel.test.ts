import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash2232 — the engagement funnel's booking stage counted every
 * stored booking copy regardless of status.
 *
 * A booking the owner declined, a visitor-cancelled request, the
 * 'cancelled' tombstone chat writes when a visitor abandons a draft
 * (metadata.booking with no bookingRequests), and an unfinished
 * 'collecting' draft all read as a booking in the dashboard funnel —
 * the booking-side twin of a refunded order resurrecting as Bought
 * (dash2032). The booking list (collectBookings) only shows valid
 * lifecycle statuses and the copilot report only counts
 * requested/confirmed, so the funnel disagreed with both.
 *
 * Counted: requested / confirmed / completed / no_show (a real
 * booking existed in the window). Not counted: declined /
 * cancelled / collecting / unknown or missing status.
 */
describe('booking stage status gate (dash2232)', () => {
  it('declined/cancelled/collecting bookings do not count; live and completed ones do', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'bk2232@test.example', password: 'password123', name: 'BK' });
      const tenantId = tenants.create({ name: 'Clinic 2232', ownerId: owner.id }).id;
      const now = new Date();
      const nowIso = now.toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'clinic', ?, ?)`,
      ).run(tenantId, nowIso, nowIso);

      const leadRepo = new LeadRepository(db);
      const mkLead = (label: string, metadata: any) => leadRepo.create({
        tenantId, sessionId: `chat-${label}`, email: `${label}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata,
      }).id;
      const req = (status: string) => ({
        bookingRequests: [{ id: `bk-${status}`, kind: 'appointment', status, requestedAt: nowIso }],
      });

      mkLead('requested', req('requested'));
      mkLead('confirmed', req('confirmed'));
      mkLead('completed', req('completed'));
      mkLead('noshow', req('no_show'));
      mkLead('declined', req('declined'));
      mkLead('cancelled', req('cancelled'));
      // Abandoned-draft tombstone: metadata.booking only, no list.
      mkLead('tombstone', { booking: { id: 'bk-tomb', kind: 'appointment', status: 'cancelled', requestedAt: nowIso } });
      // Unfinished draft copy and a statusless legacy copy.
      mkLead('collecting', { booking: { id: 'bk-col', kind: 'appointment', status: 'collecting', requestedAt: nowIso } });
      mkLead('statusless', { bookingRequests: [{ id: 'bk-none', kind: 'appointment', requestedAt: nowIso }] });
      // One lead, declined first request then a live re-booking: counts once.
      mkLead('rebooked', {
        bookingRequests: [
          { id: 'bk-old', kind: 'appointment', status: 'declined', requestedAt: nowIso },
          { id: 'bk-new', kind: 'appointment', status: 'requested', requestedAt: nowIso },
        ],
      });

      const funnel = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      const booking = funnel.engagementFunnel.stages.find((s) => s.type === 'booking');
      // requested + confirmed + completed + no_show + rebooked = 5.
      expect(booking?.count).toBe(5);
    } finally {
      db.close();
    }
  });
});
