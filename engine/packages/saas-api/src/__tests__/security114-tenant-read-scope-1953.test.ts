/**
 * Security114 (hunt-1953): remaining tenant-owned id-keyed read
 * tenant scope. WebhookRepository, WebhookDeliveryRepository,
 * TeamMemberRepository, UnansweredQuestionRepository and
 * WebsiteScanRepository findById were id-only (security113 scoped
 * kb/document; these were the next residual). Tenant-known prod
 * callers — webhooks GET/PUT/regenerate-secret/deliveries + replay,
 * team DELETE member + PUT role, admin-activation unanswered
 * resolve, knowledge unanswered convert, website-scanner scan
 * status — compared tenantId AFTER loading the foreign row
 * (webhook signingSecret, delivery payload, member email,
 * unanswered question text, scan rootUrl), so another tenant's
 * row entered the request before the 404. Defense-in-depth, same
 * as 108-113: refuse a cross-tenant id in SQL when the caller
 * knows the tenant.
 *
 * Fix: optional tenantId on all five findById scopes SQL
 * (WHERE id = ? AND tenant_id = ?); route reads + create requeries
 * pass it. Unscoped legacy (webhook worker, scanner service)
 * unchanged. Tenant B rows untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, TeamMemberRepository,
  UnansweredQuestionRepository, WebsiteScanRepository,
} from '@conversation-engine/saas-core';

let db: any;
let webhookRepo: WebhookRepository;
let deliveryRepo: WebhookDeliveryRepository;
let teamRepo: TeamMemberRepository;
let unansweredRepo: UnansweredQuestionRepository;
let scanRepo: WebsiteScanRepository;
let tenantAId = '';
let tenantBId = '';
const ids: Record<string, { a: string; b: string }> = {};

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);
  teamRepo = new TeamMemberRepository(db);
  unansweredRepo = new UnansweredQuestionRepository(db);
  scanRepo = new WebsiteScanRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security114.test`, password: 'password123', name: label,
    });
    return { tenantId: tenantRepo.create({ name: `Sec114 ${label}`, ownerId: owner.id }).id, ownerId: owner.id };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;

  const mk = (t: { tenantId: string; ownerId: string }, label: string) => {
    const webhook = webhookRepo.create(t.tenantId, `https://${label}.example/hook`, ['lead.created'] as any, `${label}-signing-secret`);
    const delivery = deliveryRepo.create(webhook.id, t.tenantId, 'lead.created' as any, `{"pii":"${label}-private"}`);
    const member = teamRepo.add(t.tenantId, t.ownerId, `${label}-member@security114.test`, label, 'admin' as any, t.ownerId);
    const gap = unansweredRepo.capture({
      tenantId: t.tenantId, conversationId: `conv-${label}`,
      question: `${label} private question?`, confidence: 0.1,
    });
    const scan = scanRepo.create({
      tenantId: t.tenantId, rootUrl: `https://${label}.example/`,
      crawlMode: 'discover' as any, schedule: 'manual' as any,
    });
    return { webhook: webhook.id, delivery: delivery.id, member: member.id, gap: gap.id, scan: scan.id };
  };
  const aIds = mk(a, 'a');
  const bIds = mk(b, 'b');
  for (const k of Object.keys(aIds) as (keyof typeof aIds)[]) ids[k] = { a: aIds[k], b: bIds[k] };
});

const repos = () => ([
  ['webhook', webhookRepo, ids.webhook],
  ['delivery', deliveryRepo, ids.delivery],
  ['member', teamRepo, ids.member],
  ['gap', unansweredRepo, ids.gap],
  ['scan', scanRepo, ids.scan],
] as const);

describe('security114 tenant-owned read tenant scope', () => {
  it('scoped findById refuses another tenant row for all five repos', () => {
    for (const [name, repo, pair] of repos()) {
      expect((repo as any).findById(pair.b, tenantAId), name).toBeNull();
    }
  });

  it('scoped findById returns own rows exact', () => {
    expect((webhookRepo as any).findById(ids.webhook.a, tenantAId)?.signingSecret).toBe('a-signing-secret');
    expect((deliveryRepo as any).findById(ids.delivery.a, tenantAId)?.payload).toContain('a-private');
    expect((teamRepo as any).findById(ids.member.a, tenantAId)?.email).toBe('a-member@security114.test');
    expect((unansweredRepo as any).findById(ids.gap.a, tenantAId)?.question).toBe('a private question?');
    expect((scanRepo as any).findById(ids.scan.a, tenantAId)?.rootUrl).toBe('https://a.example/');
    for (const [, repo, pair] of repos()) {
      expect((repo as any).findById(pair.a, tenantAId)?.tenantId).toBe(tenantAId);
    }
  });

  it('unscoped legacy findById unchanged', () => {
    for (const [, repo, pair] of repos()) {
      expect(repo.findById(pair.b)?.tenantId).toBe(tenantBId);
    }
    expect(webhookRepo.findById(ids.webhook.b)?.signingSecret).toBe('b-signing-secret');
  });

  it('missing id scoped+unscoped null and B rows untouched', () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    const tables: Record<string, string> = {
      webhook: 'webhooks', delivery: 'webhook_deliveries', member: 'team_members',
      gap: 'unanswered_questions', scan: 'website_scans',
    };
    for (const [name, repo, pair] of repos()) {
      const before = db.prepare(`SELECT * FROM ${tables[name]} WHERE id = ?`).get(pair.b);
      expect((repo as any).findById(missing, tenantAId), name).toBeNull();
      expect(repo.findById(missing), name).toBeNull();
      expect((repo as any).findById(pair.b, tenantAId), name).toBeNull();
      expect(db.prepare(`SELECT * FROM ${tables[name]} WHERE id = ?`).get(pair.b)).toEqual(before);
    }
  });
});
