// Run: node --test tests/dash1232-message-cap-coverage.test.ts (from frontend/)
//
// dash1232 — per-conversation 500-message cap honesty (dash1032
// future plan). Analytics/insights aggregates load only the first
// 500 messages of each scanned chat (messagesByConversationChunked),
// so a longer chat's later messages silently count for nothing
// while the scan note (dash1032) says nothing about it. Backend now
// probes limit+1 and ships messageCappedConversations +
// perConversationMessageLimit; the shared note must name it, stay
// silent on complete/legacy/corrupt payloads, and combine with the
// 5,000-chat scan cut when both bite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conversationScanCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('complete scan but capped chats: note names first-500 cut', () => {
  assert.equal(
    conversationScanCoverageNote(
      { scannedConversations: 40, totalConversations: 40, messageCappedConversations: 2, perConversationMessageLimit: 500 },
      'Chat numbers on this page',
    ),
    'Chat numbers on this page count only the first 500 messages of 2 very long chats — later messages in those chats are not included, so the numbers are not full totals.',
  );
});

test('singular capped chat reads naturally', () => {
  assert.match(
    conversationScanCoverageNote(
      { scannedConversations: 3, totalConversations: 3, messageCappedConversations: 1, perConversationMessageLimit: 500 },
      'Notes and trends below',
    ) ?? '',
    /first 500 messages of 1 very long chat —/,
  );
});

test('both cuts bite: scan cut and message cut both named', () => {
  const note = conversationScanCoverageNote(
    { scannedConversations: 5000, totalConversations: 9000, sampled: true, truncated: true, messageCappedConversations: 7, perConversationMessageLimit: 500 },
    'Chat-quality numbers below',
  ) ?? '';
  assert.match(note, /newest 5,000 of 9,000 chats only/);
  assert.match(note, /first 500 messages of 7 very long chats/);
});

test('no capped chats / legacy payload: silent, nothing invented', () => {
  assert.equal(conversationScanCoverageNote(
    { scannedConversations: 40, totalConversations: 40, messageCappedConversations: 0, perConversationMessageLimit: 500 }, 'X'), null);
  assert.equal(conversationScanCoverageNote(
    { scannedConversations: 40, totalConversations: 40 }, 'X'), null);
});

test('corrupt capped counts never print', () => {
  for (const bad of [-1, Number.NaN, 2.5, 999]) {
    assert.equal(conversationScanCoverageNote(
      { scannedConversations: 40, totalConversations: 40, messageCappedConversations: bad, perConversationMessageLimit: 500 }, 'X'), null, String(bad));
  }
  // Capped count without a usable limit: no invented 500.
  assert.equal(conversationScanCoverageNote(
    { scannedConversations: 40, totalConversations: 40, messageCappedConversations: 2 }, 'X'), null);
});

test('wiring: insights merge + analytics type carry capped fields', () => {
  const insights = read('../src/pages/admin/insights/InsightsDashboard.tsx');
  assert.match(insights, /messageCappedConversations: body\.messageCappedConversations/);
  assert.match(insights, /perConversationMessageLimit: body\.perConversationMessageLimit/);
  const types = read('../src/types/conversation-intelligence.ts');
  assert.match(types, /messageCappedConversations\?: number;/);
  assert.match(types, /perConversationMessageLimit\?: number;/);
});
