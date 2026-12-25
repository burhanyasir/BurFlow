import { describe, it, expect } from 'vitest';
import { advanceBooking } from '../services/booking';

// Live probe 2026-12-25 17:56 PKT, REST tenant:
// "table book karni hai kal raat 8 baje, 4 log hain" -> the
// booking flow replied in English ("Happy to take that table
// request... What name should the team put on the table
// request?"). Booking/lead prompts must match the visitor's
// language on every booking vertical (shared advanceBooking
// path), and volunteered Roman Urdu slots (kal / raat 8 baje /
// 4 log) must be captured, not re-asked.

const NOW = new Date('2026-12-25T12:00:00.000Z'); // a Friday

function runFlow(messages: string[], businessType?: string) {
  let draft: any = null;
  const turns: any[] = [];
  for (const message of messages) {
    const turn = advanceBooking(draft, message, { now: NOW, businessType });
    expect(turn, `expected booking turn for: ${message}`).toBeTruthy();
    turns.push(turn);
    draft = turn!.draft;
  }
  return turns;
}

describe('booking language 1753: Roman Urdu in, Roman Urdu prompts', () => {
  it('exact live REST: RU intro+name prompt, kal/raat/4 log captured', () => {
    const turns = runFlow(
      ['table book karni hai kal raat 8 baje, 4 log hain'], 'Restaurant');
    const t = turns[0];
    expect(t.reply).not.toMatch(/Happy to take|What name/);
    expect(t.reply).toMatch(/naam/i);
    expect(t.reply).toMatch(/confirm/i);
    expect(t.draft.date).toBe('2026-12-26');
    expect(t.draft.time).toBe('20:00');
    expect(t.draft.partySize).toBe(4);
    expect(t.draft.awaiting).toBe('name');
  });

  it('REST full RU flow stays RU through completion', () => {
    const turns = runFlow([
      'table book karni hai kal raat 8 baje, 4 log hain',
      'Ahmed Raza',
      'ahmed@example.com',
    ], 'Restaurant');
    expect(turns[1].reply).toMatch(/email|phone|number/i);
    expect(turns[1].reply).not.toMatch(/What email/);
    const done = turns[2];
    expect(done.complete).toBe(true);
    expect(done.reply).toMatch(/team/i);
    expect(done.reply).toMatch(/confirm/i);
    expect(done.reply).not.toMatch(/Thanks|I have sent/);
    expect(done.draft).toMatchObject({
      kind: 'table', name: 'Ahmed Raza', contact: 'ahmed@example.com',
      date: '2026-12-26', time: '20:00', partySize: 4, status: 'requested',
    });
  });

  it('dentist appointment RU: prompts RU, shaam slot captured', () => {
    const turns = runFlow(
      ['appointment leni hai kal shaam 5 baje, daant saaf karwana hai'],
      'Dental clinic');
    const t = turns[0];
    expect(t.reply).not.toMatch(/Happy to take|What name/);
    expect(t.reply).toMatch(/naam/i);
    expect(t.draft.date).toBe('2026-12-26');
    expect(t.draft.time).toBe('17:00');
  });

  it('demo RU: prompts RU', () => {
    const turns = runFlow(['demo book karna hai kal subah 10 baje'], 'SaaS software');
    const t = turns[0];
    expect(t.reply).not.toMatch(/Happy to take|What name/);
    expect(t.reply).toMatch(/naam/i);
    expect(t.draft.time).toBe('10:00');
  });

  it('neighbour EN flow unchanged', () => {
    const turns = runFlow(
      ['Please reserve a table for 4 tomorrow at 8pm'], 'Restaurant');
    expect(turns[0].reply).toContain('not confirmed until they reply');
    expect(turns[0].reply).toContain('What name should the team put');
    expect(turns[0].draft.partySize).toBe(4);
    expect(turns[0].draft.time).toBe('20:00');
  });
});
