// sup0632 Team2 dashboard: other API truncated flags vs frontend
// render. GET /leads/bookings/reminders flags `truncated` past the
// 50k lead scan (hunt0453), but LeadInboxPage's fetch type dropped
// it, so "Reminders (N)" posed as the exact queue and an empty
// capped queue showed nothing at all. Same class: the bulk calendar
// download answers X-Scan-Truncated / X-Calendar-Skipped headers,
// but downloadIcs read the body via getText (headers unreachable),
// so a capped .ics missing the oldest confirmed bookings — or one
// that left out bookings with no usable date/time — posed as
// complete. Wiring assertions in the house style plus the pure
// calendar message helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const leadInbox = read('src/pages/admin/leads/LeadInboxPage.tsx');

test('reminders fetch type carries the API truncated flag and stores it', () => {
  const fn = leadInbox.slice(leadInbox.indexOf("'/leads/bookings/reminders'") - 200);
  assert.match(fn.slice(0, 400), /truncated\?: boolean/);
  assert.match(leadInbox, /setRemindersTruncated\(queue\.truncated === true\)/);
});

test('reminders count is qualified and the capped queue still shows when empty', () => {
  assert.match(leadInbox, /remindersTruncated \? `at least \$\{reminders\.length\}` : reminders\.length/);
  assert.match(leadInbox, /\(reminders\.length > 0 \|\| remindersTruncated\)/);
  assert.match(leadInbox, /older reminders past the scan limit are not included/);
});

test('calendar download reads the scan/skipped headers instead of dropping them', () => {
  const fn = leadInbox.slice(leadInbox.indexOf('const downloadIcs'));
  const body = fn.slice(0, fn.indexOf('\n  };'));
  assert.doesNotMatch(body, /getText/);
  assert.match(body, /x-scan-truncated/);
  assert.match(body, /x-calendar-skipped/);
  assert.match(body, /calendarResultMessage/);
  assert.match(body, /setBookingMessage/);
});

test('calendar message never poses a capped or partial file as complete', async () => {
  const core = await import('../src/lib/owner-powers-core.ts');
  assert.equal(typeof core.calendarResultMessage, 'function');
  const capped = core.calendarResultMessage('bookings', { truncated: 'true', skipped: '0' });
  assert.match(capped, /newest leads only/);
  assert.match(capped, /older confirmed bookings/);
  const skipped = core.calendarResultMessage('demos', { truncated: 'false', skipped: '2' });
  assert.match(skipped, /2 demos without a usable date\/time were left out/);
  const both = core.calendarResultMessage('bookings', { truncated: 'true', skipped: '1' });
  assert.match(both, /newest leads only/);
  assert.match(both, /1 booking without a usable date\/time was left out/);
  const complete = core.calendarResultMessage('bookings', { truncated: 'false', skipped: '0' });
  assert.doesNotMatch(complete, /newest leads only|left out/);
  const unknown = core.calendarResultMessage('bookings', { truncated: null, skipped: null });
  assert.doesNotMatch(unknown, /newest leads only|left out/);
});
