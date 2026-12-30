// Run: node --test tests/dash1353-dec29-owner-transcript-coverage.test.ts (from frontend/)
//
// dash1353-dec29 — OwnerInbox's visitor-chat transcript silently
// showed the OLDEST 100 messages: past 100 the owner replying there
// never saw the visitor's latest message, while the header claimed
// the full message count. The endpoint now ships the latest window
// plus the exact total; the page must keep that total and name the
// cut instead of posing as the whole chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownerTranscriptCoverageNote } from '../src/lib/owner-powers-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('note names the latest-window cut with the exact total', () => {
  assert.equal(
    ownerTranscriptCoverageNote(100, 105),
    'Showing the latest 100 of 105 messages — earlier messages in this chat are not shown here.',
  );
});

test('note stays silent when complete and invents nothing on legacy/corrupt totals', () => {
  assert.equal(ownerTranscriptCoverageNote(3, 3), null);
  assert.equal(ownerTranscriptCoverageNote(100, 100), null);
  assert.equal(ownerTranscriptCoverageNote(100, 42), null);
  assert.equal(ownerTranscriptCoverageNote(100, undefined), null);
  assert.equal(ownerTranscriptCoverageNote(100, null), null);
  assert.equal(ownerTranscriptCoverageNote(100, Number.NaN), null);
  assert.equal(ownerTranscriptCoverageNote(0, 105), null);
});

test('owner inbox keeps the shipped transcript total and renders the note', () => {
  const page = read('../src/pages/admin/owner/OwnerInbox.tsx');
  assert.match(page, /ownerFetch<\{ messages: ChatMessage\[\]; total\?: number \}>/);
  assert.match(page, /setConvMessagesTotal\(typeof res\.total === 'number' \? res\.total : null\)/);
  assert.match(page, /ownerTranscriptCoverageNote\(convMessages\.length, convMessagesTotal\)/);
});
