// Run: node --test tests/team2-filtered-empty-0232.test.ts   (from frontend/)
//
// Team 2 2026-12-25 02:32 PKT — next dashboard slice after the 00:32
// audit: Settings/Widget/Knowledge button-by-button audit (pinned
// below, no dead buttons found) + the filtered-empty honesty class
// the 00:32 round flagged on Leads and the same class on Knowledge.
// A filter/search that matches nothing must not claim the owner has
// no leads/documents at all, and must offer a working clear action —
// the Conversations pattern. Truly-empty states stay unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), 'utf8');
const leads = read('../src/pages/admin/leads/LeadInboxPage.tsx');
const knowledge = read('../src/pages/admin/knowledge/KnowledgeDashboard.tsx');
const settings = read('../src/pages/admin/settings/SettingsPage.tsx');
const widget = read('../src/pages/admin/widget/WidgetDashboard.tsx');

test('Leads filtered-empty does not claim "No leads yet"', () => {
  // Filter state must drive the empty state, not just the body copy.
  assert.match(leads, /const leadsFiltered = stageFilter !== '' \|\| overdueOnly;/);
  assert.match(leads, /match these filters/);
  // Working clear action resets every board filter (design/crm-jan1:
  // search/stage/tag/assigned/follow-up share one clearBoardFilters).
  assert.match(leads, /onClick=\{clearBoardFilters\}/);
  assert.match(
    leads,
    /const clearBoardFilters = \(\) => \{\s*setSearch\(''\); setStageFilter\(''\); setTagFilter\(''\); setAssignedFilter\(''\);\s*setFollowUpFilter\('any'\); setOverdueOnly\(false\);\s*\};/,
  );
  assert.match(leads, />\s*Clear filters\s*</);
  // Truly-empty title is still there for the unfiltered case.
  assert.match(leads, /'No leads yet'/);
});

test('Knowledge filtered-empty names search vs filter and can clear', () => {
  assert.doesNotMatch(
    knowledge,
    /<p className="py-8[^"]*">No documents match your search\.<\/p>/,
  );
  assert.match(knowledge, /No documents match your search\./);
  assert.match(knowledge, /No documents in this view yet\./);
  assert.match(
    knowledge,
    /setSearchInput\(''\); setSearchQuery\(''\); setActiveFilter\('all'\); setPage\(0\);/,
  );
  assert.match(knowledge, /Clear search and filters/);
});

test('Settings buttons all land on real handlers, none decorative', () => {
  for (const handler of [
    'handleSave', 'handleInvite', 'handleRemove', 'handleCreate',
    'handleRotate', 'handleRevoke', 'handleDelete', 'handleExport',
    'handleChangePassword', 'handleDeleteWorkspace', 'handleDeleteAccount',
  ]) {
    assert.ok(settings.includes(handler), `settings handler ${handler}`);
  }
  // Error empties offer Retry wired to their loader, not a dead end.
  for (const loader of ['loadMembers', 'loadKeys', 'loadWebhooks', 'loadLogs']) {
    assert.match(settings, new RegExp(`primaryAction=\\{\\{ label: 'Retry', onClick: ${loader} \\}\\}`));
  }
  assert.doesNotMatch(settings, /onClick=\{\(\) => \{\}\}/);
  assert.doesNotMatch(settings, /href="#"/);
});

test('Widget buttons all land on real handlers, none decorative', () => {
  for (const handler of [
    'saveDomains', 'addDomain', 'togglePause', 'handleSave',
    'discardChanges', 'addQuestion', 'loadConfig',
  ]) {
    assert.ok(widget.includes(handler), `widget handler ${handler}`);
  }
  // A failed config load blocks saving factory defaults over real config.
  assert.match(widget, /if \(loadFailed \|\| !configLoaded\)/);
  assert.doesNotMatch(widget, /onClick=\{\(\) => \{\}\}/);
  assert.doesNotMatch(widget, /href="#"/);
});

test('Knowledge buttons all land on real handlers, none decorative', () => {
  for (const handler of [
    'handleRefresh', 'handleDelete', 'handleRetry', 'handleBulkDelete',
    'handleScheduleChange', 'loadScanStatus', 'setScanModalOpen(true)',
  ]) {
    assert.ok(knowledge.includes(handler), `knowledge handler ${handler}`);
  }
  // Section errors retry their own loader; empty state is gated on
  // truly-empty (no search, all filter, zero total), not filtered.
  assert.match(knowledge, /onRetry=\{loadDocs\}/);
  assert.match(knowledge, /docs\.length === 0 && total === 0 && !searchQuery && activeFilter === 'all'/);
  assert.doesNotMatch(knowledge, /onClick=\{\(\) => \{\}\}/);
  assert.doesNotMatch(knowledge, /href="#"/);
});
