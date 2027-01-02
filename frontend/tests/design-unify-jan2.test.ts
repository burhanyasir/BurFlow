// Run: node --test tests/design-unify-jan2.test.ts (from frontend/)
// Command Centre unification + Claude BurFlow_dashboards design
// (Burhan 2027-01-02): every section shares the Command Centre
// banner/cards/rows system, and the platform-owner panel is split
// into pages instead of one messy page. Source-wiring evidence;
// live visual proof is the VM/Burhan hard-refresh gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, '..', p), 'utf8');

test('PageHead is the Command Centre banner hero everywhere', () => {
  const ui = read('src/components/dash/ui.tsx');
  assert.match(ui, /bg-\[var\(--dash-banner\)\] p-5 text-white shadow-soft sm:mb-5 sm:p-6/);
  assert.match(ui, /text-\[var\(--dash-lime\)\]/);
  assert.match(ui, /export const BannerHead = PageHead/);
  // Command Centre itself keeps the plain head (its own banner follows).
  assert.match(read('src/pages/admin/dashboard/DashboardPage.tsx'), /variant="plain"/);
});

test('one KPI card: StatCard is the Command Centre card, BigNumber delegates', () => {
  const ui = read('src/components/dash/ui.tsx');
  assert.match(ui, /rounded-3xl border border-hairline bg-surface p-5 text-start shadow-soft/);
  assert.match(ui, /font-display text-3xl font-bold tabular-nums tracking-tight sm:text-4xl/);
  const charts = read('src/components/dash/charts.tsx');
  assert.match(charts, /import \{ StatCard \} from '\.\/ui'/);
  assert.match(charts, /<StatCard label=\{label\} value=\{value\}/);
  // Agent workspace uses the shared card, not a local copy.
  const agent = read('src/pages/admin/agent/workspace/AgentWorkspacePage.tsx');
  assert.match(agent, /import \{ StatCard \} from/);
  assert.doesNotMatch(agent, /function StatCard\(/);
});

test('local SectionError copies are gone, ErrorBanner is shared', () => {
  for (const page of [
    'src/pages/admin/billing/BillingDashboard.tsx',
    'src/pages/admin/citations/CitationDashboard.tsx',
    'src/pages/admin/insights/InsightsDashboard.tsx',
    'src/pages/admin/knowledge/KnowledgeDashboard.tsx',
    'src/pages/admin/unanswered/UnansweredDashboard.tsx',
  ]) {
    const src = read(page);
    assert.doesNotMatch(src, /function SectionError\(/, page);
    assert.match(src, /<ErrorBanner /, page);
  }
});

test('Settings body is Panel + DashButton, team who-sees-what present', () => {
  const settings = read('src/pages/admin/settings/SettingsPage.tsx');
  assert.match(settings, /return <Panel className=\{className\}>\{children\}<\/Panel>/);
  assert.doesNotMatch(settings, /from '[^']*components\/ui\/Button'/);
  assert.match(settings, /Who sees what/);
  assert.match(settings, /Only leads and chats assigned to them/);
});

test('agent workspace has no hardcoded hex colours', () => {
  for (const page of [
    'src/pages/admin/agent/workspace/AgentWorkspacePage.tsx',
    'src/pages/admin/agent/workspace/MyChats.tsx',
  ]) {
    assert.doesNotMatch(read(page), /#[0-9a-fA-F]{6}/, page);
  }
});

test('owner panel split into pages with clear nav, powers kept', () => {
  const owner = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  for (const page of ['overview', 'businesses', 'usage', 'plans', 'health', 'flags', 'announcements', 'audit', 'inbox']) {
    assert.match(owner, new RegExp(`id: '${page}'`), page);
  }
  assert.match(owner, /aria-label="Owner pages"/);
  assert.match(owner, /bg-\[var\(--dash-sidebar\)\]/);
  // Legacy deep links still land somewhere real.
  assert.match(owner, /params\.get\('search'\)\) return 'businesses'/);
  // Section-scoped powers, nothing dropped.
  assert.match(owner, /section=\{view\}/);
  assert.match(owner, /section=\{view === 'businesses' \? 'tenants' : view\}/);
  const powers = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.match(powers, /section\?: 'all' \| 'health' \| 'usage' \| 'plans'/);
  const admin = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(admin, /section\?: 'all' \| 'tenants' \| 'flags' \| 'announcements' \| 'audit'/);
});

test('mobile tables become stacked cards, banner actions readable', () => {
  const css = read('src/styles/dashboard.css');
  assert.match(css, /Command Centre unification/);
  assert.match(css, /\.banner-head-actions/);
  assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*?tbody tr\) \{\s*display: block;/);
  assert.match(css, /min-width: 0 !important; display: block;/);
});

test('no section page keeps a local Section/SectionPanel card system', () => {
  const analytics = read('src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(analytics, /<Panel padding="sm">\s*<PanelHead title=\{title\} sub=\{sub\} \/>/);
  const detail = read('src/pages/admin/conversations/ConversationDetailPage.tsx');
  assert.match(detail, /<PanelHead title=\{title\} \/>/);
});

test('every admin page directory still exists (nothing deleted away)', () => {
  const dirs = readdirSync(join(here, '..', 'src/pages/admin'));
  for (const d of ['analytics', 'leads', 'conversations', 'knowledge', 'settings', 'agent', 'owner', 'billing', 'widget']) {
    assert.ok(dirs.includes(d), d);
  }
});
