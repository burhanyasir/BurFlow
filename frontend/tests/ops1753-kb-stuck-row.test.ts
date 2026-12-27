// Run: node --test tests/ops1753-kb-stuck-row.test.ts   (from frontend/)
// ops-1632 backend: GET /api/tenants/:id/kb-status returns status
// 'stuck', stuck_document_count and stuck_documents[] (filename,
// status, chunkCount) for docs stuck in-progress past 30min whose
// chunks retrieval never serves. The dashboard never fetched it, so
// Knowledge Health could still read healthy while a document
// silently served nothing. This pins the honest stuck row wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stuckDocumentsOrNull } from '../src/pages/admin/dashboard/dashboardMetrics.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('stuckDocumentsOrNull: absent/malformed payload is null, never fake empty', () => {
  assert.equal(stuckDocumentsOrNull(undefined), null);
  assert.equal(stuckDocumentsOrNull(null), null);
  assert.equal(stuckDocumentsOrNull({}), null);
  assert.equal(stuckDocumentsOrNull({ stuck_documents: 'nope' }), null);
  assert.equal(stuckDocumentsOrNull({ stuck_document_count: 2 }), null);
});

test('stuckDocumentsOrNull: measured zero stays zero', () => {
  assert.deepEqual(
    stuckDocumentsOrNull({ stuck_document_count: 0, stuck_documents: [] }),
    { total: 0, documents: [] },
  );
});

test('stuckDocumentsOrNull: tenant docs keep filename/status/chunk count', () => {
  const out = stuckDocumentsOrNull({
    status: 'ready',
    stuck_document_count: 3,
    stuck_documents: [
      { documentId: 'd1', filename: 'price-list.pdf', status: 'pending', chunkCount: 12, updatedAt: '2026-12-27T00:00:00Z' },
      { documentId: 'd2', filename: 'menu.pdf', status: 'embedding', chunkCount: 0, updatedAt: '2026-12-27T01:00:00Z' },
      { bogus: true },
      { filename: '', status: 'pending', chunkCount: 5 },
    ],
  });
  assert.equal(out?.total, 3);
  assert.deepEqual(out?.documents, [
    { name: 'price-list.pdf', status: 'pending', chunkCount: 12 },
    { name: 'menu.pdf', status: 'embedding', chunkCount: 0 },
  ]);
});

test('Knowledge Health section renders an honest stuck row, not ready', () => {
  const section = read('src/components/dashboard/sections/DashboardKnowledgeHealthSection.tsx');
  assert.match(section, /stuckDocs/);
  assert.match(section, /[Ss]tuck indexing/);
  assert.match(section, /chunkCount/);
  assert.match(section, /not (?:being )?used|not answering|not served/);
});

test('Executive dashboard fetches kb-status for its own tenant and passes stuck docs', () => {
  const dash = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');
  assert.match(dash, /\/kb-status/);
  assert.match(dash, /stuckDocumentsOrNull/);
  assert.match(dash, /stuckDocs=/);
});
