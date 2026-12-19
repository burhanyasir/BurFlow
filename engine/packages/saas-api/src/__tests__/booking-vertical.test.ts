import { describe, it, expect } from 'vitest';
import {
  advanceBooking, detectBookingIntent, detectEmergency,
  detectDiagnosisRequest, detectFeeIntent, isTopicSwitch, bookingSummary,
} from '../services/booking';
import { buildIcsCalendar } from '../services/booking-calendar';

const NOW = new Date('2026-12-16T09:00:00.000Z'); // a Wednesday

function runFlow(messages: string[], businessType?: string) {
  let draft: any = null;
  const turns: any[] = [];
  for (const message of messages) {
    const turn = advanceBooking(draft, message, { now: NOW, businessType });
    expect(turn, `expected booking turn for: ${message}`).toBeTruthy();
    turns.push(turn);
    draft = turn!.cancelled || turn!.escaped ? null : turn!.draft;
  }
  return turns;
}

describe('viewing (real estate) booking kind', () => {
  it('starter and explicit phrases start a viewing, not an appointment', () => {
    expect(detectBookingIntent('Schedule a viewing')).toEqual({ kind: 'viewing' });
    expect(detectBookingIntent('Book a viewing for the 3-bed house')).toEqual({ kind: 'viewing' });
    expect(detectBookingIntent('I would like to book please', 'real_estate')).toEqual({ kind: 'viewing' });
    expect(detectBookingIntent('I want to see the property in DHA')).toEqual({ kind: 'viewing' });
    expect(detectBookingIntent('Book a visit', 'Real estate agency')).toEqual({ kind: 'viewing' });
  });

  it('full flow: qualification step, honest not-confirmed, summary carries budget/beds', () => {
    const turns = runFlow([
      'Schedule a viewing for the 3-bed house in DHA tomorrow at 11am',
      'Ali Raza',
      'ali@example.com',
      'Buying, budget 450000, 3 bed 2 bath',
    ], 'real_estate');
    expect(turns[0].draft).toMatchObject({ kind: 'viewing', date: '2026-12-17', time: '11:00' });
    expect(turns[0].reply).toContain('not confirmed');
    expect(turns[0].reply).toContain('availability is not confirmed');
    // Service was captured from the first message, so after contact the
    // next step is the per-vertical qualification question.
    expect(turns[2].draft.awaiting).toBe('qualification');
    expect(turns[2].suggestedOptions).toEqual(['Skip']);
    const done = turns[3];
    expect(done.complete).toBe(true);
    expect(done.draft.qualification).toMatchObject({ buyOrRent: 'buy', budget: '450000', bedrooms: 3, bathrooms: 2 });
    expect(done.reply).toContain('not a confirmed booking yet');
    expect(done.reply).not.toMatch(/you(?:'re| are) booked/i);
    expect(bookingSummary(done.draft)).toContain('viewing request');
    expect(bookingSummary(done.draft)).toContain('budget 450000');
  });

  it('qualification is skippable and renting is captured', () => {
    const turns = runFlow([
      'Book a viewing', 'Sara Khan', 'sara@example.com', 'tomorrow', '5pm',
      'The flat near Clifton', 'skip',
    ], 'real_estate');
    expect(turns.at(-1).complete).toBe(true);
    expect(turns.at(-1).draft.qualification.notes).toBe('skipped');
    const rent = runFlow([
      'Book a viewing for a flat tomorrow at 5pm. My name is Sara Khan, sara@example.com, renting with budget 80000',
    ], 'real_estate');
    expect(rent[0].complete).toBe(true);
    expect(rent[0].draft.qualification).toMatchObject({ buyOrRent: 'rent', budget: '80000' });
  });
});

describe('counselling (education) booking kind', () => {
  it('counselling, demo class and education demo are counselling — never SaaS demo', () => {
    expect(detectBookingIntent('Book counselling')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('Book a demo class')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('Book a demo class for maths')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('Schedule a trial lesson')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('I want a demo', 'Education institute')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('Book a consultation', 'University')).toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('I would like to book please', 'education')).toEqual({ kind: 'counselling' });
    // Mental-health counselling on a clinic tenant stays an appointment.
    expect(detectBookingIntent('Book counselling', 'Clinic')).toEqual({ kind: 'appointment' });
  });

  it('demo class flow stores the class as service and asks qualification', () => {
    const turns = runFlow([
      'Book a demo class for maths tomorrow at 4pm',
      'Fatima Noor',
      'fatima@example.com',
      'Intermediate done, starting January',
    ], 'education');
    expect(turns[0].draft).toMatchObject({ kind: 'counselling', service: 'demo class — maths' });
    expect(turns[0].reply).toContain('seat and the exact fee are not confirmed');
    expect(turns[2].draft.awaiting).toBe('qualification');
    const done = turns[3];
    expect(done.complete).toBe(true);
    expect(done.draft.qualification).toMatchObject({ courseLevel: 'intermediate', startTiming: 'january' });
    expect(done.reply).toContain('not a confirmed booking yet');
    expect(bookingSummary(done.draft)).toContain('counselling request');
    expect(bookingSummary(done.draft)).not.toContain('demo request');
  });

  it('fee intent is pricing, not booking — and escapes mid-flow', () => {
    expect(detectFeeIntent('What are the course fees?')).toBe(true);
    expect(detectFeeIntent('tuition for BSCS')).toBe(true);
    expect(detectBookingIntent('What are the course fees?', 'education')).toBeNull();
    expect(detectBookingIntent('How much is the admission fee?', 'education')).toBeNull();
    expect(detectBookingIntent('Book counselling, what is the fee?', 'education')).toBeNull();
    expect(advanceBooking(null, 'What is the fee for the maths course?', { now: NOW, businessType: 'education' })).toBeNull();
    const first = advanceBooking(null, 'Book counselling', { now: NOW, businessType: 'education' });
    const second = advanceBooking(first!.draft, 'What are the course fees?', { now: NOW });
    expect(second?.escaped).toBe(true);
    expect(second?.draft.name).toBeUndefined();
  });
});

describe('restaurant reservation starter', () => {
  it('"Make a reservation" actually starts the table flow', () => {
    expect(detectBookingIntent('Make a reservation', 'Restaurant')).toEqual({ kind: 'table' });
    expect(detectBookingIntent('Make a reservation')).toEqual({ kind: 'table' });
    const turns = runFlow([
      'Make a reservation', 'Bilal Ahmed', 'bilal@example.com', 'tomorrow', '8pm', '4',
    ], 'Restaurant');
    expect(turns[0].draft.kind).toBe('table');
    expect(turns[0].reply).toContain('Table availability is not confirmed');
    expect(turns.at(-1).complete).toBe(true);
    expect(turns.at(-1).draft).toMatchObject({ kind: 'table', partySize: 4 });
    expect(turns.at(-1).reply).toContain('not a confirmed booking yet');
  });

  it('volunteered dietary/occasion detail is captured as qualification', () => {
    const turns = runFlow([
      'Please reserve a table for 2 tomorrow at 7pm, vegetarian, for a birthday. My name is Hira Shah, hira@example.com',
    ], 'Restaurant');
    expect(turns[0].complete).toBe(true);
    expect(turns[0].draft.qualification).toMatchObject({ dietary: 'vegetarian', occasion: 'birthday' });
  });
});

describe('clinic appointment safety', () => {
  it('appointment intro never confirms doctor/insurance and warns on history', () => {
    const turn = advanceBooking(null, 'Book an appointment', { now: NOW, businessType: 'Dental clinic' });
    expect(turn?.draft.kind).toBe('appointment');
    expect(turn?.reply).toContain('cannot confirm a specific doctor or insurance cover');
    expect(turn?.reply).toContain('do not share detailed medical history');
    expect(turn?.reply).toContain('not confirmed');
  });

  it('new/existing patient and insurance mention captured, cover unconfirmed', () => {
    const turns = runFlow([
      'I would like to book an appointment for teeth cleaning on 2027-01-20 at 10am. I am a new patient with insurance. My name is Sara Ali, sara@example.com',
    ], 'Dental clinic');
    expect(turns[0].complete).toBe(true);
    expect(turns[0].draft.qualification).toMatchObject({
      patientType: 'new', insurance: 'mentioned — cover not confirmed',
    });
  });

  it('diagnosis/prescribing requests are a safety intercept, not booking', () => {
    expect(detectDiagnosisRequest('What medicine should I take for fever?')).toBe(true);
    expect(detectDiagnosisRequest('Can you diagnose me?')).toBe(true);
    expect(detectDiagnosisRequest('Do I have diabetes?')).toBe(true);
    expect(detectDiagnosisRequest('Book an appointment for a checkup')).toBe(false);
    expect(isTopicSwitch('What medicine should I take?')).toBe(true);
  });

  it('emergency detection covers wider red-flag phrasing', () => {
    expect(detectEmergency('my father has chest tightness and slurred speech')).toBe(true);
    expect(detectEmergency('she took too many pills')).toBe(true);
    expect(detectEmergency('I want to die')).toBe(true);
    expect(detectEmergency('book a viewing tomorrow')).toBe(false);
  });

  it('long symptom narrative is not stored as the service', () => {
    const turns = runFlow([
      'Book an appointment', 'Omar Farooq', 'omar@example.com', 'tomorrow', '10am',
      'I have had a dull ache on the left side for three weeks and it gets worse at night when I lie down and also after eating heavy meals',
    ], 'Clinic');
    expect(turns.at(-1).complete).toBe(true);
    expect(turns.at(-1).draft.service).toBe('appointment — details to discuss with the clinic');
  });
});

describe('false-trigger fixes', () => {
  it('start free / sign up / get started never start booking', () => {
    for (const m of ['start free', 'Start free trial', 'I want to start free', 'sign up', 'Sign me up', 'get started', 'create my account']) {
      expect(detectBookingIntent(m, 'SaaS software'), m).toBeNull();
      expect(advanceBooking(null, m, { now: NOW, businessType: 'SaaS software' }), m).toBeNull();
    }
    // …but an explicit demo booking alongside signup still books.
    expect(detectBookingIntent('Sign up and book a demo', 'SaaS software')).toEqual({ kind: 'demo' });
  });

  it('negations, buying a book, travel and store-stock reserves do not trigger', () => {
    expect(detectBookingIntent("Please don't book anything yet")).toBeNull();
    expect(detectBookingIntent('I do not want to book a demo')).toBeNull();
    expect(detectBookingIntent('No booking, just asking about price')).toBeNull();
    expect(detectBookingIntent('I want to buy a book')).toBeNull();
    expect(detectBookingIntent('Book a flight to Dubai')).toBeNull();
    expect(detectBookingIntent('Reserve a cooling vest in medium', 'Pet store')).toBeNull();
    // How-to-book naming a kind opens that kind's flow (live
    // 2026-12-19 residual); it is not a false trigger.
    expect(detectBookingIntent('How do I book a viewing?', 'real_estate')).toEqual({ kind: 'viewing' });
    expect(detectBookingIntent('Do you offer counselling?', 'education')).toBeNull();
  });

  it('topic-switch escape covers start-free variants, menu, listings and fees', () => {
    for (const m of ['start free trial please', 'I want to start free', 'sign me up', 'view menu', 'view listings', 'What are the fees?']) {
      expect(isTopicSwitch(m), m).toBe(true);
    }
    for (const m of ['Ali Raza', 'tomorrow', '11am', 'Buying, budget 450000', 'skip']) {
      expect(isTopicSwitch(m), m).toBe(false);
    }
    const first = advanceBooking(null, 'Schedule a viewing', { now: NOW, businessType: 'real_estate' });
    const second = advanceBooking(first!.draft, 'view listings', { now: NOW });
    expect(second?.escaped).toBe(true);
  });

  it('generic kind prompt offers all five kinds and chips resolve', () => {
    const turns = runFlow(['I would like to book please', 'Schedule a viewing', 'Ali Raza']);
    expect(turns[0].suggestedOptions).toContain('Schedule a viewing');
    expect(turns[0].suggestedOptions).toContain('Book counselling');
    expect(turns[1].draft.kind).toBe('viewing');
    expect(turns[2].draft.name).toBe('Ali Raza');
    const edu = runFlow(['I would like to book please', 'Book a demo class', 'Fatima Noor']);
    expect(edu[1].draft.kind).toBe('counselling');
  });
});

describe('calendar export for new kinds', () => {
  it('viewing/counselling export tentative with qualification, never confirmed', () => {
    const { ics, included } = buildIcsCalendar([
      {
        id: 'b1', kind: 'viewing', status: 'requested', name: 'Ali Raza',
        date: '2026-12-20', time: '11:00', service: '3-bed house',
        qualification: { buyOrRent: 'buy', budget: '450000', bedrooms: 3 },
      },
      {
        id: 'b2', kind: 'counselling', status: 'requested', name: 'Fatima Noor',
        date: '2026-12-21', time: '16:00', service: 'demo class — maths',
        qualification: { courseLevel: 'intermediate', notes: 'skipped' },
      },
    ], { now: NOW });
    expect(included).toBe(2);
    expect(ics).toContain('Viewing request (not confirmed)');
    expect(ics).toContain('Counselling request (not confirmed)');
    expect(ics).toContain('STATUS:TENTATIVE');
    expect(ics).not.toContain('STATUS:CONFIRMED');
    expect(ics.replace(/\r\n /g, '')).toContain('budget: 450000');
    expect(ics).not.toContain('notes: skipped');
  });
});
