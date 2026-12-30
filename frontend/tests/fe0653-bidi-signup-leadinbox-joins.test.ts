// Team4 2026-12-27 06:53 PKT — bidi isolation for the joined-string
// surfaces fe0553/fe0632 left: SignupDashboard currentState() baked
// the owner-typed tenant name into one plain string ("<name> · Pro
// plan now · active"), so an Arabic tenant name (متجر النور) pulled
// the ' · ' neutrals and the plan/status tail into the RTL run and
// the line visually reordered. LeadInbox joined scoring reasons
// (mobile + desktop visible lines) and CRM tags (owner-typed, may be
// Arabic) with ' · '/',' into plain strings — same class as the
// fe0632 readiness-factor join. Fix follows fe0553/fe0632 exactly:
// each user/joined item its own first-strong <bdi> (never forced
// LTR), separators outside the isolates, reassembled text identical.
// The desktop reasons tooltip is a plain-text title attribute where
// <bdi> cannot exist, so each reason there is wrapped in FSI/PDI
// (U+2068/U+2069) — the plain-text equivalent isolate, render-only,
// stored data untouched. No content/data change, nothing new
// collected or displayed — source evidence only, VM visual with an
// Arabic tenant at ship gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const signup = () => read('src/pages/admin/owner/SignupDashboard.tsx');
const inbox = () => read('src/pages/admin/leads/LeadInboxPage.tsx');

test('signup: currentState isolates the tenant name, plan/status tail outside', () => {
  const s = signup();
  assert.doesNotMatch(s, /\$\{item\.tenantName \|\| 'Business'\} ·/,
    'tenant name still baked into a plain joined string');
  assert.match(s, /<bdi>\{item\.tenantName \|\| 'Business'\}<\/bdi>/,
    'tenant name in first-strong bdi');
  assert.match(s, /plan now/, 'plan tail unchanged');
  assert.match(s, /Business not found \(may have been deleted\)/,
    'deleted-business fallback unchanged');
  // Both render sites (mobile card + desktop table) use the helper.
  assert.equal((s.match(/\{currentState\(item\)\}/g) || []).length, 2,
    'both currentState render sites kept');
});

test('leadinbox: visible scoring reasons are per-item bdi isolates, not a join', () => {
  const s = inbox();
  assert.doesNotMatch(s, /reasons\.slice\(0, 3\)\.join\(/,
    'visible reasons join remains');
  // dash1653: reasons render through the shared ScoreReasons
  // component (all reasons, no 3-row cut) at both sites.
  assert.equal((s.match(/<ScoreReasons reasons=\{lead\.scoring\?\.reasons\}/g) || []).length, 2,
    'mobile + desktop reasons rendered per-item');
  assert.match(s, /<bdi>\{reason\}<\/bdi>/, 'each reason isolated first-strong');
});

test('leadinbox: CRM tags are per-item bdi isolates, not a join', () => {
  const s = inbox();
  assert.doesNotMatch(s, /tags\.join\(/, 'tags join remains');
  assert.match(s, /lead\.crm\.tags\.map\(/, 'tags rendered per-item');
  assert.match(s, /<bdi>\{tag\}<\/bdi>/, 'each tag isolated first-strong');
});

test('leadinbox: title tooltip isolates each reason with FSI/PDI (plain-text bdi)', () => {
  const s = inbox();
  assert.doesNotMatch(s, /title=\{lead\.scoring \? lead\.scoring\.reasons\.join\(/,
    'raw reasons join in title remains');
  assert.match(s, /reasons\.map\(\(reason\) => `\\u2068\$\{reason\}\\u2069`\)\.join\(' · '\)/,
    'title reasons FSI/PDI-wrapped per item');
});

test('no forced direction on prose bdi in either file', () => {
  for (const s of [signup(), inbox()]) {
    assert.doesNotMatch(s, /<bdi dir=/, 'bdi never forced direction');
  }
});
