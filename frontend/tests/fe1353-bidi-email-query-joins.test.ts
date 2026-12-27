// Team FE 2026-12-27 13:53 PKT — user-typed email/title/query string
// joins sweep (integrate-1253 next list). Overlap-grep first: fe1153
// isolated analytics/file/welcome/URL joins; fe0832/fe0953 the
// aria-label/confirm/toast name joins; ConversationDashboard's
// empty-state title already isolates the query. Remaining real class:
// the same user-typed values joined into fixed English frames at
// other surfaces — typed email in LeadCaptureModal's success sentence
// (JSX outside dash), the search query in the Clear button (JSX),
// follow-up email prefix + assign-label name (JSX), plan-request
// email in the approve/reject confirm label (plain string, nested
// inside fe0953's whole-label isolate), and HBar's aria-label where
// the label can be an Arabic concern/CTA/path row (visible label
// already <bdi>, aria join was not). Fix is the established pattern:
// <bdi> for JSX joins, FSI (U+2068) … PDI (U+2069) around the value
// only in strings, frame/numbers outside, reassembled text identical
// apart from invisible marks, nothing new collected/displayed.
// Excluded after grep: document.title join (static page titles, marks
// would land in the tab/SEO title), copyable tool outputs (prompt /
// sitemap markdown — marks would pollute copied text), mailto hrefs
// and standalone email/name renders (not joins), static-label joins
// (plan/tool/day names).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const FSI = '\\\\u2068';
const PDI = '\\\\u2069';
const isolated = (head: string, expr: string, tail = '') =>
  new RegExp(head + FSI + '\\$\\{' + expr + '\\}' + PDI + tail);

test('lead capture modal: typed email isolated in success sentence', () => {
  const s = read('src/components/LeadCaptureModal.tsx');
  assert.doesNotMatch(s, /` for \$\{email\}`/);
  assert.match(s, /results\{email \? <> for <bdi>\{email\}<\/bdi><\/> : ''\}\./);
});

test('conversation dashboard: clear-search query isolated, title isolate kept', () => {
  const s = read('src/pages/admin/conversations/ConversationDashboard.tsx');
  assert.doesNotMatch(s, /Clear “\{query\}”/);
  assert.match(s, /Clear “<bdi>\{query\}<\/bdi>”/);
  assert.match(s, isolated('No conversations match “', 'query', '”'));
});

test('follow-up queue: email prefix and assign-label name isolated', () => {
  const s = read('src/pages/admin/followups/FollowUpQueuePage.tsx');
  assert.doesNotMatch(s, /`\$\{fu\.email\} · `/);
  assert.match(s, /\{fu\.email && \(fu\.name \|\| fu\.company\) \? <><bdi>\{fu\.email\}<\/bdi> · <\/> : ''\}/);
  assert.doesNotMatch(s, /Who should follow up with \{name\}\?/);
  assert.match(s, /Who should follow up with <bdi>\{name\}<\/bdi>\?/);
  // Standalone name link isolate (fe0553) untouched.
  assert.match(s, /<bdi>\{name\}<\/bdi>\s*<\/Link>/);
});

test('owner admin: plan-request email isolated in approve/reject labels', () => {
  const s = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.doesNotMatch(s, /handleApproveRequest\(req\.id, `\$\{req\.user_email\} · /);
  assert.doesNotMatch(s, /handleRejectRequest\(req\.id, `\$\{req\.user_email\} · /);
  assert.match(s, isolated('handleApproveRequest\\(req\\.id, `', 'req\\.user_email', ' · \\$\\{planLabel\\(req\\.requested_plan\\)\\} plan`\\)'));
  assert.match(s, isolated('handleRejectRequest\\(req\\.id, `', 'req\\.user_email', ' · \\$\\{planLabel\\(req\\.requested_plan\\)\\} plan`\\)'));
});

test('hbar: aria-label isolates the row label, value outside', () => {
  const s = read('src/components/dash/charts.tsx');
  assert.doesNotMatch(s, /aria-label=\{`\$\{label\}: \$\{display \?\? value\}`\}/);
  assert.match(s, isolated('aria-label=\\{`', 'label', ': \\$\\{display \\?\\? value\\}`\\}'));
  // Visible label keeps its <bdi> / per-segment isolates (fe0453).
  assert.match(s, /: <bdi>\{label\}<\/bdi>\}/);
});
