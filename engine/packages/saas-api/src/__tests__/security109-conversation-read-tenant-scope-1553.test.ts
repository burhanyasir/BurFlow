/**
 * Security109 (hunt-1553): conversation id-keyed read tenant scope.
 * ConversationRepository.findById/findByIdAsync and the batch
 * findByIds/findByIdsAsync were id-only reads (security100 scoped
 * the writes, security108 the lead reads; the conversation read
 * was the remaining sibling). Every tenant-known prod caller
 * compared conversation.tenantId AFTER loading the foreign row —
 * sessionId, userId, tags and staff notes of another tenant's
 * conversation entered the request before the 404 — and the admin
 * lead-enrichment batch loaded up to 500 foreign conversations to
 * filter them out in JS. Defense-in-depth, same as security108:
 * the repository must refuse a cross-tenant id in SQL when the
 * caller knows the tenant, instead of relying on every present/
 * future caller remembering the post-load check.
 *
 * Fix: optional tenantId on all four reads scopes the SQL
 * (WHERE id = ? AND tenant_id = ? / id IN (...) AND tenant_id = ?);
 * every tenant-known prod caller passes it (index handoff/resolve,
 * admin sessions/requireSession + lead enrichment batch,
 * admin-activation unanswered capture, agent-chat takeover +
 * session routes, conversations findConversation, copilot draft,
 * leads webhook conversation guard). The platform-owner support
 * routes (ownerOnly, cross-tenant by design) and unscoped legacy
 * internal/test calls keep exact behaviour. Tenant B rows
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
} from '@conversation-engine/saas-core';

let db: any;
let convRepo: ConversationRepository;
let tenantAId = '';
let tenantBId = '';
let convAId = '';
let convBId = '';

const convRow = (id: string) => db.prepare(
  'SELECT * FROM conversations WHERE id = ?',
).get(id);

const asyncDb = () => ({
  get: async (sql: string, params: any[]) => db.prepare(sql).get(...params),
  query: async (sql: string, params: any[]) => db.prepare(sql).all(...params),
  run: async (sql: string, params: any[]) => db.prepare(sql).run(...params),
});

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  convRepo = new ConversationRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security109.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec109 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  convAId = convRepo.create(tenantAId, 'sess-a-private').id;
  convBId = convRepo.create(tenantBId, 'sess-b-private').id;
  // Staff notes/tags are the sensitive payload a foreign load exposes.
  db.prepare('UPDATE conversations SET notes = ?, tags = ? WHERE id = ?')
    .run(JSON.stringify(['b-staff-note']), JSON.stringify(['b-tag']), convBId);
});

describe('security109 conversation read tenant scope', () => {
  it('scoped findById refuses another tenant conversation, own + unscoped unchanged', () => {
    expect((convRepo as any).findById(convBId, tenantAId)).toBeNull();
    expect((convRepo as any).findById(convAId, tenantAId)?.sessionId)
      .toBe('sess-a-private');
    // Legacy unscoped internal/owner read unchanged.
    expect(convRepo.findById(convBId)?.tenantId).toBe(tenantBId);
    expect(convRepo.findById(convBId)?.notes).toEqual(['b-staff-note']);
  });

  it('scoped findByIdAsync refuses another tenant conversation', async () => {
    expect(await (convRepo as any).findByIdAsync(asyncDb(), convBId, tenantAId))
      .toBeNull();
    expect((await (convRepo as any).findByIdAsync(asyncDb(), convAId, tenantAId))?.id)
      .toBe(convAId);
    expect((await convRepo.findByIdAsync(asyncDb() as any, convBId))?.tenantId)
      .toBe(tenantBId);
  });

  it('scoped findByIds batch never returns another tenant conversation', () => {
    const scoped = (convRepo as any).findByIds([convAId, convBId], tenantAId);
    expect([...scoped.keys()]).toEqual([convAId]);
    // Legacy unscoped batch unchanged.
    expect(convRepo.findByIds([convAId, convBId]).size).toBe(2);
  });

  it('scoped findByIdsAsync batch never returns another tenant conversation', async () => {
    const scoped = await (convRepo as any)
      .findByIdsAsync(asyncDb(), [convAId, convBId], tenantAId);
    expect([...scoped.keys()]).toEqual([convAId]);
    const legacy = await convRepo.findByIdsAsync(asyncDb() as any, [convAId, convBId]);
    expect(legacy.size).toBe(2);
  });

  it('missing id scoped reads are null/empty and tenant B row exact-untouched', () => {
    const beforeB = convRow(convBId);
    expect((convRepo as any).findById('no-such-id', tenantAId)).toBeNull();
    expect((convRepo as any).findByIds(['no-such-id'], tenantAId).size).toBe(0);
    expect(convRow(convBId)).toEqual(beforeB);
  });
});
