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
    expect(page).toContain("title=\"Couldn't load widget settings\"");
    expect(page).toContain('if (loadFailed || !configLoaded)');
  });
  it('does not claim a live connection or online state from a config load', () => {
    expect(page).not.toContain('Workspace connected');
    expect(page).not.toContain('>Online<');
  });
});

describe('settings invite link + webhook secret', () => {
  const page = read('pages/admin/settings/SettingsPage.tsx');
  it('surfaces the one-time invite link instead of claiming an email was sent', () => {
    expect(page).toContain('/invite/${encodeURIComponent(res.token)}');
    expect(page).toContain('No email was sent');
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
    expect(page).toContain('Back to session list');
    expect(page).toContain('100dvh');
  });
  it('funnel rows stack on small screens', () => {
    const page = read('pages/admin/analytics/AnalyticsDashboard.tsx');
    expect(page).toContain('flex flex-col gap-2 rounded-xl border border-hairline bg-surface-2/60 p-3 sm:flex-row');
    expect(page).not.toContain("'All time'");
  });
});

describe('dashboard honesty', () => {
  const page = read('pages/admin/dashboard/DashboardPage.tsx');
  it('treats non-2xx dashboard responses as load failures, not zero data', () => {
    expect(page).toContain('if (!res.ok) throw new Error');
    expect(page).toContain('Some dashboard data could not be loaded');
    expect(page).toContain("'Plan unavailable'");
  });
  it('renders unmeasured metrics as unavailable instead of fabricated zeros', () => {
    expect(page).toContain('healthScore ??');
    expect(page).toContain("resolutionRate === null ? '—'");
    expect(page).not.toContain('Everything looks good');
    expect(page).not.toContain('Most asked topics');
  });
});
