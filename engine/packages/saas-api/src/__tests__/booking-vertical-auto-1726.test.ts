import { describe, it, expect } from 'vitest';
import {
  advanceBooking, detectBookingIntent, bookingKindForBusinessType,
  bookingCtaLabel, bookingCardLabel, isClinicBusinessType, mismatchedBookingBlockedReply,
} from '../services/booking';
import { seedBookingCrm } from '../services/lead-crm';
import { bookingFollowupCopy, planFollowups, DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';
import { getActionInbox } from '../services/action-inbox';

// Batch B (1726): booking kind map store=none, mismatched-kind remap,
// services-vs-clinic wording, per-vertical CTA/card label, CRM
// seeding on booking, follow-up copy per kind with no confirm promise.
const NOW = new Date('2026-12-17T09:00:00.000Z');

describe('booking kind map: store = none', () => {
  it('maps every vertical to its one kind, stores to none', () => {
    expect(bookingKindForBusinessType('saas')).toBe('demo');
    expect(bookingKindForBusinessType('clinic')).toBe('appointment');
    expect(bookingKindForBusinessType('services')).toBe('appointment');
    expect(bookingKindForBusinessType('consulting')).toBe('appointment');
    expect(bookingKindForBusinessType('restaurant')).toBe('table');
    expect(bookingKindForBusinessType('real-estate')).toBe('viewing');
    expect(bookingKindForBusinessType('education')).toBe('counselling');
    for (const store of ['ecommerce', 'e-commerce store', 'pet', 'pet store', 'beauty', 'home', 'retail', 'shop']) {
      expect(bookingKindForBusinessType(store), store).toBe('none');
    }
    // Pet services are the exception inside the pet vertical.
    expect(bookingKindForBusinessType('pet services')).toBe('appointment');
    expect(bookingKindForBusinessType('pet grooming')).toBe('appointment');
    expect(bookingKindForBusinessType('dog training')).toBe('appointment');
    expect(bookingKindForBusinessType('')).toBeUndefined();
    expect(bookingKindForBusinessType('general')).toBeUndefined();
  });

  it('live gap1: WagBreeze pet tenant "Can I book an appointment?" opens no healthcare flow', () => {
    for (const type of ['pet', 'ecommerce']) {
      expect(detectBookingIntent('Can I book an appointment?', type), type).toBeNull();
      const turn = advanceBooking(null, 'Can I book an appointment?', { now: NOW, businessType: type });
      // Null = falls through to the normal answer path, which
      // declines/redirects to products/support for a store. No
      // doctor/insurance appointment flow may start here.
      expect(turn, type).toBeNull();
    }
    for (const phrase of ['Book a demo', 'Reserve a table', 'Schedule a viewing', 'Book counselling', 'I would like to book please']) {
      expect(detectBookingIntent(phrase, 'pet'), phrase).toBeNull();
      expect(advanceBooking(null, phrase, { now: NOW, businessType: 'ecommerce' }), phrase).toBeNull();
    }
  });

  it('a restored draft on a store tenant is dropped with a products/support redirect', () => {
    const first = advanceBooking(null, 'Book an appointment', { now: NOW });
    expect(first?.draft.kind).toBe('appointment');
    const dropped = advanceBooking(first!.draft, 'Ali Khan', { now: NOW, businessType: 'pet' });
    expect(dropped?.cancelled).toBe(true);
    expect(dropped?.reply).toContain('booking requests are not taken here');
    expect(dropped?.reply).toMatch(/products, prices, shipping and returns/);
    expect(dropped?.reply).not.toMatch(/doctor|insurance/i);
  });
});

describe('mismatched kind remaps to the tenant kind', () => {
  it.each([
    ['Book a demo', 'clinic', 'appointment'],
    ['Book an appointment', 'restaurant', 'table'],
    ['Book a demo', 'restaurant', 'table'],
    ['Book an appointment', 'saas', 'demo'],
    ['Schedule a viewing', 'education', 'counselling'],
    ['Book a demo class for maths', 'clinic', 'appointment'],
    ['Book counselling', 'real estate', 'viewing'],
    ['Book an appointment', 'education', 'counselling'],
  ])('%s on %s -> %s', (phrase, type, kind) => {
    expect(detectBookingIntent(phrase, type)).toEqual({ kind });
    expect(advanceBooking(null, phrase, { now: NOW, businessType: type })?.draft.kind).toBe(kind);
  });

  it('remapped request carries no other-vertical service detail', () => {
    const turn = advanceBooking(null, 'Reserve a table for 4 tomorrow at 8pm', { now: NOW, businessType: 'clinic' });
    expect(turn?.draft.kind).toBe('appointment');
    expect(turn?.draft.partySize).toBeUndefined();
    expect(turn?.draft.service || '').not.toMatch(/table for/i);
    const edu = advanceBooking(null, 'Book a demo class for maths tomorrow at 4pm', { now: NOW, businessType: 'clinic' });
    expect(edu?.draft.service || '').not.toMatch(/demo class/i);
  });

  it('a restored mismatched draft remaps and drops kind-specific detail', () => {
    const first = advanceBooking(null, 'Reserve a table for 4 tomorrow at 8pm', { now: NOW, businessType: 'restaurant' });
    expect(first?.draft).toMatchObject({ kind: 'table', partySize: 4 });
    const remapped = advanceBooking(first!.draft, 'Ali Khan', { now: NOW, businessType: 'clinic' });
    expect(remapped?.draft.kind).toBe('appointment');
    expect(remapped?.draft.partySize).toBeUndefined();
    expect(remapped?.draft.service).toBeUndefined();
    expect(remapped?.draft.name).toBe('Ali Khan');
  });

  it('unknown tenant type still follows the visitor wording', () => {
    expect(detectBookingIntent('Book a demo')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('Can I book an appointment?')).toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('Book a demo class')).toEqual({ kind: 'counselling' });
  });
});

