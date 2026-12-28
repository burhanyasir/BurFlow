/**
 * Security102 (sup-0632): webhooks / webhook_deliveries id-keyed writes
 * tenant-scoped — next id-keyed repo-write class after security101
 * (same optional-tenantId pattern as security92/95/98/99/100/101).
 *
 * WebhookRepository.update/delete and delivery listByWebhook were
 * already tenant-scoped, but every other id-keyed write was id-only:
 * recordSuccess/recordFailure, claimDelivery, deferDelivery,
 * markTerminalFailed, markDelivering, markDelivered, markFailed
 * (attempt read + status write) and replay (read + copy insert).
 * WebhookRepository.update also handed back findById(id), so a
 * wrong-tenant update returned tenant B's webhook row incl. its
 * signing secret even though the UPDATE itself was scoped.
 * Prod callers resolved the row first (replay route tenant check,
 * delivery worker delivery.tenantId + webhook tenant match), but the
 * repository queries did not scope the row's own tenant_id — so a
 * caller holding tenant A's context could claim/defer/deliver/fail/
 * terminal-fail/replay tenant B's delivery by id (replay re-sends B's
 * PII payload), flip B's webhook success/failure bookkeeping, and
 * read B's signing secret back from update.
 *
 * Fix pattern: optional tenantId on each repo method (unscoped legacy
 * callers exact-unchanged), every prod caller passes its tenant.
 * Tenant B rows must stay exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';

let db: any;
let webhookRepo: WebhookRepository;
let deliveryRepo: WebhookDeliveryRepository;
let tenantAId = '';
let tenantBId = '';
let webhookAId = '';
let webhookBId = '';
let deliveryBId = '';
let deliveryB2Id = '';
let deliveryAId = '';
let deliveryA2Id = '';
let deliveryA3Id = '';
let deliveryLegacyId = '';
let deliveryLegacy2Id = '';

const webhookRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, url, events, signing_secret, is_active,
          last_success_at, last_failure_at, consecutive_failures,
          created_at, updated_at
   FROM webhooks WHERE id = ?`,
).get(id);

const deliveryRow = (id: string) => db.prepare(
  `SELECT id, webhook_id, tenant_id, event_type, payload, status,
          response_code, response_body, attempt, max_attempts,
          next_retry_at, created_at, completed_at
   FROM webhook_deliveries WHERE id = ?`,
).get(id);

const deliveryCount = () => db.prepare(
  'SELECT COUNT(*) AS c FROM webhook_deliveries',
).get().c;

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security102.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec102 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  webhookAId = webhookRepo.create(
    tenantAId, 'https://a.example.com/hook', ['lead.captured' as any], 'secret-a',
  ).id;
  webhookBId = webhookRepo.create(
    tenantBId, 'https://b.example.com/hook', ['lead.captured' as any], 'secret-b',
  ).id;

  const mkDelivery = (webhookId: string, tenantId: string, tag: string) =>
    deliveryRepo.create(webhookId, tenantId, 'lead.captured' as any, `{"tag":"${tag}"}`).id;
  deliveryBId = mkDelivery(webhookBId, tenantBId, 'b');
  deliveryB2Id = mkDelivery(webhookBId, tenantBId, 'b2');
  deliveryAId = mkDelivery(webhookAId, tenantAId, 'a');
  deliveryA2Id = mkDelivery(webhookAId, tenantAId, 'a2');
  deliveryA3Id = mkDelivery(webhookAId, tenantAId, 'a3');
  deliveryLegacyId = mkDelivery(webhookAId, tenantAId, 'legacy');
  deliveryLegacy2Id = mkDelivery(webhookAId, tenantAId, 'legacy2');
});

describe('security102 webhook/delivery write tenant scope', () => {
  it('wrong-tenant claim/defer/markDelivering do not touch tenant B delivery', () => {
    const before = deliveryRow(deliveryBId);
    expect((deliveryRepo as any).claimDelivery(deliveryBId, 300000, tenantAId)).toBe(false);
    expect(deliveryRow(deliveryBId)).toEqual(before);
    expect((deliveryRepo as any).deferDelivery(deliveryBId, 60000, tenantAId)).toBe(false);
    expect(deliveryRow(deliveryBId)).toEqual(before);
    (deliveryRepo as any).markDelivering(deliveryBId, tenantAId);
    expect(deliveryRow(deliveryBId)).toEqual(before);
  });

  it('wrong-tenant markDelivered/markFailed/markTerminalFailed do not touch tenant B delivery', () => {
    const before = deliveryRow(deliveryB2Id);
    (deliveryRepo as any).markDelivered(deliveryB2Id, 200, 'planted ok', tenantAId);
    expect(deliveryRow(deliveryB2Id)).toEqual(before);
    (deliveryRepo as any).markFailed(deliveryB2Id, 500, 'planted fail', tenantAId);
    expect(deliveryRow(deliveryB2Id)).toEqual(before);
    (deliveryRepo as any).markTerminalFailed(deliveryB2Id, 410, 'planted terminal', tenantAId);
    expect(deliveryRow(deliveryB2Id)).toEqual(before);
  });

  it('wrong-tenant replay/record/update do not copy or flip tenant B rows or leak its secret', () => {
    const beforeWebhook = webhookRow(webhookBId);
    const beforeCount = deliveryCount();
    expect(() => (deliveryRepo as any).replay(deliveryBId, tenantAId)).toThrow('Delivery not found');
    expect(deliveryCount()).toBe(beforeCount);
    (webhookRepo as any).recordSuccess(webhookBId, tenantAId);
    expect(webhookRow(webhookBId)).toEqual(beforeWebhook);
    (webhookRepo as any).recordFailure(webhookBId, tenantAId);
    expect(webhookRow(webhookBId)).toEqual(beforeWebhook);
    expect(webhookRepo.update(webhookBId, tenantAId, { url: 'https://evil.example.com/' })).toBeNull();
    expect(webhookRow(webhookBId)).toEqual(beforeWebhook);
  });

  it('legit tenant A writes still work exact', () => {
    expect((deliveryRepo as any).claimDelivery(deliveryAId, 300000, tenantAId)).toBe(true);
    expect(deliveryRow(deliveryAId).status).toBe('delivering');
    expect((deliveryRepo as any).deferDelivery(deliveryAId, 60000, tenantAId)).toBe(true);
    expect(deliveryRow(deliveryAId).status).toBe('pending');
    // Deferral pushed next_retry_at out, so re-claim is not due yet;
    // markDelivering (scoped) still flips it for the send.
    (deliveryRepo as any).markDelivering(deliveryAId, tenantAId);
    expect(deliveryRow(deliveryAId).status).toBe('delivering');
    (deliveryRepo as any).markDelivered(deliveryAId, 200, 'ok', tenantAId);
    expect(deliveryRow(deliveryAId).status).toBe('delivered');
    expect(deliveryRow(deliveryAId).response_code).toBe(200);
    expect(deliveryRow(deliveryAId).completed_at).toBeTruthy();

    (deliveryRepo as any).markFailed(deliveryA2Id, 500, 'boom', tenantAId);
    expect(deliveryRow(deliveryA2Id).status).toBe('failed');
    expect(deliveryRow(deliveryA2Id).attempt).toBe(2);
    expect(deliveryRow(deliveryA2Id).next_retry_at).toBeTruthy();

    (deliveryRepo as any).markTerminalFailed(deliveryA3Id, 410, 'gone', tenantAId);
    expect(deliveryRow(deliveryA3Id).status).toBe('failed');
    expect(deliveryRow(deliveryA3Id).attempt).toBe(4);
    expect(deliveryRow(deliveryA3Id).next_retry_at).toBeNull();

    (webhookRepo as any).recordFailure(webhookAId, tenantAId);
    expect(webhookRow(webhookAId).consecutive_failures).toBe(1);
    expect(webhookRow(webhookAId).last_failure_at).toBeTruthy();
    (webhookRepo as any).recordSuccess(webhookAId, tenantAId);
    expect(webhookRow(webhookAId).consecutive_failures).toBe(0);
    expect(webhookRow(webhookAId).last_success_at).toBeTruthy();

    const replayed = (deliveryRepo as any).replay(deliveryAId, tenantAId);
    expect(replayed.tenantId).toBe(tenantAId);
    expect(replayed.webhookId).toBe(webhookAId);
    expect(replayed.payload).toBe('{"tag":"a"}');
    expect(replayed.status).toBe('pending');

    const updated = webhookRepo.update(webhookAId, tenantAId, { url: 'https://a2.example.com/hook' });
    expect(updated?.url).toBe('https://a2.example.com/hook');
    expect(updated?.tenantId).toBe(tenantAId);

    // Tenant B still untouched by all of the above.
    expect(deliveryRow(deliveryBId).status).toBe('pending');
    expect(deliveryRow(deliveryB2Id).status).toBe('pending');
    expect(webhookRow(webhookBId).consecutive_failures).toBe(0);
    expect(webhookRow(webhookBId).url).toBe('https://b.example.com/hook');
  });

  it('legacy unscoped callers unchanged', () => {
    expect(deliveryRepo.claimDelivery(deliveryLegacyId)).toBe(true);
    expect(deliveryRow(deliveryLegacyId).status).toBe('delivering');
    expect(deliveryRepo.deferDelivery(deliveryLegacyId, 60000)).toBe(true);
    expect(deliveryRow(deliveryLegacyId).status).toBe('pending');
    deliveryRepo.markDelivering(deliveryLegacyId);
    expect(deliveryRow(deliveryLegacyId).status).toBe('delivering');
    deliveryRepo.markDelivered(deliveryLegacyId, 200, 'legacy ok');
    expect(deliveryRow(deliveryLegacyId).status).toBe('delivered');

    deliveryRepo.markFailed(deliveryLegacy2Id, 500, 'legacy fail');
    expect(deliveryRow(deliveryLegacy2Id).status).toBe('failed');
    expect(deliveryRow(deliveryLegacy2Id).attempt).toBe(2);
    deliveryRepo.markTerminalFailed(deliveryLegacy2Id, 410, 'legacy gone');
    expect(deliveryRow(deliveryLegacy2Id).attempt).toBe(4);

    webhookRepo.recordFailure(webhookAId);
    expect(webhookRow(webhookAId).consecutive_failures).toBe(1);
    webhookRepo.recordSuccess(webhookAId);
    expect(webhookRow(webhookAId).consecutive_failures).toBe(0);

    const replayed = deliveryRepo.replay(deliveryLegacyId);
    expect(replayed.tenantId).toBe(tenantAId);
    expect(replayed.payload).toBe('{"tag":"legacy"}');
  });
});
