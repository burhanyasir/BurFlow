/**
 * Security110 (sup-1632): knowledge-suggestion id-keyed read tenant
 * scope. KnowledgeSuggestionRepository.findById was id-only
 * (security108 scoped lead reads, security109 conversation reads;
 * the suggestion read was the sup-1432 residual). The only
 * tenant-known prod callers — admin-activation dismiss/apply —
 * compared target.tenantId AFTER loading the foreign row, so
 * another tenant's suggestion title/description (derived from
 * that tenant's unanswered customer questions) entered the
 * request before the 404. dismiss/apply writes were already
 * tenant-scoped in SQL. Defense-in-depth, same as 108/109: the
 * repository must refuse a cross-tenant id in SQL when the
 * caller knows the tenant.
 *
 * Fix: optional tenantId on findById scopes the SQL
 * (WHERE id = ? AND tenant_id = ?); dismiss/apply routes and
 * the insertSuggestion requery pass it. Unscoped legacy
 * internal/test calls keep exact behaviour. Tenant B row
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeSuggestionRepository,
} from '@conversation-engine/saas-core';

let db: any;
let repo: KnowledgeSuggestionRepository;
let tenantAId = '';
let tenantBId = '';
let suggAId = '';
let suggBId = '';

const suggRow = (id: string) => db.prepare(
  'SELECT * FROM knowledge_suggestions WHERE id = ?',
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  repo = new KnowledgeSuggestionRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security110.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec110 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  suggAId = repo.create({
    tenantId: tenantAId, suggestionType: 'add_document',
    title: 'A private gap', description: 'a-secret-desc', impactScore: 3,
  }).id;
  suggBId = repo.create({
    tenantId: tenantBId, suggestionType: 'update_faq',
    title: 'B private gap', description: 'b-secret-desc', impactScore: 7,
  }).id;
});

describe('security110 knowledge-suggestion read tenant scope', () => {
  it('scoped findById refuses another tenant suggestion (cross-tenant leak proof)', () => {
    expect((repo as any).findById(suggBId, tenantAId)).toBeNull();
  });

  it('scoped findById returns own suggestion exact', () => {
    const own = (repo as any).findById(suggAId, tenantAId);
    expect(own?.tenantId).toBe(tenantAId);
    expect(own?.title).toBe('A private gap');
    expect(own?.description).toBe('a-secret-desc');
    expect(own?.impactScore).toBe(3);
  });

  it('unscoped legacy findById unchanged', () => {
    expect(repo.findById(suggBId)?.tenantId).toBe(tenantBId);
    expect(repo.findById(suggBId)?.description).toBe('b-secret-desc');
  });

  it('missing id scoped + unscoped both null, B row exact-untouched', () => {
    const before = suggRow(suggBId);
    expect((repo as any).findById('00000000-0000-4000-8000-000000000000', tenantAId)).toBeNull();
    expect(repo.findById('00000000-0000-4000-8000-000000000000')).toBeNull();
    // Scoped cross-tenant attempt must not mutate B either.
    expect((repo as any).findById(suggBId, tenantAId)).toBeNull();
    expect(suggRow(suggBId)).toEqual(before);
  });

  it('create requery + dismiss/apply tenant scope still exact', () => {
    const created = repo.create({
      tenantId: tenantAId, suggestionType: 'add_document',
      title: 'A second gap', impactScore: 1,
    });
    expect(created.tenantId).toBe(tenantAId);
    expect(created.title).toBe('A second gap');
    // Cross-tenant dismiss/apply refuse, own succeeds once.
    expect(repo.dismiss(suggBId, tenantAId)).toBe(false);
    expect(repo.apply(suggBId, tenantAId)).toBe(false);
    expect(suggRow(suggBId).status).toBe('active');
    expect(repo.dismiss(created.id, tenantAId)).toBe(true);
    expect(repo.dismiss(created.id, tenantAId)).toBe(false);
  });
});
