// Team4 2026-12-27 08:32 PKT — plain-text attribute interpolation
// slice from integrate-0753 next list. JSX text joins got <bdi>
// isolates in fe0453/fe0553/fe0632/fe0653/fe0753, but aria-label
// is a plain string: an Arabic tenant/lead/doc/member name baked
// into "Delete <name>" / "Stage for <name> …" pulls the fixed
// English head/tail into its RTL run, so the accessible name (and
// any tooltip rendering of it) visually reorders. Plain text
// cannot carry <bdi>; the equivalent is FSI (U+2068) … PDI
// (U+2069) around the interpolated value only — exactly the
// fe0653 LeadInbox scoring-reasons title precedent. Fixed
// heads/tails stay outside the isolate, reassembled text is
// identical apart from the two invisible marks, no content or
// privacy change, nothing new collected or displayed.
// Scope: every admin/dashboard aria-label interpolating an
// owner/visitor-typed name (tenant, visitor, lead, doc title,
// member, tag, domain, suggested question). Fixed labels, page
// numbers, colours and channel/plan enums are not name-bearing
// and stay untouched; dialog/toast label helpers and component
// title props are the separate next candidates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const FSI = '\\\\u2068';
const PDI = '\\\\u2069';
// `head \u2068${expr}\u2069 tail` in source text.
const isolated = (head: string, expr: string, tail = '') =>
  new RegExp('`' + head + FSI + '\\$\\{' + expr + '\\}' + PDI + tail + '`');

test('workspace switcher: current tenant name isolated in aria-label', () => {
  const s = read('src/components/dashboard/WorkspaceSwitcher.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Switch workspace, currently \$\{tenant\.name\}`\}/,
    'tenant name still plain-interpolated');
  assert.match(s, isolated('Switch workspace, currently ', 'tenant\\.name'),
    'tenant name FSI/PDI isolated, fixed head outside');
});

test('autopilot: visitor name isolated, channel tail outside', () => {
  const s = read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.doesNotMatch(s, /Draft replies for \$\{row\.visitorName/,
    'visitor name still plain-interpolated');
  assert.match(s, isolated('Draft replies for ',
    "row\\.visitorName \\|\\| row\\.visitorEmail \\|\\| 'visitor'",
    ' on \\$\\{row\\.channel\\}'),
    'visitor name/email isolated, channel tail outside');
});

test('manual billing: tenant name isolated in plan group label', () => {
  const s = read('src/pages/admin/billing/AdminManualBilling.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Change plan for \$\{t\.tenantName\}`\}/,
    'tenant name still plain-interpolated');
  assert.match(s, isolated('Change plan for ', 't\\.tenantName'),
    'tenant name FSI/PDI isolated');
});

test('conversation detail: owner-typed tag isolated in remove label', () => {
  const s = read('src/pages/admin/conversations/ConversationDetailPage.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Remove tag \$\{humanise\(tag\)\}`\}/,
    'tag still plain-interpolated');
  assert.match(s, isolated('Remove tag ', 'humanise\\(tag\\)'),
    'tag FSI/PDI isolated');
});

test('knowledge: doc title isolated at all three aria-label sites', () => {
  const s = read('src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.doesNotMatch(s, /aria-label=\{`(Select|Delete) \$\{docTitle\(doc\)\}`\}/,
    'doc title still plain-interpolated');
  assert.doesNotMatch(s, /Try reading \$\{docTitle\(doc\)\} again/,
    'doc title still plain-interpolated before fixed tail');
  assert.match(s, isolated('Select ', 'docTitle\\(doc\\)'), 'select label isolated');
  assert.match(s, isolated('Try reading ', 'docTitle\\(doc\\)', ' again'),
    'retry label isolated, " again" tail outside');
  assert.match(s, isolated('Delete ', 'docTitle\\(doc\\)'), 'delete label isolated');
});

test('lead inbox: lead name/company isolated in stage label', () => {
  const s = read('src/pages/admin/leads/LeadInboxPage.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Stage for \$\{lead\.name/,
    'lead name still plain-interpolated');
  assert.match(s, isolated('Stage for ', "lead\\.name \\|\\| lead\\.company \\|\\| 'lead'"),
    'lead name/company FSI/PDI isolated');
  // fe0653 precedent untouched: scoring-reasons title keeps its isolates.
  assert.match(s, /reasons\.map\(\(reason\) => `\\u2068\$\{reason\}\\u2069`\)\.join\(' · '\)/,
    'fe0653 title isolates unchanged');
});

test('owner admin: tenant name isolated in days/rename labels', () => {
  // Tenant list/powers moved to AdminCommandCentre 2027-01-02.
  const s = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.doesNotMatch(s, /aria-label=\{`(Days to add|New name) for \$\{t\.name\}`\}/,
    'tenant name still plain-interpolated');
  assert.match(s, isolated('Days to add for ', 't\\.name'), 'days label isolated');
  assert.match(s, isolated('New name for ', 't\\.name'), 'rename label isolated');
});

test('owner powers: tenant name isolated in new-plan label', () => {
  const s = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.doesNotMatch(s, /aria-label=\{`New plan for \$\{item\.name\}`\}/,
    'tenant name still plain-interpolated');
  assert.match(s, isolated('New plan for ', 'item\\.name'),
    'tenant name FSI/PDI isolated');
});

test('settings: member name isolated in remove label', () => {
  const s = read('src/pages/admin/settings/SettingsPage.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Remove \$\{m\.name\}`\}/,
    'member name still plain-interpolated');
  assert.match(s, isolated('Remove ', 'm\\.name'), 'member name FSI/PDI isolated');
});

test('widget: domain and suggested question isolated in remove labels', () => {
  const s = read('src/pages/admin/widget/WidgetDashboard.tsx');
  assert.doesNotMatch(s, /aria-label=\{`Remove \$\{d\}`\}/,
    'domain still plain-interpolated');
  assert.doesNotMatch(s, /aria-label=\{`Remove \$\{q\}`\}/,
    'suggested question still plain-interpolated');
  assert.match(s, isolated('Remove ', 'd'), 'domain FSI/PDI isolated');
  assert.match(s, isolated('Remove ', 'q'), 'question FSI/PDI isolated');
  // Fixed enum/colour labels are not name-bearing: untouched.
  assert.match(s, /aria-label=\{`Set color \$\{c\}`\}/, 'colour label unchanged');
  assert.match(s, /aria-label=\{`\$\{channel\} channel`\}/, 'channel label unchanged');
});

test('no forced-direction marks (LRI/RLI/LRM/RLM) in touched files', () => {
  const files = [
    'src/components/dashboard/WorkspaceSwitcher.tsx',
    'src/pages/admin/autopilot/AutopilotHubPage.tsx',
    'src/pages/admin/billing/AdminManualBilling.tsx',
    'src/pages/admin/conversations/ConversationDetailPage.tsx',
    'src/pages/admin/knowledge/KnowledgeDashboard.tsx',
    'src/pages/admin/leads/LeadInboxPage.tsx',
    'src/pages/admin/owner/OwnerAdminPanel.tsx',
    'src/pages/admin/owner/OwnerPowers.tsx',
    'src/pages/admin/settings/SettingsPage.tsx',
    'src/pages/admin/widget/WidgetDashboard.tsx',
  ];
  for (const f of files) {
    assert.doesNotMatch(read(f), /\\u2066|\\u2067|\\u200e|\\u200f/,
      `${f}: isolate is first-strong only, never forced direction`);
  }
});
