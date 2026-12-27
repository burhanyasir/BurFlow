import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync, readFileSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository,
} from '@conversation-engine/saas-core';

/**
 * Batch F (dash10x-f): widget loadFailed, settings invite link + webhook
 * secret, conversations search q, agent mobile, funnel stack, dashboard
 * honesty. The search behaviour is exercised against the real repository;
 * the frontend pieces have no component-test harness in this repo, so they
 * are pinned as source contracts (the exact strings the UI depends on).
 *
 * hunt-1153 re-pin: six pins went stale when the surfaces evolved in
 * later intentional batches (plain-English copy sweep, owner-clarity
 * setup surfaces, VisitorInsights owning the one visitor funnel,
 * ExecutiveDashboard/shell owning plan + health/resolution metrics,
 * backend-honest invite emailSent). Each pin below was audited against
 * the current surface first — the honesty behaviour is present, in
 * several cases stronger — and now pins the current contract, not the
 * 778385a5-era wording. Do not "fix" a future failure here by deleting
 * the assertion: audit whether the behaviour moved or was lost.
 */

const TEST_DB = join(__dirname, '__test_dash10x_f__.db');
const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

let db: Database.Database;
let conversationRepo: ConversationRepository;
let messageRepo: MessageRepository;
let tenantA = '';
let tenantB = '';

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);

  const ownerA = userRepo.create({ email: 'a@dash10xf.test', password: 'password123', name: 'A' });
  const ownerB = userRepo.create({ email: 'b@dash10xf.test', password: 'password123', name: 'B' });
  tenantA = tenantRepo.create({ name: 'Tenant A', ownerId: ownerA.id }).id;
  tenantB = tenantRepo.create({ name: 'Tenant B', ownerId: ownerB.id }).id;

  const add = (tenantId: string, sessionId: string, content: string) => {
    const conv = conversationRepo.create(tenantId, sessionId);
    messageRepo.create({ conversationId: conv.id, tenantId, role: 'user', content, sequenceNumber: 1 });
    return conv;
  };
  add(tenantA, 'sess-alpha', 'Do you deliver to Lahore on weekends?');
  add(tenantA, 'sess-beta', 'What is the price of the cooling vest?');
  add(tenantA, 'sess-gamma', 'Is there a 100% guarantee?');
  add(tenantB, 'sess-delta', 'Do you deliver to Lahore on weekends?');
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('conversations search q', () => {
  it('matches message text case-insensitively within the tenant only', () => {
    const res = conversationRepo.listByTenant(tenantA, 1, 20, undefined, 'LAHORE');
    expect(res.total).toBe(1);
    expect(res.conversations[0].sessionId).toBe('sess-alpha');
  });

  it('matches session id', () => {
    const res = conversationRepo.listByTenant(tenantA, 1, 20, undefined, 'sess-beta');
    expect(res.total).toBe(1);
    expect(res.conversations[0].lastMessage).toContain('cooling vest');
  });

  it('treats LIKE metacharacters literally', () => {
    // A bare % must not match every conversation.
    expect(conversationRepo.listByTenant(tenantA, 1, 20, undefined, '%').total).toBe(1);
    expect(conversationRepo.listByTenant(tenantA, 1, 20, undefined, '100%').total).toBe(1);
    expect(conversationRepo.listByTenant(tenantA, 1, 20, undefined, '_').total).toBe(0);
  });

  it('combines with the status filter and leaves unfiltered listing intact', () => {
    expect(conversationRepo.listByTenant(tenantA, 1, 20).total).toBe(3);
    expect(conversationRepo.listByTenant(tenantA, 1, 20, 'ended', 'Lahore').total).toBe(0);
    expect(conversationRepo.listByTenant(tenantB, 1, 20, undefined, 'Lahore').total).toBe(1);
  });

  it('route forwards q and the page reads and sends it', () => {
    const route = readFileSync(join(__dirname, '../routes/conversations.ts'), 'utf8');
    expect(route).toContain('req.query.q');
    const page = read('pages/admin/conversations/ConversationDashboard.tsx');
    expect(page).toContain("searchParams.get('q')");
    expect(page).toContain('&q=${encodeURIComponent(query)}');
  });
});

