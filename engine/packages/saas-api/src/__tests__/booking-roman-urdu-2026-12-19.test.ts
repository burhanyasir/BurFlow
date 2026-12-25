import { describe, expect, it } from 'vitest';
import {
  advanceBooking, detectBookingIntent,
  mismatchedBookingBlockedReply, storeBookingBlockedReply,
} from '../services/booking';

/**
 * Live typed probe 2026-12-19 13:53 PKT (homepage tenant): Roman Urdu
 * demo asks dumped a Google Doc conversion chunk instead of starting
 * the demo flow English "book a demo" starts. The booking action
 * patterns were English-only ("i want / book a ..."). Class fix,
 * generic for every business type: the tenant's own kind still wins,
 * stores still take no bookings, negations / FAQ / signup / pricing
 * still never open a flow.
 */
describe('Roman Urdu booking intent (live fails 1-2)', () => {
  it.each([
    'demo chahiye mujhe',
    'demo book karna hai',
    'mujhe demo chahiye',
    'demo chaiye',
    'demo book kar dein',
    'demo book kardo',
    'demo book kar do',
    'mujhe demo lena hai',
    'demo dekhna hai',
    'demo dikhao',
    'demo schedule karna hai',
    'booking karni hai',
    'book karna hai',
  ])('SaaS "%s" starts the demo flow', (q) => {
    expect(detectBookingIntent(q, 'SaaS software')).toEqual({ kind: 'demo' });
  });

  it('advanceBooking opens the same demo request flow as English', () => {
    for (const q of ['demo chahiye mujhe', 'demo book karna hai']) {
      const turn = advanceBooking(null, q, { businessType: 'SaaS software' });
      expect(turn, q).not.toBeNull();
      expect(turn!.draft.kind).toBe('demo');
      expect(turn!.draft.awaiting).toBe('name');
      expect(turn!.reply).toMatch(/demo request/i);
      // Facets 1753: RU ask gets RU prompts, honesty intact.
      expect(turn!.reply).toMatch(/not confirmed|confirm nahi/i);
    }
  });

  it('generic per-vertical: tenant kind wins over the noun', () => {
    expect(detectBookingIntent('appointment chahiye', 'Dental clinic'))
      .toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('appointment book karni hai', 'Dental clinic'))
      .toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('table book karni hai', 'Restaurant'))
      .toEqual({ kind: 'table' });
    expect(detectBookingIntent('demo class chahiye', 'Education institute'))
      .toEqual({ kind: 'counselling' });
    expect(detectBookingIntent('counselling chahiye', 'Education institute'))
      .toEqual({ kind: 'counselling' });
    // A demo ask on a clinic remaps to appointment, never a SaaS demo.
    expect(detectBookingIntent('demo chahiye', 'Dental clinic'))
      .toEqual({ kind: 'appointment' });
  });

  it('unknown tenant type: the visitor noun decides', () => {
    expect(detectBookingIntent('demo chahiye mujhe')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('appointment chahiye')).toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('table book karni hai')).toEqual({ kind: 'table' });
    expect(detectBookingIntent('demo class chahiye')).toEqual({ kind: 'counselling' });
  });

  it('store tenant: no booking flow, honest blocked reply', () => {
    expect(detectBookingIntent('demo chahiye mujhe', 'Pet store e-commerce')).toBeNull();
    expect(storeBookingBlockedReply('demo chahiye mujhe', 'Pet store e-commerce'))
      .toMatch(/aren't taken here/i);
  });

  it('table ask on a SaaS tenant is blocked, not remapped to demo', () => {
    expect(mismatchedBookingBlockedReply('table book karni hai', 'SaaS software'))
      .toMatch(/aren't taken here/i);
  });
});

describe('Roman Urdu booking false-trigger guards', () => {
  it.each([
    'demo nahi chahiye',
    'mujhe demo nahi chahiye, pricing batao',
    'demo book nahi karna',
    'demo nahi, sirf pricing batao',
    'appointment nahi chahiye',
    'demo conversion rate kya hai?',
    'demo conversion kaise kaam karta hai?',
    'how does demo conversion work?',
    'demo kya hai?',
    'demo mein kya hota hai?',
    'demo ki price kya hai?',
    'demo video hai kya?',
    'kya demo milta hai?',
    'signup karna hai',
    'sign up karna hai mujhe',
    'pricing batao',
    'pricing chahiye mujhe',
    'features chahiye mujhe',
    'hotel book karna hai',
    'flight book karni hai',
    'book kharidna hai',
    'thanks a lot',
    'demo chahiye tha',
  ])('"%s" never opens a booking flow', (q) => {
    expect(detectBookingIntent(q, 'SaaS software')).toBeNull();
  });
});
