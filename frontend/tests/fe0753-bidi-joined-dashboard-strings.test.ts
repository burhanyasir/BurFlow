// Team4 2026-12-27 07:53 PKT — next joined-string bidi-isolation
// slice after fe0653 (SignupDashboard tenant name, LeadInbox
// reason/tag joins). Remaining dashboard/onboarding surfaces that
// baked user/tenant-controlled strings into one plain joined string:
//  1. AutopilotHub team-presence line: member names (owner-typed,
//     may be Arabic) joined with ' · ' plus a "(status)" tail.
//  2. DataSources: host/database joined with ' / ' (mobile +
//     desktop) and allowlist columns joined with ', ' after
//     "<table>: " (mobile meta + desktop table) — DB identifiers
//     can be Arabic, and the neutrals reorder around them.
//  3. Step9Success: industry ' • ' productsAndServices join, and
//     the checklist "<business name> — <website>" desc string.
//  4. ConversationDetail timeline: event-detail entries joined
//     with ', ' ("<key>: <value>", values may carry visitor/owner
//     text) and the "<actor> · <date>" line.
// Fix follows fe0553/fe0632/fe0653 exactly: each user/joined item
// its own first-strong <bdi> (never forced LTR), separators and
// fixed tails outside the isolates, reassembled text identical.
// No content/data change, nothing new collected or displayed —
// source evidence only, VM visual with an Arabic tenant at ship
// gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const autopilot = () => read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
const dataSources = () => read('src/pages/admin/data-sources/DataSourcesPage.tsx');
const step9 = () => read('src/pages/admin/onboarding/steps/Step9Success.tsx');
const convDetail = () => read('src/pages/admin/conversations/ConversationDetailPage.tsx');

test('autopilot: team presence names are per-item bdi isolates, not a join', () => {
  const s = autopilot();
  assert.doesNotMatch(s, /\$\{p\.name \|\| 'Team member'\} \(/,
    'presence name still baked into a plain joined string');
  assert.match(s, /<bdi>\{p\.name \|\| 'Team member'\}<\/bdi>/,
    'each presence name isolated first-strong');
  assert.match(s, /plainStatus\(p\.status\)\.toLowerCase\(\)/,
    'status tail unchanged');
});

test('data-sources: host/database are per-item bdi isolates at both render sites', () => {
  const s = dataSources();
  assert.doesNotMatch(s, /\[source\.host, source\.database\]\.filter\(Boolean\)\.join\(' \/ '\)/,
    'host/database join remains');
  assert.equal((s.match(/\[source\.host, source\.database\]\.filter\(Boolean\)\.map\(/g) || []).length, 2,
    'mobile + desktop host/database rendered per-item');
  assert.match(s, /<bdi>\{part\}<\/bdi>/, 'each host/database part isolated');
});

test('data-sources: allowlist columns are per-item bdi isolates at both render sites', () => {
  const s = dataSources();
  assert.doesNotMatch(s, /entry\.columns\.join\(', '\)/, 'columns join remains');
  assert.equal((s.match(/entry\.columns\.map\(/g) || []).length, 2,
    'mobile meta + desktop columns rendered per-item');
  assert.match(s, /<bdi>\{column\}<\/bdi>/, 'each column isolated first-strong');
});

test('step9: industry and products are per-item bdi isolates, not a join', () => {
  const s = step9();
  assert.doesNotMatch(s, /productsAndServices\.join\(' • '\)/,
    'products join remains');
  assert.match(s, /<bdi>\{businessProfile\.industry\}<\/bdi>/,
    'industry isolated first-strong');
  assert.match(s, /productsAndServices\.map\(/, 'products rendered per-item');
  assert.match(s, /<bdi>\{item\}<\/bdi>/, 'each product isolated first-strong');
});

test('step9: checklist business name/website desc isolates both parts', () => {
  const s = step9();
  assert.doesNotMatch(s, /desc: `\$\{data\.workspace\.name\} — \$\{data\.workspace\.website\}`/,
    'checklist desc still a plain interpolated string');
  assert.match(s, /<bdi>\{data\.workspace\.name\}<\/bdi>/,
    'business name isolated first-strong');
  assert.match(s, /<bdi>\{data\.workspace\.website\}<\/bdi>/,
    'website isolated first-strong');
});

test('conversation timeline: detail entries isolate each value, actor isolated', () => {
  const s = convDetail();
  assert.doesNotMatch(s, /\.join\(', '\)/, 'timeline detail join remains');
  assert.match(s, /<bdi>\{humanise\(String\(v\)\)\}<\/bdi>/,
    'each detail value isolated first-strong');
  assert.doesNotMatch(s, /\$\{humanise\(e\.actor\)\} · /,
    'actor still baked into a plain interpolated string');
  assert.match(s, /<bdi>\{humanise\(e\.actor\)\}<\/bdi>/,
    'actor isolated first-strong');
});

test('no forced direction on prose bdi in any touched file', () => {
  for (const s of [autopilot(), dataSources(), step9(), convDetail()]) {
    assert.doesNotMatch(s, /<bdi dir=/, 'bdi never forced direction');
  }
});
