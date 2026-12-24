// Team 8 P0 Phase 1 (2026-12-24 10:32 PKT) — owner dashboard surface for
// knowledge gaps + quality score. Backend dark stack is live behind
// BURFLOW_KNOWLEDGE_QUALITY (OFF): routes mount only when the flag is ON,
// so flag OFF answers 404 and the panel must render NOTHING (no live
// change, no error noise). Flag ON: owner sees the weekly quality summary,
// worst conversations, ranked gaps, and can draft -> write answer ->
// approve (KB is never auto-filled; approve needs the owner's own text).
// Pure core is unit-tested; panel/page wiring is source-asserted, same
// style as the other frontend tests (no node_modules in this worktree).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  panelStateForStatuses,
  parseQualitySummary,
  parseRankedGaps,
  scoreLabel,
  flagRows,
} from '../src/components/dashboard/knowledge/knowledgeQualityCore.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('flag OFF (both routes 404, not mounted) hides the panel entirely', () => {
  assert.equal(panelStateForStatuses(404, 404), 'hidden');
  assert.equal(panelStateForStatuses(200, 200), 'ready');
  // Partial failure is an honest error, never a fake empty/zero panel.
  assert.equal(panelStateForStatuses(200, 500), 'error');
  assert.equal(panelStateForStatuses(500, 404), 'error');
  assert.equal(panelStateForStatuses(0, 0), 'error');
});

test('summary: zero turns is not-measured (null score), never a fake 0', () => {
  const empty = parseQualitySummary({
    days: 7, turnCount: 0, conversationCount: 0, avgScore: 0,
    flags: { unavailable: 0, declineInScope: 0, wrongPrice: 0, leak: 0 },
    knowledgeGapTurns: 0, worstConversations: [], worstConversationsTruncated: false,
  });
  assert.equal(empty.avgScore, null);
  assert.equal(scoreLabel(empty.avgScore), 'Not measured yet');

  const real = parseQualitySummary({
    days: 7, turnCount: 12, conversationCount: 4, avgScore: 82,
    flags: { unavailable: 1, declineInScope: 2, wrongPrice: 0, leak: 0 },
    knowledgeGapTurns: 2,
    worstConversations: [{
      conversationId: 'c1', turns: 3, avgScore: 50,
      flags: { unavailable: 1, declineInScope: 1, wrongPrice: 0, leak: 0 },
      knowledgeGapTurns: 1,
    }],
    worstConversationsTruncated: true,
  });
  assert.equal(real.avgScore, 82);
  assert.equal(real.worst[0].conversationId, 'c1');
  assert.equal(real.worstTruncated, true);
  // Malformed payloads degrade to empty, never throw into the dashboard.
  assert.equal(parseQualitySummary(null).turnCount, 0);
  assert.equal(parseQualitySummary('junk').avgScore, null);
});

test('flag rows: plain owner labels, counts kept, zero rows still honest', () => {
  const rows = flagRows({ unavailable: 1, declineInScope: 2, wrongPrice: 0, leak: 0 });
  assert.deepEqual(rows.map((r) => r.count), [2, 1, 0, 0]);
  assert.match(rows[0].label, /could not answer/i);
  assert.match(rows[1].label, /unavailable/i);
});

test('ranked gaps: order kept, truncation metadata surfaced, junk dropped', () => {
  const page = parseRankedGaps({
    gaps: [
      { clusterId: 'g1', topic: 'shipping', openCount: 5, totalCount: 6, lastSeenAt: '2026-12-24T00:00:00Z', exampleQuestions: ['Delivery kitne din?'], exampleQuestionsTruncated: true },
      { clusterId: '', topic: 'broken', openCount: 1, totalCount: 1, exampleQuestions: [] },
      null,
    ],
    totalOpenClusters: 9, returned: 1, limit: 10, hasMore: true,
    candidateLimit: 500, candidatesTruncated: false,
  });
  assert.equal(page.gaps.length, 1);
  assert.equal(page.gaps[0].topic, 'shipping');
  assert.equal(page.gaps[0].exampleQuestionsTruncated, true);
  assert.equal(page.hasMore, true);
  assert.equal(page.totalOpenClusters, 9);
  assert.equal(parseRankedGaps(undefined).gaps.length, 0);
});

test('panel wiring: self-hiding fetch, draft/approve owner-answer flow', () => {
  const panel = read('src/components/dashboard/knowledge/KnowledgeQualityPanel.tsx');
  assert.match(panel, /\/api\/knowledge-quality\/quality\/summary/);
  assert.match(panel, /\/api\/knowledge-quality\/gaps/);
  assert.match(panel, /panelStateForStatuses/);
  assert.match(panel, /state === 'hidden'[^)]*\) return null/);
  assert.match(panel, /\/draft/);
  assert.match(panel, /\/approve/);
  assert.match(panel, /\/dismiss/);
  // Approve is disabled until the owner wrote an answer (KB never auto-filled).
  assert.match(panel, /answer\.trim\(\)\.length < 3/);
});

test('live surface: unanswered page mounts the panel', () => {
  const page = read('src/pages/admin/unanswered/UnansweredDashboard.tsx');
  assert.match(page, /KnowledgeQualityPanel/);
  assert.match(page, /<KnowledgeQualityPanel \/>/);
});
