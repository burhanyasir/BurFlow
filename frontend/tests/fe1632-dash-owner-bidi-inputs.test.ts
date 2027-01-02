// Team4 2026-12-28 16:32 PKT — dashboard/owner bidi residuals after
// fe1432 (six chat composers) + hunt-1553-fe (widget chip silent,
// no overlap: that slice is engine widget send paths, this is
// frontend dashboard/owner surfaces). Remaining real class: the
// free-text fields an owner/tenant authors or searches in the
// business/visitor language were still LTR-only — widget greeting/
// launcher/starter-question copy shown to visitors, support
// subject/message, conversation note/custom tag, knowledge-gap
// question/answer + quality-panel answer, data-source name;
// search boxes for Arabic names/messages/documents (shell chats
// x2, conversations, knowledge, owner businesses, signups,
// manual billing); owner create/rename business name. Arabic/Urdu
// typing there stays left-aligned and neutrals (numbers, trailing
// punctuation) reorder. Plus two accessible-name residuals fe0832
// missed: OwnerAdminPanel override plan/expiry aria-labels plain-
// interpolated the tenant name (extend-days/rename beside them
// already FSI/PDI-isolated), and OwnerPowers tenant-name <option>s
// had no dir (LeadInbox lead option precedent is dir="auto").
// Excluded after audit: email/url/password/number/date/colour/
// code fields (LTR by nature), DashboardSearch/DashboardTopbar
// (no live importer), enum/number aria-label joins. Fix pattern
// is the established one: dir="auto" on human-language inputs,
// FSI/PDI around the name only in plain-string aria-labels.
// Source evidence only, no visual claim — VM visual at ship gate
// still owed. Analytics/consent/Google Fonts untouched (Burhan
// decisions, pending list only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('widget authoring: greeting/launcher/starter dir=auto, starter list truncates by direction', () => {
  const s = read('src/pages/admin/widget/WidgetDashboard.tsx');
  assert.match(s, /<textarea id="widget-greeting" dir="auto"/);
  assert.match(s, /<input id="widget-launcher-text" dir="auto"/);
  assert.match(s, /<input id="widget-starter-question" dir="auto"/);
  assert.match(s, /<span dir="auto" className="min-w-0 flex-1 truncate text-sm text-foreground\/80">\{q\}<\/span>/);
  assert.doesNotMatch(s, /<span className="min-w-0 flex-1 truncate text-sm text-foreground\/80">\{q\}<\/span>/);
});

test('support + conversation authoring: subject/message/note/tag dir=auto', () => {
  const b = read('src/pages/admin/billing/BillingDashboard.tsx');
  assert.match(b, /id="billing-support-subject"\s*\n\s*dir="auto"/);
  assert.match(b, /id="billing-support-message"\s*\n\s*dir="auto"/);
  const c = read('src/pages/admin/conversations/ConversationDetailPage.tsx');
  assert.match(c, /id="note-message"\s*\n\s*dir="auto"/);
  assert.match(c, /id="custom-tag"\s*\n\s*dir="auto"/);
});

test('knowledge authoring: quality answer/title/description dir=auto', () => {
  // (KbGapConvertModal pins removed with that dead component, 2027-01-02.)
  const q = read('src/components/dashboard/knowledge/KnowledgeQualityPanel.tsx');
  assert.match(q, /id=\{`kq-answer-\$\{gap\.clusterId\}`\}\s*\n\s*dir="auto"/);
  assert.match(q, /<p dir="auto" className="text-sm font-medium">\{draft\.title\}<\/p>/);
  assert.match(q, /<p dir="auto" className="text-xs text-muted-foreground">\{draft\.description\}<\/p>/);
  const d = read('src/pages/admin/data-sources/DataSourcesPage.tsx');
  assert.match(d, /id="ds-name"\s*\n\s*dir="auto"/);
});

test('search boxes: shell chats x2 + conversations/knowledge/owner/signup/manual-billing dir=auto', () => {
  const shell = read('src/components/dash/shell.tsx');
  assert.equal((shell.match(/aria-label="Search chats"\s*\n\s*dir="auto"/g) || []).length, 2, 'desktop + mobile shell search');
  assert.equal((shell.match(/autoFocus\s*\n\s*aria-label="Search chats"\s*\n\s*dir="auto"/g) || []).length, 1, 'mobile shell search');
  const conv = read('src/pages/admin/conversations/ConversationDashboard.tsx');
  assert.match(conv, /placeholder="Search messages…"\s*\n\s*dir="auto"/);
  const know = read('src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(know, /id="knowledge-search"\s*\n\s*dir="auto"/);
  // Owner business search lives in AdminCommandCentre since the
  // duplicate OwnerAdminPanel list was removed (2027-01-02).
  const owner = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(owner, /id="owner-tenant-search"\s*\n\s*dir="auto"/);
  const signup = read('src/pages/admin/owner/SignupDashboard.tsx');
  assert.match(signup, /id="signup-search"\s*\n\s*dir="auto"/);
  const manual = read('src/pages/admin/billing/AdminManualBilling.tsx');
  assert.match(manual, /id="manual-billing-search"\s*\n\s*dir="auto"/);
});

test('owner business name: create + rename dir=auto, override aria-labels FSI/PDI-isolated', () => {
  const s = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.match(s, /id="owner-create-tenant-name"\s*\n\s*dir="auto"/);
  // Rename + override moved to AdminCommandCentre with the powers
  // when the duplicate list was removed (2027-01-02).
  const cc = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(cc, /aria-label=\{`New name for \\u2068\$\{t\.name\}\\u2069`\}\s*\n\s*dir="auto"/);
  assert.doesNotMatch(cc, /aria-label=\{`Override plan for \$\{t\.name\}`\}/, 'plain tenant name in override-plan label');
  assert.doesNotMatch(cc, /aria-label=\{`Override expiry date for \$\{t\.name\}`\}/, 'plain tenant name in override-expiry label');
  assert.match(cc, /aria-label=\{`Override plan for \\u2068\$\{t\.name\}\\u2069`\}/);
  assert.match(cc, /aria-label=\{`Override expiry date for \\u2068\$\{t\.name\}\\u2069`\}/);
});

test('owner powers: tenant-name options dir=auto (both selects)', () => {
  const s = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.equal((s.match(/<option key=\{t\.id\} value=\{t\.id\} dir="auto">\{t\.name\}<\/option>/g) || []).length, 2);
  assert.doesNotMatch(s, /<option key=\{t\.id\} value=\{t\.id\}>\{t\.name\}<\/option>/);
});
