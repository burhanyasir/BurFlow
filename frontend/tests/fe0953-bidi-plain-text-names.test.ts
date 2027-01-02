// Team FE 2026-12-27 09:53 PKT — remaining name-bearing plain-text
// interpolations (integrate-0853 next list). fe0832 isolated the 14
// aria-label sites; the same class remained where a name is baked
// into a plain string that cannot carry <bdi>: window.confirm
// prompts, the toast/dialog label helpers, toast/notice joins
// (recipients, invalid URLs, file name, fetched URL) and component
// title props typed as string (PageHead/EmptyState). An Arabic
// tenant/visitor/file/query name pulls the fixed English head/tail
// into its RTL run and the prompt/label reorders. Fix is the fe0653
// /fe0832 pattern exactly: FSI (U+2068) … PDI (U+2069) around the
// interpolated value only (each join item separately), fixed
// heads/tails and plan/amount/currency enums outside, reassembled
// text identical apart from invisible marks, nothing new shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const toastCore: any = await import(join(here, '..', 'src/hooks/toastCore.ts'));
const dialogCore: any = await import(join(here, '..', 'src/hooks/dialogCore.ts'));

const FSI = '\\\\u2068';
const PDI = '\\\\u2069';
// `head \u2068${expr}\u2069 tail` in source text (no backtick anchors:
// several sites interpolate mid-string, heads are distinctive).
const isolated = (head: string, expr: string, tail = '') =>
  new RegExp(head + FSI + '\\$\\{' + expr + '\\}' + PDI + tail);

test('helpers: toast dismiss + dialog close labels isolate the name', () => {
  assert.equal(toastCore.toastDismissLabel('Saved'),
    'Dismiss notification: \u2068Saved\u2069');
  assert.equal(dialogCore.dialogCloseLabel('modal', 'Scan a Website'),
    'Close modal: \u2068Scan a Website\u2069');
  assert.equal(dialogCore.dialogCloseLabel('drawer', '  '), 'Close drawer',
    'blank title stays the plain fixed label, no dangling marks');
  assert.equal(dialogCore.dialogCloseLabel('modal', undefined), 'Close modal');
});

test('confirm: manual billing tenant name + owner email isolated', () => {
  const s = read('src/pages/admin/billing/AdminManualBilling.tsx');
  assert.doesNotMatch(s, /window\.confirm\(`Change \$\{tenant\.tenantName\}/);
  assert.match(s, isolated('Change ', 'tenant\\.tenantName', ' \\('));
  assert.match(s, isolated('\\(', 'tenant\\.ownerEmail', '\\) from the '));
});

test('confirm: owner admin tenant name x3 + request label x2 isolated', () => {
  // Plan/status/restart confirms moved to AdminCommandCentre
  // 2027-01-02 (tenant always present there: t.name); plan-request
  // approve/reject labels stay in OwnerAdminPanel.
  const s = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.doesNotMatch(s, /title: `(Move|Set|Restart) \$\{t\.name\}/);
  assert.match(s, isolated('Move ', 't\\.name', ' to the '));
  assert.match(s, isolated('Set ', 't\\.name', ' to '));
  assert.match(s, isolated('Restart ', 't\\.name', ' on the '));
  const panel = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  const labels = panel.match(/` \(\\u2068\$\{label\}\\u2069\)`/g) || [];
  assert.equal(labels.length, 2, 'approve + reject request label isolated');
});

test('confirm: owner inbox subject + payer email isolated, amount outside', () => {
  const s = read('src/pages/admin/owner/OwnerInbox.tsx');
  assert.match(s, isolated('Close the support conversation "', 'ticket\\.subject', '" from '));
  assert.match(s, isolated('" from ', 'ticket\\.user_email', '\\?'));
  assert.match(s, isolated(' from ', 'payment\\.user_email', ' and start their '));
  assert.match(s, isolated(' payment from ', 'payment\\.user_email', '\\?'));
  assert.doesNotMatch(s, /\\u2068\$\{payment\.amount\}/, 'amount is not name-bearing');
});

test('confirm: owner powers tenant name isolated', () => {
  const s = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.doesNotMatch(s, /confirm\(`Move \$\{item\.name\}/);
  assert.match(s, isolated('Move ', 'item\\.name', ' to the '));
});

test('toast/notice joins: recipients + invalid URLs isolated per item', () => {
  const auto = read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.doesNotMatch(auto, /res\.recipients\.join/);
  assert.match(auto, /res\.recipients\.map\(\(r: string\) => `\\u2068\$\{r\}\\u2069`\)\.join\(', '\)/);
  for (const f of ['src/pages/tools/XmlSitemapGeneratorPage.tsx',
                   'src/pages/tools/SitemapIndexGeneratorPage.tsx']) {
    const s = read(f);
    assert.doesNotMatch(s, /invalid\.slice\(0, 2\)\.join/, f);
    assert.match(s, /invalid\.slice\(0, 2\)\.map\(\(u\) => `\\u2068\$\{u\}\\u2069`\)\.join\(', '\)/, f);
  }
});

test('toast: file name + fetched/invalid URL isolated', () => {
  const conv = read('src/components/tools/ConverterTool.tsx');
  assert.match(conv, isolated('Converted ', 'file\\.name', ' to Markdown'));
  assert.match(conv, isolated(' — ', 'file\\.name', ' looks like '));
  assert.match(conv, isolated('Loaded ', 'file\\.name', ' — detected '));
  const doc = read('src/pages/tools/DocumentToMarkdownPage.tsx');
  assert.match(doc, isolated('Loaded ', 'file\\.name', ' — detected '));
  const faq = read('src/components/tools/FaqSourceTool.tsx');
  assert.match(faq, isolated('Invalid URL: ', 'url'));
  assert.match(faq, isolated('Could not fetch ', 'url', ' \\(cross-origin blocked\\)'));
});

test('title props: workspace name + search query isolated', () => {
  const dash = read('src/pages/admin/dashboard/DashboardPage.tsx');
  assert.doesNotMatch(dash, /sub=\{`\$\{workspaceName\}, last 7 days`\}/);
  assert.match(dash, isolated('sub=\{`', 'workspaceName', ', last 7 days`\}'));
  const conv = read('src/pages/admin/conversations/ConversationDashboard.tsx');
  assert.doesNotMatch(conv, /No conversations match “\$\{query\}”/);
  assert.match(conv, isolated('No conversations match “', 'query', '”'));
});

test('fixed-string confirms untouched (no name interpolated)', () => {
  const billing = read('src/pages/admin/billing/BillingDashboard.tsx');
  assert.doesNotMatch(billing, /window\.confirm\([^)]*\\u2068/);
  const settings = read('src/pages/admin/settings/SettingsPage.tsx');
  assert.doesNotMatch(settings, /window\.confirm\('[^']*\\u2068/);
});
