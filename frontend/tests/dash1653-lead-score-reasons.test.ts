// dash1653 dashboard hunt: LeadInbox score explanation silently cut.
// explainLeadScore always pushes qualification, intent and contact
// first, then the conditional owner signals (booking/demo requested,
// recorded revenue, pipeline stage, follow-up overdue, freshness
// decay). Both LeadInbox renders sliced reasons to the first 3, so
// the conditional signals NEVER showed as visible text — mobile had
// no tooltip at all, desktop hid them in a hover title. A decayed /
// overdue / booked lead read as if only the three basics applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const leadInbox = read('src/pages/admin/leads/LeadInboxPage.tsx');

const FULL = [
  'Sales-qualified',
  'High buying intent',
  'Contact captured: email, phone',
  'Booking requested (1)',
  'Recorded revenue AUD 59.95',
  'Pipeline stage: proposal',
  'Follow-up overdue',
  'No activity for 30 days — freshness decay applied',
];

test('score reasons view keeps every reason, conditional signals included', async () => {
  const core = await import('../src/lib/owner-powers-core.ts');
  assert.equal(typeof core.leadScoreReasonsView, 'function');
  assert.deepEqual(core.leadScoreReasonsView(FULL), FULL);
});

test('score reasons view drops corrupt entries, invents nothing', async () => {
  const core = await import('../src/lib/owner-powers-core.ts');
  assert.deepEqual(core.leadScoreReasonsView(undefined), []);
  assert.deepEqual(core.leadScoreReasonsView(null), []);
  assert.deepEqual(core.leadScoreReasonsView('Sales-qualified'), []);
  assert.deepEqual(
    core.leadScoreReasonsView([' Sales-qualified ', '', '  ', 42, null, 'Follow-up overdue']),
    ['Sales-qualified', 'Follow-up overdue'],
  );
});

test('both LeadInbox renders show all reasons, no silent slice', () => {
  assert.doesNotMatch(leadInbox, /scoring\.reasons\.slice\(0, 3\)/);
  assert.match(leadInbox, /leadScoreReasonsView\(reasons\)/);
  const uses = leadInbox.match(/<ScoreReasons reasons=\{lead\.scoring\?\.reasons\}/g) || [];
  assert.equal(uses.length, 2, 'mobile card + desktop table both render every reason');
});
