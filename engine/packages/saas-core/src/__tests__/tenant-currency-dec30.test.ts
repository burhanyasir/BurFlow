import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase } from '../db/database';
import { UserRepository, TenantRepository } from '../db/repositories';

// Slice A (dec30): tenants.currency — nullable ISO code, no default.
// Unset tenants resolve from KB detection at answer time, so the
// column alone must change nothing for existing rows.
let db: ReturnType<typeof createDatabase>;
let tenantRepo: TenantRepository;
let ownerId: string;

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db as any);
  tenantRepo = new TenantRepository(db as any);
  ownerId = userRepo.create({ email: 'cur@test.com', password: 'password123', name: 'Owner' }).id;
});
afterEach(() => { try { (db as any).close(); } catch { /* closed */ } });

describe('tenant currency dec30 — schema + repository', () => {
  it('fresh schema carries the currency column', () => {
    const cols = (db as any).prepare('PRAGMA table_info(tenants)').all() as { name: string }[];
    expect(cols.map((c) => c.name)).toContain('currency');
  });

  it('create without currency leaves it null (detection fallback)', () => {
    const tenant = tenantRepo.create({ name: 'NoCur', ownerId });
    expect(tenant.currency).toBeNull();
    expect(tenantRepo.findById(tenant.id)?.currency).toBeNull();
  });

  it('create with currency stores the uppercase ISO code', () => {
    const tenant = tenantRepo.create({ name: 'EuroShop', ownerId, currency: 'eur' });
    expect(tenant.currency).toBe('EUR');
  });

  it('update sets and clears currency; garbage never reaches the column', () => {
    const tenant = tenantRepo.create({ name: 'PoundShop', ownerId });
    expect(tenantRepo.update(tenant.id, { currency: 'GBP' })?.currency).toBe('GBP');
    expect(tenantRepo.update(tenant.id, { currency: null })?.currency).toBeNull();
    expect(tenantRepo.update(tenant.id, { currency: 'not-a-code' })?.currency).toBeNull();
    // Unrelated update leaves currency untouched.
    tenantRepo.update(tenant.id, { currency: 'USD' });
    expect(tenantRepo.update(tenant.id, { name: 'Renamed' })?.currency).toBe('USD');
  });

  it('tenants keep independent currencies (no cross-tenant leak)', () => {
    const a = tenantRepo.create({ name: 'Aussie', ownerId, currency: 'AUD' });
    const b = tenantRepo.create({ name: 'Euro', ownerId, currency: 'EUR' });
    expect(tenantRepo.findById(a.id)?.currency).toBe('AUD');
    expect(tenantRepo.findById(b.id)?.currency).toBe('EUR');
  });
});
