// Run: node --test tests/design-crm-jan1.test.ts   (from frontend/)
//
// CRM design slice (PDF pp.4-6): 5-stage pipeline over the backend's
// six CRM stages, honest filters, real values only. Proposal-sent
// leads group into Qualified without being relabelled; column totals
// never sum currencies or invent value from a score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore pure core, node --test strips types
import * as core from '../src/pages/admin/leads/crm-board-core.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const page = read('../src/pages/admin/leads/LeadInboxPage.tsx');
const board = read('../src/pages/admin/leads/crm-board.tsx');

const now = new Date('2027-01-01T12:00:00');
const lead = (over: Record<string, unknown> = {}) => ({
  name: 'Tom Reyes', company: null, email: 'tom@example.com', phone: null,
  crm: { stage: 'new', tags: [], assignedToUserId: null, assignedToEmail: null, nextFollowUpAt: null },
  scoring: { value: null },
  ...over,
});

test('pipeline columns: proposal groups into qualified, unknown into new', () => {
  assert.equal(core.pipelineColumnOf('proposal'), 'qualified');
  assert.equal(core.pipelineColumnOf('qualified'), 'qualified');
  assert.equal(core.pipelineColumnOf('contacted'), 'contacted');
  assert.equal(core.pipelineColumnOf('won'), 'won');
  assert.equal(core.pipelineColumnOf('lost'), 'lost');
  assert.equal(core.pipelineColumnOf(undefined), 'new');
  assert.equal(core.stageLabel('proposal'), 'Proposal sent');
  const groups = core.groupByColumn([
    lead({ crm: { stage: 'proposal', tags: [] } }),
    lead({ crm: { stage: 'lost', tags: [] } }),
  ]);
  assert.equal(groups.qualified.length, 1);
  assert.equal(groups.lost.length, 1);
});

test('next stage walks new→contacted→qualified→proposal→won, then stops', () => {
  assert.equal(core.nextStage('new'), 'contacted');
  assert.equal(core.nextStage('qualified'), 'proposal');
  assert.equal(core.nextStage('proposal'), 'won');
  assert.equal(core.nextStage('won'), null);
  assert.equal(core.nextStage('lost'), null);
});

test('board filters: search, stage column, proposal-only, follow-up views', () => {
  const rows = [
    lead({ name: 'Noor Ali', email: 'noor@example.com', crm: { stage: 'new', tags: ['hot'], nextFollowUpAt: '2027-01-02T09:00:00' } }),
    lead({ name: 'Sam Okafor', email: 'sam@example.com', crm: { stage: 'contacted', tags: [], nextFollowUpAt: '2026-12-30T09:00:00' } }),
    lead({ name: 'Liam Byrne', email: 'liam@example.com', crm: { stage: 'proposal', tags: ['wholesale'], nextFollowUpAt: null } }),
    lead({ name: 'Priya Shah', email: 'priya@example.com', crm: { stage: 'won', tags: [], nextFollowUpAt: '2026-12-30T09:00:00' } }),
  ];
  const names = (filters: Record<string, unknown>) =>
    core.filterBoardLeads(rows, { search: '', stage: '', followUp: 'any', ...filters }, now)
      .map((l: any) => l.name);
  assert.deepEqual(names({ search: 'wholesale' }), ['Liam Byrne']);
  assert.deepEqual(names({ search: 'SAM@' }), ['Sam Okafor']);
  assert.deepEqual(names({ stage: 'qualified' }), ['Liam Byrne']);
  assert.deepEqual(names({ stage: 'proposal' }), ['Liam Byrne']);
  assert.deepEqual(names({ followUp: 'overdue' }), ['Sam Okafor'], 'won lead is never overdue');
  assert.deepEqual(names({ followUp: 'none' }), ['Liam Byrne']);
  assert.deepEqual(names({ followUp: 'upcoming' }), ['Noor Ali']);
});

test('column value totals: real values only, currencies never summed', () => {
  const totals = core.columnValueTotals([
    lead({ scoring: { value: { amount: 2700, currency: 'USD', basis: 'team_estimate' } } }),
    lead({ scoring: { value: { amount: 95, currency: 'USD', basis: 'recorded_revenue' } } }),
    lead({ scoring: { value: { amount: 59.95, currency: 'AUD', basis: 'recorded_revenue' } } }),
    lead({ scoring: { value: null } }),
    lead({}),
  ]);
  assert.deepEqual(totals, [
    { currency: 'USD', amount: 2795, count: 2 },
    { currency: 'AUD', amount: 59.95, count: 1 },
  ]);
  assert.deepEqual(core.columnValueTotals([lead({})]), []);
});

test('initials and follow-up labels', () => {
  assert.equal(core.initialsOf('Aisha Khan'), 'AK');
  assert.equal(core.initialsOf('ben.hart@example.com'), 'BH');
  assert.equal(core.initialsOf(null), '');
  assert.match(core.followUpLabel('2027-01-01T15:00:00', now), /^Today /);
  assert.equal(core.followUpLabel('2027-01-02T09:00:00', now), 'Tomorrow');
  assert.equal(core.followUpLabel('2026-12-30T09:00:00', now), '2 days late');
  assert.equal(core.followUpLabel(null, now), null);
});

test('wiring: server filters exact, add-contact honest, no invented AI draft', () => {
  // Tag/assigned/overdue ride the server CRM filter (whole-tenant scan).
  assert.match(page, /tag: tagFilter \|\| undefined/);
  assert.match(page, /assignedTo: assignedFilter \|\| undefined/);
  assert.match(page, /const overdueServer = followUpFilter === 'overdue';/);
  // Partial loaded set is disclosed, with which filters are scoped.
  assert.match(page, /Showing the newest \{leads\.length\} of \{total\}/);
  // Add contact has no staff endpoint: disabled + explained, not fake.
  assert.match(page, /Adding contacts manually is not connected yet/);
  // Detail writes go through the real CRM patch fields only.
  assert.match(board, /activityNote/);
  assert.match(board, /assignedToUserId/);
  assert.match(board, /nextFollowUpAt/);
  assert.doesNotMatch(board, /Review quote draft|AI summary|draft is ready/i);
  // Chat history is the real session endpoint; reply stays in inbox.
  assert.match(board, /\/admin\/sessions\//);
  assert.match(board, /replies are not sent from this panel/);
});
