// Run: node --test tests/dash-0832-audit-search-debounce.test.ts (from frontend/)
//
// 08:32 PKT 2026-12-31: Settings > Audit Logs fired one /audit fetch per
// keystroke (noted in fix-dash-0353, left unfixed) with no race guard, so
// a slow earlier response could overwrite newer results and the panel
// flickered to skeleton on every character. Search must debounce and
// only the latest request may apply its result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AUDIT_SEARCH_DEBOUNCE_MS,
  isLatestAuditRequest,
} from '../src/lib/audit-log-search-core.ts';

const page = readFileSync(
  new URL('../src/pages/admin/settings/SettingsPage.tsx', import.meta.url),
  'utf8',
);

test('debounce window is a real typing pause, not per-keystroke', () => {
  assert.ok(AUDIT_SEARCH_DEBOUNCE_MS >= 200 && AUDIT_SEARCH_DEBOUNCE_MS <= 500);
});

test('only the latest audit request may apply its response', () => {
  assert.equal(isLatestAuditRequest(3, 3), true);
  assert.equal(isLatestAuditRequest(2, 3), false);
  assert.equal(isLatestAuditRequest(1, 3), false);
});

test('AuditLogsSection debounces search and guards stale responses', () => {
  // Fetch is driven by the debounced value, never the raw keystroke state.
  assert.match(page, /const \[debouncedSearch, setDebouncedSearch\] = useState\(''\)/);
  assert.match(page, /setTimeout\(\(\) => \{ setDebouncedSearch\(search\); \}, AUDIT_SEARCH_DEBOUNCE_MS\)/);
  assert.match(page, /if \(debouncedSearch\) params\.set\('search', debouncedSearch\)/);
  assert.doesNotMatch(page, /if \(search\) params\.set\('search', search\)/);
  // Latest-wins sequence guard on success, error and loading-clear.
  assert.match(page, /const requestSeq = useRef\(0\)/);
  assert.match(page, /isLatestAuditRequest\(seq, requestSeq\.current\)/);
});
