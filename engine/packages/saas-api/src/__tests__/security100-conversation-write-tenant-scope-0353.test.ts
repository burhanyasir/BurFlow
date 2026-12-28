/**
 * Security100 (hunt-0353): conversations id-keyed status/state/meta/count
 * writes tenant-scoped — the next candidate security99 named (other
 * id-keyed repository writes outside KB, same optional-tenantId pattern).
 *
 * ConversationRepository.delete was already tenant-scoped, but every
 * other write was id-only: endConversation, incrementMessageCount(+Async),
 * updateStatus, setSessionState, updateSessionMeta. Prod callers checked
 * the parent row's tenant (admin requireSession, chat/whatsapp session
 * lookup, handoff tenant+session), but the repository query itself did
 * not scope the row's own tenant_id, and the returning methods handed
 * back findById(id) — so a caller holding tenant A's context could end /
 * escalate / takeover / flag / note / inflate tenant B's conversation by
 * id and read the mutated row back. Direct SQL twin in support.ts
 * request-human incremented message_count id-only.
 *
 * Fix pattern (security92/95/98/99): optional tenantId on each repo
 * method (unscoped legacy callers exact-unchanged), every prod caller
 * passes its tenant; scoped calls return null instead of another
 * tenant's row. Tenant B row must stay exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
} from '@conversation-engine/saas-core';

let db: any;
let repo: ConversationRepository;
let tenantAId = '';
let tenantBId = '';
let convAId = '';
let convBId = '';
let convLegacyId = '';

const row = (id: string) => db.prepare(
  `SELECT id, tenant_id, status, ended_at, message_count, session_state,
          assigned_agent_id, takeover_at, flagged, archived, tags, notes
   FROM conversations WHERE id = ?`,
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  repo = new ConversationRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security100.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec100 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  convAId = repo.create(tenantAId, 'sess-a').id;
  convBId = repo.create(tenantBId, 'sess-b').id;
  convLegacyId = repo.create(tenantAId, 'sess-legacy').id;
  repo.incrementMessageCount(convBId, 5);
});

describe('security100 conversation write tenant scope', () => {
  it('wrong-tenant updateStatus/endConversation do not mutate or return tenant B row', () => {
    const before = row(convBId);
    expect((repo as any).updateStatus(convBId, 'escalated', tenantAId)).toBeNull();
    expect((repo as any).endConversation(convBId, tenantAId)).toBeNull();
    expect(row(convBId)).toEqual(before);
  });

  it('wrong-tenant setSessionState does not takeover tenant B row', () => {
    const before = row(convBId);
    expect((repo as any).setSessionState(convBId, 'human_takeover', 'agent-a', tenantAId)).toBeNull();
    expect(row(convBId)).toEqual(before);
  });

  it('wrong-tenant updateSessionMeta does not flag/note/assign tenant B row', () => {
    const before = row(convBId);
    const out = (repo as any).updateSessionMeta(convBId, {
      flagged: true, archived: true, assignedAgentId: 'agent-a',
      tags: ['planted'], notes: [{ id: 'n1', authorId: 'a', authorName: 'a', content: 'planted', createdAt: new Date().toISOString() }],
    }, tenantAId);
    expect(out).toBeNull();
    expect(row(convBId)).toEqual(before);
  });

  it('wrong-tenant incrementMessageCount does not inflate tenant B count', () => {
    const before = row(convBId);
    (repo as any).incrementMessageCount(convBId, 10, tenantAId);
    expect(row(convBId)).toEqual(before);
  });

  it('legit tenant A writes still work exact (status/state/meta/count/end)', () => {
    (repo as any).incrementMessageCount(convAId, 2, tenantAId);
    expect(row(convAId).message_count).toBe(2);

    const takeover = (repo as any).setSessionState(convAId, 'human_takeover', 'agent-1', tenantAId);
    expect(takeover?.sessionState).toBe('human_takeover');
    expect(takeover?.assignedAgentId).toBe('agent-1');

    const meta = (repo as any).updateSessionMeta(convAId, { flagged: true, tags: ['vip'] }, tenantAId);
    expect(meta?.flagged).toBe(true);
    expect(meta?.tags).toEqual(['vip']);

    const ended = (repo as any).updateStatus(convAId, 'ended', tenantAId);
    expect(ended?.status).toBe('ended');
    expect(ended?.endedAt).toBeTruthy();

    // Tenant B still untouched by all of the above.
    expect(row(convBId).status).toBe('active');
    expect(row(convBId).message_count).toBe(5);
  });

  it('legacy unscoped callers unchanged', () => {
    repo.incrementMessageCount(convLegacyId, 3);
    expect(row(convLegacyId).message_count).toBe(3);
    const ended = repo.endConversation(convLegacyId);
    expect(ended?.status).toBe('ended');
  });
});
