/**
 * security77 (team6 sup0432): the last three mail channels have NO
 * flood ceiling — booking-reminder dispatch, copilot follow-up
 * approve sends, and ROI report sends.
 *
 * Reminders: dispatch sends due reminders for confirmed bookings to
 * the visitor-supplied booking email. Confirm/reschedule rebuilds
 * the reminder queue fresh (buildReminders), so a tenant owner who
 * names a victim as the booking email and churns the slot by a
 * minute at a time (slot ~1h out, so the 1h reminder is due
 * immediately) re-queues a due reminder on every churn; the manual
 * reminders/run route (or the 5-minute scheduler) sends each one.
 * The booking-decision email on the same churn is capped
 * (security76); the reminder email was not. Many confirmed bookings
 * naming the same victim multiply it further.
 *
 * Follow-ups: an admin approving queued autopilot follow-ups emails
 * each lead's address. One lead is bounded (cooldown/maxTouches),
 * but nothing bounds the recipient: N leads naming the same victim
 * (consent recorded via the booking flow / CRM) approved in a loop
 * is N emails to that inbox, bounded only by per-IP limiters.
 *
 * ROI reports: manual runs are capped 10/hour PER TENANT
 * (security60) and scheduled runs are cadence-gated, but workspaces
 * are mintable across accounts at the 120/15min account ceiling
 * (security71/72; security79 later capped one owner at 20
 * workspaces, so the fixture below rotates synthetic owners the
 * way a multi-account minter would), each mailing up to 10
 * admin-chosen recipients — no per-recipient or global bound
 * across minted tenants.
 *
 * Fix (security73-76 pattern): separate per-recipient + global
 * budgets per channel in services/email, claimed synchronously
 * both-or-neither only when a real send is about to happen
 * (no-consent/opt-out/not-configured/not-queued/disabled dispatches
 * consume nothing), claimed slot not refunded on provider failure.
 * Bound the SENDS, never the underlying state: reminders stay
 * queued inside their grace window, follow-up drafts stay queued
 * for a later approve, ROI failure is recorded honestly.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
  MAX_WORKSPACES_PER_OWNER,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import {
  createCopilotAutopilotRoutes, saveAutopilotConfig, runDueAutopilotForTenant,
  AutopilotDeps,
} from '../routes/copilot-autopilot';
import { DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import * as emailModule from '../services/email';

const REMINDER_PER_RECIPIENT_CAP: number =
  (emailModule as any).REMINDER_EMAIL_PER_RECIPIENT_MAX_PER_HOUR ?? 20;
const REMINDER_GLOBAL_CAP: number =
  (emailModule as any).REMINDER_EMAIL_GLOBAL_MAX_PER_WINDOW ?? 240;
const FOLLOWUP_PER_RECIPIENT_CAP: number =
  (emailModule as any).FOLLOWUP_EMAIL_PER_RECIPIENT_MAX_PER_HOUR ?? 10;
const FOLLOWUP_GLOBAL_CAP: number =
  (emailModule as any).FOLLOWUP_EMAIL_GLOBAL_MAX_PER_WINDOW ?? 120;
const ROI_PER_RECIPIENT_CAP: number =
  (emailModule as any).ROI_EMAIL_PER_RECIPIENT_MAX_PER_HOUR ?? 20;
const ROI_GLOBAL_CAP: number =
  (emailModule as any).ROI_EMAIL_GLOBAL_MAX_PER_WINDOW ?? 240;

// Global budgets are module state shared across this file; track what
// earlier tests legitimately consumed so global-cap assertions stay
// exact regardless of the per-recipient caps.
let reminderGlobalConsumed = 0;
let followupGlobalConsumed = 0;
let roiGlobalConsumed = 0;

// ─── Reminder dispatch (fake repo, same shape as reminder-1b) ───────
const NOW = new Date('2026-12-27T10:30:00.000Z');
let reminderSeq = 0;
function reminderLead(email: string, metadataOver: any = {}): any {
  reminderSeq += 1;
  const id = `rlead-${reminderSeq}`;
  const bookingId = `rb-${reminderSeq}`;
  return {
    id, tenantId: 't-reminder', email, name: 'Visitor',
    metadata: {
      consent: true,
      bookingRequests: [{
        id: bookingId, kind: 'appointment', status: 'confirmed',
        name: 'Visitor', email, date: '2026-12-27', time: '11:30',
        timezone: 'UTC',
        reminders: [{
          id: `${bookingId}:reminder:60`, bookingId, offsetMinutes: 60,
          dueLocal: '2026-12-27T10:30', dueAtUtc: '2026-12-27T10:30:00.000Z',
          timezone: 'UTC', channel: 'email', recipient: email,
          status: 'queued', delivery: 'not_sent',
          createdAt: '2026-12-27T10:00:00.000Z',
        }],
      }],
      ...metadataOver,
    },
  };
}
function fakeReminderRepo(leads: any[]) {
  const store = new Map(leads.map((l) => [l.id, structuredClone(l)]));
  return {
    store,
    searchLeads: (tenantId: string) => {
      const found = [...store.values()].filter((l) => l.tenantId === tenantId);
      return { leads: structuredClone(found), total: found.length };
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}

describe('security77 reminder email flood', () => {
  it('no-consent / opt-out / email-not-configured dispatches consume nothing; a legit reminder still sends', async () => {
    const victim = 'reminder-junk-victim@synthetic.example';
    const leads: any[] = [];
    for (let i = 0; i < 30; i++) {
      leads.push(reminderLead(victim, { consent: undefined }));
      leads.push(reminderLead(victim, { optOut: true }));
    }
    const sent: any[] = [];
    const repo = fakeReminderRepo(leads);
    await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    // Email not configured: due + consented, still nothing sent/burned.
    const repo2 = fakeReminderRepo(
      Array.from({ length: 30 }, () => reminderLead(victim)));
    await runReminderDispatchForTenant({
      leadRepo: repo2 as any, emailConfigured: false, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    expect(sent).toHaveLength(0);

    const repo3 = fakeReminderRepo([reminderLead('reminder-legit@synthetic.example')]);
    const r = await runReminderDispatchForTenant({
      leadRepo: repo3 as any, emailConfigured: true, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    expect(r.sent).toBe(1);
    expect(sent.map((p) => p.to)).toEqual(['reminder-legit@synthetic.example']);
    reminderGlobalConsumed += 1;
  });

  it('victim reminder flood stops at the per-recipient cap; entries stay queued, a distinct visitor still sends', async () => {
    const victim = 'reminder-victim@synthetic.example';
    const attempts = REMINDER_PER_RECIPIENT_CAP + 10;
    const repo = fakeReminderRepo(
      Array.from({ length: attempts }, () => reminderLead(victim)));
    const sent: any[] = [];
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    expect(r.sent).toBe(REMINDER_PER_RECIPIENT_CAP);
    expect(sent).toHaveLength(REMINDER_PER_RECIPIENT_CAP);
    expect((r as any).skippedRateLimited).toBe(10);
    // Past-ceiling entries are left queued (grace window may still
    // send them once the window slides), never marked sent/failed.
    const statuses = [...repo.store.values()]
      .map((l: any) => l.metadata.bookingRequests[0].reminders[0].status);
    expect(statuses.filter((s: string) => s === 'sent')).toHaveLength(REMINDER_PER_RECIPIENT_CAP);
    expect(statuses.filter((s: string) => s === 'queued')).toHaveLength(10);
    reminderGlobalConsumed += REMINDER_PER_RECIPIENT_CAP;

    const repo2 = fakeReminderRepo([reminderLead('reminder-other@synthetic.example')]);
    const r2 = await runReminderDispatchForTenant({
      leadRepo: repo2 as any, emailConfigured: true, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    expect(r2.sent).toBe(1);
    reminderGlobalConsumed += 1;
  });
});

// ─── Copilot follow-up approve + ROI (express harness, batch5 shape) ─
const TEST_DB = join(__dirname, '__test_security77__.db');
const SECRET = 'security77-test-secret';
let db: any;
let deps: AutopilotDeps;
let server: any;
let baseUrl = '';
let ownerId = '';
let userRepo: UserRepository;
let tenantId = '';
let token = '';
const sentEmails: Array<{ to: string; subject: string }> = [];

async function post(path: string, body: any = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    // Connection: close — the ROI block runs >5s with no HTTP, so a
    // pooled socket outlives Node's default keepAliveTimeout and the
    // next approve fetch dies ECONNRESET on the stale socket.
    headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
      Connection: 'close',
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

let leadSeq = 0;
function queuedLead(email: string, metadataOver: any = {}): string {
  leadSeq += 1;
  return deps.leadRepo.create({
    tenantId, sessionId: `sec77-${leadSeq}`, email, name: 'Lead',
    qualificationStatus: 'sales_qualified', leadScore: 85,
    buyingIntent: 'high', source: 'chat',
    metadata: {
      consent: true,
      autopilot: {
        status: 'queued', channel: 'email', draft: 'Following up.',
        subject: 'Following up on your enquiry', pendingTouch: 1,
        lastQueuedAt: new Date().toISOString(),
      },
      ...metadataOver,
    },
  } as any).id;
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  deps = {
    tenantRepo,
    conversationRepo: new ConversationRepository(db),
    messageRepo: new MessageRepository(db),
    leadRepo: new LeadRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    sendEmail: async (payload: any) => { sentEmails.push(payload); return true; },
    whatsappConfiguredFor: () => false,
  };
  const owner = userRepo.create({ email: 'owner@sec77.test', password: 'password123', name: 'Owner' });
  ownerId = owner.id;
  tenantId = tenantRepo.create({ name: 'Sec77', ownerId }).id;
  token = jwt.sign(
    { sub: ownerId, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
    SECRET, { expiresIn: '1h' });
  const app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo),
    createCopilotAutopilotRoutes(deps));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (db) db.close();
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('security77 follow-up approve email flood', () => {
  it('not-queued / no-consent approves consume nothing; a legit approve still sends', async () => {
    const victim = 'followup-junk-victim@synthetic.example';
    for (let i = 0; i < 20; i++) {
      const notQueued = queuedLead(victim, {
        autopilot: { status: 'sent', channel: 'email', draft: 'x' },
      });
      expect((await post(`/api/autopilot/followups/${notQueued}/approve`)).status).toBe(409);
      const noConsent = queuedLead(victim, { consent: undefined });
      expect((await post(`/api/autopilot/followups/${noConsent}/approve`)).status).toBe(409);
    }
    expect(sentEmails).toHaveLength(0);
    const legit = queuedLead('followup-legit@synthetic.example');
    const r = await post(`/api/autopilot/followups/${legit}/approve`);
    expect(r.status).toBe(200);
    expect(sentEmails.map((e) => e.to)).toEqual(['followup-legit@synthetic.example']);
    followupGlobalConsumed += 1;
  });

  it('victim follow-up flood stops at the per-recipient cap; drafts stay queued, a distinct lead still sends', async () => {
    const victim = 'followup-victim@synthetic.example';
    const attempts = FOLLOWUP_PER_RECIPIENT_CAP + 5;
    const ids = Array.from({ length: attempts }, () => queuedLead(victim));
    const statuses: number[] = [];
    for (const id of ids) {
      statuses.push((await post(`/api/autopilot/followups/${id}/approve`)).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(FOLLOWUP_PER_RECIPIENT_CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    expect(sentEmails.filter((e) => e.to === victim)).toHaveLength(FOLLOWUP_PER_RECIPIENT_CAP);
    // Past-ceiling drafts stay queued for a later approve, not sent
    // and not silently dropped.
    const last = deps.leadRepo.findById(ids[ids.length - 1]);
    expect((last as any).metadata.autopilot.status).toBe('queued');
    followupGlobalConsumed += FOLLOWUP_PER_RECIPIENT_CAP;

    const other = queuedLead('followup-other@synthetic.example');
    expect((await post(`/api/autopilot/followups/${other}/approve`)).status).toBe(200);
    followupGlobalConsumed += 1;
  });
});

describe('security77 ROI report email flood', () => {
  // security79 capped one owner at MAX_WORKSPACES_PER_OWNER
  // workspaces after this suite was written; minting ~110 ROI
  // tenants under the harness owner now throws ResourceLimitError
  // in fixture setup (the long-standing 3-red). The ROI ceilings
  // still matter across accounts, so rotate a fresh synthetic
  // owner whenever the current one reaches the cap — exactly the
  // multi-account minting the per-recipient/global caps bound.
  let mintedOwnerId = '';
  let mintedForOwner = 0;
  let mintedOwnerSeq = 0;
  function roiTenant(recipients: string[], roiOver: any = {}): string {
    if (!mintedOwnerId || mintedForOwner >= MAX_WORKSPACES_PER_OWNER) {
      mintedOwnerSeq += 1;
      mintedOwnerId = userRepo.create({
        email: `minter-${mintedOwnerSeq}@sec77.test`,
        password: 'password123', name: 'Minter',
      }).id;
      mintedForOwner = 0;
    }
    mintedForOwner += 1;
    const id = deps.tenantRepo.create({ name: 'Minted', ownerId: mintedOwnerId }).id;
    saveAutopilotConfig(deps, id, {
      ...structuredClone(DEFAULT_AUTOPILOT_CONFIG),
      roi: {
        ...structuredClone(DEFAULT_AUTOPILOT_CONFIG.roi),
        enabled: true, recipients,
        nextRunAt: new Date(Date.now() - 60_000).toISOString(),
        ...roiOver,
      },
    } as any);
    return id;
  }

  it('disabled / no-recipient / not-due runs consume nothing; a legit scheduled report still sends', async () => {
    const victim = 'roi-junk-victim@synthetic.example';
    for (let i = 0; i < 20; i++) {
      await runDueAutopilotForTenant(deps, roiTenant([victim], { enabled: false }));
      await runDueAutopilotForTenant(deps, roiTenant([]));
      await runDueAutopilotForTenant(deps, roiTenant([victim], {
        nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
      }));
    }
    expect(sentEmails.filter((e) => e.to === victim)).toHaveLength(0);
    const r = await runDueAutopilotForTenant(
      deps, roiTenant(['roi-legit@synthetic.example']));
    expect(r.roiSent).toBe(true);
    roiGlobalConsumed += 1;
  });

  it('minted-tenant ROI flood to one victim stops at the per-recipient cap; a distinct recipient still sends', async () => {
    const victim = 'roi-victim@synthetic.example';
    const attempts = ROI_PER_RECIPIENT_CAP + 5;
    let sentCount = 0;
    for (let i = 0; i < attempts; i++) {
      const r = await runDueAutopilotForTenant(deps, roiTenant([victim]));
      if (r.roiSent) sentCount += 1;
      else expect(r.roiSkipped).toBe('send_failed');
    }
    expect(sentCount).toBe(ROI_PER_RECIPIENT_CAP);
    expect(sentEmails.filter((e) => e.to === victim)).toHaveLength(ROI_PER_RECIPIENT_CAP);
    roiGlobalConsumed += ROI_PER_RECIPIENT_CAP;

    const r = await runDueAutopilotForTenant(
      deps, roiTenant(['roi-other@synthetic.example']));
    expect(r.roiSent).toBe(true);
    roiGlobalConsumed += 1;
  });

  it('ROI global ceiling is exact and all-or-nothing per recipient list; a single legit recipient still fits the remainder', async () => {
    const remaining = ROI_GLOBAL_CAP - roiGlobalConsumed;
    const listSize = 10;
    const fullLists = Math.floor(remaining / listSize);
    let listSeq = 0;
    const before = sentEmails.length;
    for (let i = 0; i < fullLists + 2; i++) {
      const recipients = Array.from({ length: listSize },
        () => `roi-global-${++listSeq}@synthetic.example`);
      await runDueAutopilotForTenant(deps, roiTenant(recipients));
    }
    // Whole lists only: no arbitrary subset of a report mailed.
    expect(sentEmails.length - before).toBe(fullLists * listSize);
    const remainder = remaining - fullLists * listSize;
    if (remainder > 0) {
      const r = await runDueAutopilotForTenant(
        deps, roiTenant(['roi-remainder@synthetic.example']));
      expect(r.roiSent).toBe(true);
    }
  });
});

describe('security77 global ceilings (reminder + follow-up)', () => {
  it('reminder global ceiling is exact across distinct recipients', async () => {
    const remaining = REMINDER_GLOBAL_CAP - reminderGlobalConsumed;
    const repo = fakeReminderRepo(Array.from(
      { length: remaining + 10 },
      (_, i) => reminderLead(`reminder-global-${i}@synthetic.example`)));
    const sent: any[] = [];
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async (p: any) => { sent.push(p); return true; },
    }, 't-reminder');
    expect(r.sent).toBe(remaining);
    expect(sent).toHaveLength(remaining);
    expect((r as any).skippedRateLimited).toBe(10);
  });

  it('follow-up global ceiling is exact across distinct recipients', async () => {
    const remaining = FOLLOWUP_GLOBAL_CAP - followupGlobalConsumed;
    const ids = Array.from({ length: remaining + 5 },
      (_, i) => queuedLead(`followup-global-${i}@synthetic.example`));
    let ok = 0;
    let limited = 0;
    for (const id of ids) {
      const s = (await post(`/api/autopilot/followups/${id}/approve`)).status;
      if (s === 200) ok += 1;
      else if (s === 429) limited += 1;
    }
    expect(ok).toBe(remaining);
    expect(limited).toBe(5);
  });
});