describe('services vs clinic wording', () => {
  function servicePrompt(type: string) {
    let draft: any = null;
    for (const m of ['Book an appointment', 'Ali Khan', 'ali@example.com', 'tomorrow', '3pm']) {
      const turn = advanceBooking(draft, m, { now: NOW, businessType: type });
      draft = turn!.draft;
      if (m === '3pm') return turn!;
    }
    throw new Error('unreachable');
  }

  it('clinic keeps doctor/insurance/medical-history wording', () => {
    expect(isClinicBusinessType('dental clinic')).toBe(true);
    const first = advanceBooking(null, 'Book an appointment', { now: NOW, businessType: 'clinic' });
    expect(first?.reply).toContain('specific doctor or insurance cover');
    expect(servicePrompt('clinic').reply).toContain('no detailed medical history');
  });

  it('services/consultant/salon/pet-care get plain service wording', () => {
    for (const type of ['services', 'consulting', 'salon', 'pet services', 'legal']) {
      expect(isClinicBusinessType(type), type).toBe(false);
      const first = advanceBooking(null, 'Book an appointment', { now: NOW, businessType: type });
      expect(first?.reply, type).not.toMatch(/doctor|insurance|medical history/i);
      expect(first?.reply, type).toContain('not confirmed');
      expect(servicePrompt(type).reply, type).toBe('Which service is the appointment for?');
    }
  });

  it('patient/insurance qualification is clinic-only', () => {
    const msg = 'Book an appointment tomorrow at 3pm. I am a new patient with insurance. My name is Ali Khan, ali@example.com, haircut';
    const clinic = advanceBooking(null, msg, { now: NOW, businessType: 'clinic' });
    expect(clinic?.draft.qualification).toMatchObject({ patientType: 'new' });
    const salon = advanceBooking(null, msg, { now: NOW, businessType: 'salon' });
    expect(salon?.draft.qualification?.patientType).toBeUndefined();
    expect(salon?.draft.qualification?.insurance).toBeUndefined();
  });
});

describe('per-vertical CTA / card label', () => {
  it('labels match the kind, none for store/unknown', () => {
    expect(bookingCtaLabel('demo')).toBe('Book a demo');
    expect(bookingCtaLabel('appointment')).toBe('Book an appointment');
    expect(bookingCtaLabel('table')).toBe('Reserve a table');
    expect(bookingCtaLabel('viewing')).toBe('Schedule a viewing');
    expect(bookingCtaLabel('counselling')).toBe('Book counselling');
    expect(bookingCtaLabel(null)).toBeNull();
    expect(bookingCardLabel('demo')).toBe('Demo request');
    expect(bookingCardLabel('table')).toBe('Table reservation request');
    expect(bookingCardLabel('viewing')).toBe('Viewing request');
    expect(bookingCardLabel(null)).toBe('Booking request');
  });

  it('action inbox card title carries the per-kind label', () => {
    const leadRow = {
      id: 'lead1', name: 'Ali Khan', email: 'ali@example.com',
      qualification_status: 'sales_qualified', lead_score: 90, buying_intent: 'high',
      metadata: JSON.stringify({
        bookingRequests: [{
          id: 'b1', kind: 'viewing', status: 'requested', service: '3-bed house',
          date: '2026-12-20', time: '11:00', createdAt: NOW.toISOString(),
        }],
      }),
      created_at: NOW.toISOString(),
    };
    const db = {
      prepare(sql: string) {
        return {
          get: () => ({ c: 0 }),
          all: () => (sql.includes('FROM leads') ? [leadRow] : []),
          run: () => ({}),
        };
      },
    };
    const inbox = getActionInbox(db as any, 'tenant1', { now: NOW });
    expect(inbox.items[0].title).toBe('Viewing request — Ali Khan');
  });
});

