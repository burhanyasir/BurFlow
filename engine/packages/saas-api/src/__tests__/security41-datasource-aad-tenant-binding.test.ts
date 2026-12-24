import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  DataSourceStore,
  decryptConnectionString,
  encryptConnectionString,
  publicDataSourceView,
  syncDataSource,
} from '../services/db-connector';

// security41: data-source connection strings must be cryptographically
// bound to their owning tenant (AES-GCM AAD). Before this fix the v1
// format had no AAD, so anyone with DB write access (or a future
// cross-tenant write bug) could copy tenant A's ciphertext into tenant
// B's row and BurFlow would happily decrypt and sync A's database
// credentials/records under B. Prod has no DATA_SOURCE_ENCRYPTION_KEY
// set yet, so no legitimate v1 rows can exist under the future key:
// tenant-scoped decrypt must reject v1 outright (no downgrade path).

const TEST_KEY = Buffer.alloc(32, 11).toString('base64');
const ALLOWLIST = [{ table: 'products', columns: ['id', 'name', 'price'] }];
const PLAIN_A = 'postgres://auser:apass@db-a.example.com:5432/shopa';

let savedKey: string | undefined;
beforeEach(() => {
  savedKey = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY = TEST_KEY;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
  else process.env.DATA_SOURCE_ENCRYPTION_KEY = savedKey;
});

function makeStore() {
  const db = new Database(':memory:');
  return { db, store: new DataSourceStore(db as never) };
}

describe('security41 tenant-bound encryption (AAD)', () => {
  it('encrypts tenant-scoped values as v2 and round-trips only for that tenant', () => {
    const enc = encryptConnectionString(PLAIN_A, undefined, 'tenant-a');
    expect(enc).toMatch(/^v2:[^:]+:[^:]+:[^:]+$/);
    expect(decryptConnectionString(enc, undefined, 'tenant-a')).toBe(PLAIN_A);
    expect(() => decryptConnectionString(enc, undefined, 'tenant-b')).toThrow(/Could not decrypt/);
    // v2 must never decrypt without the tenant context.
    expect(() => decryptConnectionString(enc)).toThrow(/Could not decrypt|recognised/);
  });

  it('rejects legacy v1 ciphertext when a tenant context is expected (no downgrade/swap)', () => {
    const legacy = encryptConnectionString(PLAIN_A);
    expect(legacy).toMatch(/^v1:/);
    expect(() => decryptConnectionString(legacy, undefined, 'tenant-a')).toThrow(/Could not decrypt|recognised/);
  });

  it('store writes v2 and a ciphertext swapped to another tenant does not decrypt in view or sync', async () => {
    const { db, store } = makeStore();
    const a = store.createSource({
      tenantId: 'tenant-a', name: 'A DB', dialect: 'postgres',
      connectionString: PLAIN_A, allowlist: ALLOWLIST,
    });
    const b = store.createSource({
      tenantId: 'tenant-b', name: 'B DB', dialect: 'postgres',
      connectionString: 'postgres://buser:bpass@db-b.example.com:5432/shopb',
      allowlist: ALLOWLIST,
    });
    expect(a.encryptedConnectionString).toMatch(/^v2:/);

    // Simulate DB-write attacker / cross-tenant write bug: copy A's
    // ciphertext into B's row.
    db.prepare('UPDATE tenant_data_sources SET encrypted_connection_string = ? WHERE id = ?')
      .run(a.encryptedConnectionString, b.id);
    const swappedB = store.getSource('tenant-b', b.id)!;

    const view = publicDataSourceView(swappedB);
    expect(view.host).toBeNull();
    expect(view.database).toBeNull();

    let queried = false;
    const result = await syncDataSource(store, swappedB, {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      queryImpl: async () => { queried = true; return []; },
    });
    expect(result.ok).toBe(false);
    expect(queried).toBe(false);
    expect(JSON.stringify(result)).not.toContain('apass');
  });

  it('own-tenant view and sync still work after binding', async () => {
    const { store } = makeStore();
    const a = store.createSource({
      tenantId: 'tenant-a', name: 'A DB', dialect: 'postgres',
      connectionString: PLAIN_A, allowlist: ALLOWLIST,
    });
    const view = publicDataSourceView(a);
    expect(view.host).not.toBeNull();
    const result = await syncDataSource(store, a, {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      queryImpl: async () => [{ id: 1, name: 'Widget', price: 10 }],
    });
    expect(result.ok).toBe(true);
  });

  it('store refuses a pre-encrypted value bound to another tenant (or legacy v1)', () => {
    const { store } = makeStore();
    const boundToA = encryptConnectionString(PLAIN_A, undefined, 'tenant-a');
    expect(() => store.createSource({
      tenantId: 'tenant-b', name: 'B DB', dialect: 'postgres',
      encryptedConnectionString: boundToA, allowlist: ALLOWLIST,
    })).toThrow(/Could not decrypt|recognised/);
    const legacy = encryptConnectionString(PLAIN_A);
    expect(() => store.createSource({
      tenantId: 'tenant-a', name: 'A DB', dialect: 'postgres',
      encryptedConnectionString: legacy, allowlist: ALLOWLIST,
    })).toThrow(/Could not decrypt|recognised/);
    // Correctly bound pre-encrypted value (the route path) is accepted.
    const ok = store.createSource({
      tenantId: 'tenant-a', name: 'A DB', dialect: 'postgres',
      encryptedConnectionString: boundToA, allowlist: ALLOWLIST,
    });
    expect(ok.encryptedConnectionString).toBe(boundToA);
  });
});