describe('widget loadFailed', () => {
  const page = read('pages/admin/widget/WidgetDashboard.tsx');
  it('pauses editing and saving after a failed load', () => {
    expect(page).toContain('const [loadFailed, setLoadFailed] = useState(false)');
    expect(page).toContain('setLoadFailed(true)');
    // Current copy (owner-clarity sweep): failed load replaces the
    // editor with a paused-editing state + Retry, and save stays gated.
    expect(page).toContain("title=\"Couldn't load your chat settings\"");
    expect(page).toContain('Editing is paused until they load, so the defaults on this page can never overwrite your real settings.');
    expect(page).toContain('{loadFailed && configLoaded ? (');
    expect(page).toContain('if (loadFailed || !configLoaded)');
  });
  it('does not claim a live connection or online state from a config load', () => {
    expect(page).not.toContain('Workspace connected');
    expect(page).not.toContain('>Online<');
  });
});

describe('settings invite link + webhook secret', () => {
  const page = read('pages/admin/settings/SettingsPage.tsx');
  it('surfaces the one-time invite link and only claims an email when the backend sent one', () => {
    expect(page).toContain('/invite/${encodeURIComponent(res.token)}');
    // Backend returns honest emailSent (routes/team.ts); both branches
    // are pinned so the UI can never claim a send that did not happen.
    expect(page).toContain("'; an invitation email was also sent.'");
    expect(page).toContain("' and no email was sent.'");
    expect(page).toContain('Invitation created, but the email could not be sent — copy the link below and share it.');
    expect(page).not.toContain("addToast('Invitation sent'");
  });
  it('captures the one-time webhook signing secret on create and regenerate', () => {
    expect(page).toContain('setGeneratedSecret({ secret: res.signingSecret, url: formUrl })');
    expect(page).toContain('/regenerate-secret');
    expect(page).toContain('It will not be shown again');
  });
  it('invite link lands on a real accept route', () => {
    expect(read('App.tsx')).toContain('path="/invite/:token"');
    expect(read('pages/auth/AcceptInvitePage.tsx')).toContain('/team/invitations/accept/');
  });
});

describe('agent mobile + funnel stack', () => {
  it('agent inbox shows one pane at a time on mobile with a back control', () => {
    const page = read('pages/admin/agent/AgentInboxPage.tsx');
    expect(page).toContain("selected ? 'hidden md:flex' : 'flex'");
    expect(page).toContain("selected ? 'flex' : 'hidden md:flex'");
    // Current back control: mobile-only, clears the selection.
    expect(page).toContain('aria-label="Back to chat list"');
    expect(page).toContain('onClick={() => setSelectedId(null)}');
    expect(page).toContain('md:hidden');
    expect(page).toContain('100dvh');
  });
  it('one visitor funnel, rows stack on small screens', () => {
    // AnalyticsDashboard no longer renders its own funnel rows;
    // VisitorInsights owns the one visitor funnel (no second funnel
    // with different numbers), its rows are block-stacked HBar rows.
    const page = read('pages/admin/analytics/AnalyticsDashboard.tsx');
    expect(page).toContain('<VisitorInsights kind={kind} />');
    expect(page).not.toContain("'All time'");
    const insights = read('components/dash/VisitorInsights.tsx');
    expect(insights).toContain('How far visitors got');
    expect(insights).toContain('<div className="space-y-3">');
    expect(insights).toContain('<HBar key={row.label}');
  });
});

describe('dashboard honesty', () => {
  const page = read('pages/admin/dashboard/DashboardPage.tsx');
  // Plan/health/resolution moved to ExecutiveDashboard (+ shell plan
  // label) in the owner-home redesign; pin them where they now live.
  const executive = read('pages/admin/dashboard/ExecutiveDashboard.tsx');
  it('treats non-2xx dashboard responses as load failures, not zero data', () => {
    expect(page).toContain('if (!res.ok) throw new Error');
    expect(page).toContain('Some dashboard data could not be loaded');
    expect(page).toContain('Unavailable values show as — rather than zero.');
    expect(executive).toContain("'Plan unavailable'");
    expect(read('components/dash/shell.tsx')).toContain("'Plan unavailable'");
  });
  it('renders unmeasured metrics as unavailable instead of fabricated zeros', () => {
    // Null-not-zero helpers (dashboardMetrics, unit-tested in
    // frontend/tests/dashboard-metrics.test.ts) drive both surfaces.
    expect(page).toContain("import { rateOrNull, coverageOrNull, countOrNull } from './dashboardMetrics';");
    expect(executive).toContain('healthScoreOrNull([');
    expect(executive).toContain('const resolutionRate = rateOrNull(analyticsData?.qualificationCompletionRate, analyticsData?.totalSessions);');
    expect(page).not.toContain('Everything looks good');
    expect(page).not.toContain('Most asked topics');
    expect(executive).not.toContain('Everything looks good');
    expect(executive).not.toContain('Most asked topics');
  });
});