describe('CRM seeding on booking', () => {
  it('seeds stage/tags/follow-up/activity on a fresh lead', () => {
    const crm = seedBookingCrm(null, { id: 'b1', kind: 'appointment', requestedAt: NOW.toISOString() }, NOW);
    expect(crm.stage).toBe('qualified');
    expect(crm.tags).toEqual(['booking', 'booking-appointment']);
    expect(crm.nextFollowUpAt).toBe(NOW.toISOString());
    expect(crm.lastContactedAt).toBeNull();
    expect(crm.activity).toHaveLength(1);
    expect(crm.activity[0].detail).toContain('awaiting team confirmation');
  });

  it('merge-only: team state preserved, won/lost reopens, no duplicate activity', () => {
    const prior = {
      crm: {
        stage: 'won', tags: ['vip'], assignedToUserId: 'u1', assignedToEmail: 'a@b.example',
        nextFollowUpAt: '2027-01-01T00:00:00.000Z', lastContactedAt: '2026-12-01T00:00:00.000Z',
        expectedValue: { amount: 500, currency: 'AUD' }, activity: [],
      },
    };
    const crm = seedBookingCrm(prior, { id: 'b2', kind: 'demo', requestedAt: NOW.toISOString() }, NOW);
    expect(crm.stage).toBe('qualified');
    expect(crm.tags).toEqual(['vip', 'booking', 'booking-demo']);
    expect(crm.assignedToUserId).toBe('u1');
    expect(crm.nextFollowUpAt).toBe('2027-01-01T00:00:00.000Z');
    expect(crm.lastContactedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(crm.expectedValue).toEqual({ amount: 500, currency: 'AUD' });
    const again = seedBookingCrm({ crm }, { id: 'b2', kind: 'demo', requestedAt: NOW.toISOString() }, NOW);
    expect(again.activity).toHaveLength(1);
    const proposal = seedBookingCrm(
      { crm: { stage: 'proposal', tags: [], activity: [] } },
      { id: 'b3', kind: 'table', requestedAt: NOW.toISOString() }, NOW,
    );
    expect(proposal.stage).toBe('proposal');
  });
});

describe('follow-up copy per kind, no confirm promise', () => {
  it.each(['demo', 'appointment', 'table', 'viewing', 'counselling', null])(
    'kind %s: not-confirmed copy, no slot/confirmation promise',
    (kind) => {
      const copy = bookingFollowupCopy(kind);
      expect(copy.line).toContain('not confirmed yet');
      expect(copy.line).not.toMatch(/I can confirm|confirm a slot|you(?:'re| are) booked|guaranteed/i);
      expect(copy.subject).toContain('request');
    },
  );

  it('planFollowups uses the pending booking kind for subject and draft', () => {
    const lead: any = {
      id: 'lead1', tenantId: 't1', sessionId: 's1', name: 'Ali Khan',
      email: 'ali@example.com', phone: undefined, company: undefined,
      qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
      source: 'chat',
      metadata: {
        bookingRequests: [{ id: 'b1', kind: 'table', status: 'requested', date: '2026-12-20', time: '20:00' }],
      },
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
    };
    const { due } = planFollowups(
      [{ lead, conversation: null, messages: [] }],
      DEFAULT_AUTOPILOT_CONFIG.followup,
      NOW,
    );
    expect(due).toHaveLength(1);
    expect(due[0].reason).toBe('booking_requested');
    expect(due[0].subject).toBe('Following up on your table reservation request');
    expect(due[0].draft).toContain('table is not confirmed yet');
    expect(due[0].draft).not.toMatch(/I can confirm a slot/i);
  });
});

describe('table request on non-restaurant is blocked, not remapped (2026-12-18)', () => {
  it.each([['book a table for two', 'saas'], ['Reserve a table for 4', 'clinic'], ['book a table', 'education']])(
    '"%s" on %s gets a clean block', (phrase, type) => {
      const reply = mismatchedBookingBlockedReply(phrase, type);
      expect(reply).toMatch(/Table reservations aren't taken here/);
    });
  it('restaurant and store and demo asks are untouched', () => {
    expect(mismatchedBookingBlockedReply('book a table for two', 'restaurant')).toBeNull();
    expect(mismatchedBookingBlockedReply('book a table for two', 'ecommerce')).toBeNull();
    expect(mismatchedBookingBlockedReply('book a demo', 'saas')).toBeNull();
    expect(mismatchedBookingBlockedReply('do you have tables?', 'saas')).toBeNull();
  });
});
