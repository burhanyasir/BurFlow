/**
 * Security115 (hunt-2053): residual from ops1953 + security114 pattern.
 *
 * 1. Quota-guard 429 plan leak: the guard mounts on the public widget
 *    chat path (publicChatAuth, no owner session), yet its 429 body
 *    carried the tenant's plan name, exact conversation limit, exact
 *    used count (business activity volume) and upgradeUrl to any
 *    unauthenticated visitor holding the public widget token. The
 *    spend-cap 429 (ops1953) already sends visitor copy only; the
 *    conversation-quota 429 must match. Owner surfaces
 *    (plan-enforcement 402, billing) keep plan detail — they are
 *    authenticated. Fail-closed 503 copy also said "your plan limits"
 *    to a visitor who has no plan.
 *
 * 2. Tenant-scope continuation (security114 pattern): Invitation
 *    (invitee email + token hash), Activity, AuditLog (details/IP),
 *    UnansweredQuestionCluster (question pattern) and HandoffRequest
 *    (visitor email + summary) findById were still id-only. No route
 *    reads them by id today (only internal create/record requeries),
 *    but the class fix is the same: optional tenantId scopes SQL,
 *    internal requeries pass it, unscoped legacy unchanged.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  InvitationRepository, ActivityRepository, AuditLogRepository,
  UnansweredQuestionClusterRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { createQuotaGuard } from '../middleware/quota-guard';

function runGuard(opts: Parameters<typeof createQuotaGuard>[0], req: any) {
  const guard = createQuotaGuard({ countCacheTtlMs: 0, ...opts });
  const res: any = {
    statusCode: 0,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  const next = vi.fn();
  const out = (guard as any)(req, res, next);
  return { res, next, out };
}
const visitorReq = { method: 'POST', tenantId: 'tenant-victim', body: {}, query: {}, headers: {} };

describe('security115 quota-guard visitor plan leak', () => {
  it('429 carries no plan/limit/used/upgradeUrl to the visitor', () => {
    const { res, next } = runGuard({
      getCurrentMonthConversations: () => 4321,
      getPlan: () => 'pro',
      getConversationLimit: () => 4000,
    }, visitorReq);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('CONVERSATION_QUOTA_EXCEEDED');
    expect(res.body.plan).toBeUndefined();
    expect(res.body.limit).toBeUndefined();
    expect(res.body.used).toBeUndefined();
    expect(res.body.upgradeUrl).toBeUndefined();
    const wire = JSON.stringify(res.body);
    expect(wire).not.toContain('4321');
    expect(wire).not.toContain('4000');
    expect(wire).not.toMatch(/pro|upgrade|billing/i);
    // Honest visitor copy preserved, terminal code preserved.
    expect(res.body.message).toMatch(/monthly conversation limit/i);
    expect(res.body.response).toBe(res.body.message);
  });

  it('fail-closed 503 copy does not address the visitor as plan owner', async () => {
    const { res, out } = runGuard({
      getCurrentMonthConversations: () => Promise.reject(new Error('db down')),
      getPlan: () => 'pro',
      getConversationLimit: () => 4000,
    }, visitorReq);
    await out;
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('QUOTA_CHECK_FAILED');
    expect(JSON.stringify(res.body)).not.toMatch(/your plan|pro|4000/i);
  });

  it('under-limit and unlimited still pass through', () => {
    const under = runGuard({
      getCurrentMonthConversations: () => 10,
      getPlan: () => 'free',
      getConversationLimit: () => 100,
    }, visitorReq);
    expect(under.next).toHaveBeenCalledOnce();
    const unlimited = runGuard({
      getCurrentMonthConversations: () => 999999,
      getPlan: () => 'advanced',
      getConversationLimit: () => 999999,
    }, visitorReq);
    expect(unlimited.next).toHaveBeenCalledOnce();
  });
});

let db: any;
let tenantAId = '';
let tenantBId = '';
const repos: Record<string, any> = {};
const ids: Record<string, { a: string; b: string }> = {};

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  repos.invitation = new InvitationRepository(db);
  repos.activity = new ActivityRepository(db);
  repos.audit = new AuditLogRepository(db);
  repos.cluster = new UnansweredQuestionClusterRepository(db);
  repos.handoff = new HandoffRequestRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security115.test`, password: 'password123', name: label,
    });
    return { tenantId: tenantRepo.create({ name: `Sec115 ${label}`, ownerId: owner.id }).id, ownerId: owner.id };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;

  const mk = (t: { tenantId: string; ownerId: string }, label: string) => ({
    invitation: repos.invitation.create(
      t.tenantId, `${label}-invitee@security115.test`, 'admin', t.ownerId, label,
      `${label}-invite-token`, new Date(Date.now() + 86400000).toISOString(),
    ).id,
    activity: repos.activity.record(t.tenantId, t.ownerId, label, 'member.invited', 'invitation', undefined, { note: `${label}-private` }).id,
    audit: repos.audit.record(t.tenantId, {
      userId: t.ownerId, userName: label, eventType: 'webhook.created',
      resourceType: 'webhook', details: `${label} private details`, ipAddress: '203.0.113.7',
    }).id,
    cluster: repos.cluster.findOrCreate(t.tenantId, `${label}-topic`, `${label} private pattern?`, 0.2).id,
    handoff: repos.handoff.create({
      tenantId: t.tenantId, sessionId: `sess-${label}`,
      visitorEmail: `${label}-visitor@security115.test`, conversationSummary: `${label} private summary`,
    }).id,
  });
  const aIds = mk(a, 'a');
  const bIds = mk(b, 'b');
  for (const k of Object.keys(aIds) as (keyof typeof aIds)[]) ids[k] = { a: aIds[k], b: bIds[k] };
});

describe('security115 tenant-owned read tenant scope (continuation)', () => {
  it('scoped findById refuses another tenant row for all five repos', () => {
    for (const name of Object.keys(repos)) {
      expect(repos[name].findById(ids[name].b, tenantAId), name).toBeNull();
    }
  });

  it('scoped findById returns own rows exact', () => {
    expect(repos.invitation.findById(ids.invitation.a, tenantAId)?.email).toBe('a-invitee@security115.test');
    expect(repos.activity.findById(ids.activity.a, tenantAId)?.metadata?.note).toBe('a-private');
    expect(repos.audit.findById(ids.audit.a, tenantAId)?.details).toBe('a private details');
    expect(repos.cluster.findById(ids.cluster.a, tenantAId)?.questionPattern).toBe('a private pattern?');
    expect(repos.handoff.findById(ids.handoff.a, tenantAId)?.visitorEmail).toBe('a-visitor@security115.test');
    for (const name of Object.keys(repos)) {
      expect(repos[name].findById(ids[name].a, tenantAId)?.tenantId, name).toBe(tenantAId);
    }
  });

  it('unscoped legacy findById unchanged; missing null; B rows untouched', () => {
    for (const name of Object.keys(repos)) {
      expect(repos[name].findById(ids[name].b)?.tenantId, name).toBe(tenantBId);
      expect(repos[name].findById('00000000-0000-4000-8000-000000000000', tenantAId), name).toBeNull();
    }
    expect(repos.handoff.findById(ids.handoff.b)?.visitorEmail).toBe('b-visitor@security115.test');
    expect(repos.invitation.findById(ids.invitation.b)?.email).toBe('b-invitee@security115.test');
  });
});
