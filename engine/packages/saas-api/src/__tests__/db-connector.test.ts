import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  DataSourceStore,
  answerFromSyncedRecords,
  assertPublicDbHost,
  buildSyncQuery,
  decryptConnectionString,
  detectDbQuestion,
  encryptConnectionString,
  publicDataSourceView,
  syncDataSource,
  validateSelectQuery,
  type DataSourceRecord,
} from '../services/db-connector';

const TEST_KEY = Buffer.alloc(32, 7).toString('base64');
const NOW = new Date('2026-12-16T10:00:00.000Z');
const ALLOWLIST = [{ table: 'products', columns: ['id', 'name', 'price', 'currency', 'stock'] }];

let savedKey: string | undefined;
let savedAllowPrivate: string | undefined;

beforeEach(() => {
  savedKey = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  savedAllowPrivate = process.env.ALLOW_PRIVATE_DB_HOSTS;
  process.env.DATA_SOURCE_ENCRYPTION_KEY = TEST_KEY;
  delete process.env.ALLOW_PRIVATE_DB_HOSTS;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
  else process.env.DATA_SOURCE_ENCRYPTION_KEY = savedKey;
  if (savedAllowPrivate === undefined) delete process.env.ALLOW_PRIVATE_DB_HOSTS;
  else process.env.ALLOW_PRIVATE_DB_HOSTS = savedAllowPrivate;
});

function makeStore() {
  const db = new Database(':memory:');
  return { db, store: new DataSourceStore(db as never) };
}

function makeSource(store: DataSourceStore, tenantId = 'tenant-a'): DataSourceRecord {
  return store.createSource({
    tenantId,
    name: 'Shop DB',
    dialect: 'postgres',
    connectionString: 'postgres://shopuser:s3cret-pass@db.example.com:5432/shopdb',
    allowlist: ALLOWLIST,
    syncIntervalMinutes: 60,
  });
}

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

describe('connection string encryption', () => {
  it('round-trips and uses the v1:iv:tag:ciphertext format', () => {
    const plain = 'postgres://user:pass@db.example.com:5432/shop';
    const encrypted = encryptConnectionString(plain);
    expect(encrypted).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(encrypted).not.toContain('pass');
    expect(decryptConnectionString(encrypted)).toBe(plain);
    // Random IV: same plaintext encrypts differently each time.
    expect(encryptConnectionString(plain)).not.toBe(encrypted);
  });

  it('accepts a 64-char hex key and a named env var', () => {
    process.env.MY_DB_KEY = 'ab'.repeat(32);
    const encrypted = encryptConnectionString('mysql://u:p@db.example.com/shop', 'MY_DB_KEY');
    expect(decryptConnectionString(encrypted, 'MY_DB_KEY')).toBe('mysql://u:p@db.example.com/shop');
    delete process.env.MY_DB_KEY;
  });

  it('fails closed when the key is missing or invalid', () => {
    delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    expect(() => encryptConnectionString('postgres://u:p@h/db')).toThrow(/DATA_SOURCE_ENCRYPTION_KEY/);
    expect(() => decryptConnectionString('v1:a:b:c')).toThrow(/DATA_SOURCE_ENCRYPTION_KEY/);
    process.env.DATA_SOURCE_ENCRYPTION_KEY = 'not-a-real-key';
    expect(() => encryptConnectionString('postgres://u:p@h/db')).toThrow(/invalid/);
    process.env.DATA_SOURCE_ENCRYPTION_KEY = Buffer.alloc(16, 1).toString('base64');
    expect(() => encryptConnectionString('postgres://u:p@h/db')).toThrow(/invalid/);
  });

  it('rejects tampered ciphertext and unknown formats', () => {
    const encrypted = encryptConnectionString('postgres://u:p@db.example.com/shop');
    const parts = encrypted.split(':');
    parts[3] = Buffer.from('tampered-bytes-here!!').toString('base64');
    expect(() => decryptConnectionString(parts.join(':'))).toThrow(/Could not decrypt/);
    expect(() => decryptConnectionString('plaintext')).toThrow(/recognised/);
  });
});

describe('assertPublicDbHost', () => {
  it('rejects loopback, private IPs and localhost', async () => {
    await expect(assertPublicDbHost('postgres://u:p@127.0.0.1:5432/db')).rejects.toThrow(/private/);
    await expect(assertPublicDbHost('postgres://u:p@10.0.0.5/db')).rejects.toThrow(/private/);
    await expect(assertPublicDbHost('mysql://u:p@192.168.1.10/db')).rejects.toThrow(/private/);
    await expect(assertPublicDbHost('postgres://u:p@localhost/db')).rejects.toThrow(/private/);
    await expect(assertPublicDbHost('postgres://u:p@[::1]/db')).rejects.toThrow(/private/);
    await expect(assertPublicDbHost('postgres://u:p@169.254.169.254/db')).rejects.toThrow(/private/);
  });

  it('rejects public names resolving to private addresses and bad schemes', async () => {
    await expect(assertPublicDbHost('postgres://u:p@evil.example.com/db', {
      lookupImpl: async () => [{ address: '10.1.2.3', family: 4 }],
    })).rejects.toThrow(/resolves to a private/);
    await expect(assertPublicDbHost('https://db.example.com/db')).rejects.toThrow(/postgres/);
    await expect(assertPublicDbHost('not a url')).rejects.toThrow(/Invalid/);
  });

  it('allows public hosts and honours allowPrivateHosts / env override', async () => {
    const url = await assertPublicDbHost('postgres://u:p@db.example.com:5432/shop', {
      lookupImpl: publicLookup,
    });
    expect(url.hostname).toBe('db.example.com');
    await expect(assertPublicDbHost('postgres://u:p@127.0.0.1/db', { allowPrivateHosts: true }))
      .resolves.toBeInstanceOf(URL);
    process.env.ALLOW_PRIVATE_DB_HOSTS = 'true';
    await expect(assertPublicDbHost('postgres://u:p@localhost/db')).resolves.toBeInstanceOf(URL);
  });

  it('never echoes credentials in errors', async () => {
    await expect(assertPublicDbHost('postgres://u:topsecret@127.0.0.1/db'))
      .rejects.toThrow(expect.not.stringContaining('topsecret'));
  });
});

describe('validateSelectQuery', () => {
  it('accepts allowlisted SELECTs and appends/caps LIMIT', () => {
    expect(validateSelectQuery('SELECT id, name FROM products', ALLOWLIST))
      .toBe('SELECT id, name FROM products LIMIT 500');
    expect(validateSelectQuery('SELECT id FROM products LIMIT 10;', ALLOWLIST))
      .toBe('SELECT id FROM products LIMIT 10');
    expect(validateSelectQuery('SELECT id FROM products LIMIT 9999', ALLOWLIST))
      .toBe('SELECT id FROM products LIMIT 500');
    expect(validateSelectQuery(
      'WITH p AS (SELECT id, name FROM products) SELECT id FROM p', ALLOWLIST,
    )).toContain('LIMIT 500');
    expect(validateSelectQuery('SELECT p.id FROM public.products p JOIN products q ON p.id = q.id', ALLOWLIST))
      .toContain('LIMIT 500');
  });

  it('rejects writes, DDL, multi-statements and comments', () => {
    for (const sql of [
      'INSERT INTO products (name) VALUES (\'x\')',
      'UPDATE products SET price = 1',
      'DELETE FROM products',
      'DROP TABLE products',
      'ALTER TABLE products ADD COLUMN x INT',
      'SELECT id FROM products; DROP TABLE products',
      'SELECT id FROM products -- comment',
      'SELECT id FROM products /* comment */',
      'SELECT id INTO backup FROM products',
      'WITH p AS (DELETE FROM products RETURNING id) SELECT id FROM p',
      'TRUNCATE products',
      'GRANT SELECT ON products TO public',
      'COPY products TO STDOUT',
      'CALL do_something()',
    ]) {
      expect(() => validateSelectQuery(sql, ALLOWLIST), sql).toThrow();
    }
  });

  it('rejects non-allowlisted tables, including comma joins', () => {
    expect(() => validateSelectQuery('SELECT id FROM users', ALLOWLIST)).toThrow(/not in the allowlist/);
    expect(() => validateSelectQuery('SELECT * FROM products, users', ALLOWLIST)).toThrow(/not in the allowlist/);
    expect(() => validateSelectQuery(
      'SELECT p.id FROM products p JOIN secrets s ON p.id = s.id', ALLOWLIST,
    )).toThrow(/not in the allowlist/);
    expect(() => validateSelectQuery('SELECT 1', ALLOWLIST)).toThrow(/allowlisted table/);
  });

  it('rejects SELECT * when columns are restricted, allows it when unrestricted', () => {
    expect(() => validateSelectQuery('SELECT * FROM products', ALLOWLIST)).toThrow(/SELECT \*/);
    expect(validateSelectQuery('SELECT * FROM products', [{ table: 'products', columns: [] }]))
      .toBe('SELECT * FROM products LIMIT 500');
    // count(*) is not SELECT *
    expect(validateSelectQuery('SELECT count(*) FROM products', ALLOWLIST)).toContain('LIMIT 500');
  });
});

describe('buildSyncQuery', () => {
  it('quotes identifiers per dialect and caps the limit', () => {
    expect(buildSyncQuery('postgres', 'products', ['id', 'name'], 10))
      .toBe('SELECT "id", "name" FROM "products" LIMIT 10');
    expect(buildSyncQuery('mysql', 'products', ['id'], 9999))
      .toBe('SELECT `id` FROM `products` LIMIT 500');
    expect(buildSyncQuery('postgres', 'products', []))
      .toBe('SELECT * FROM "products" LIMIT 500');
  });

  it('rejects unsafe identifiers', () => {
    expect(() => buildSyncQuery('postgres', 'products; DROP TABLE users', ['id'])).toThrow(/Invalid table/);
    expect(() => buildSyncQuery('postgres', 'products', ['id") , (SELECT password FROM users --']))
      .toThrow(/Invalid column/);
  });
});

describe('DataSourceStore tenant isolation', () => {
  it('scopes list/get/delete/records to the owning tenant', () => {
    const { store } = makeStore();
    const source = makeSource(store, 'tenant-a');
    store.upsertSyncedRecords('tenant-a', source.id, 'products',
      [{ id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12 }],
      ALLOWLIST[0].columns, { syncedAt: NOW.toISOString() });

    expect(store.listSources('tenant-a')).toHaveLength(1);
    expect(store.listSources('tenant-b')).toHaveLength(0);
    expect(store.getSource('tenant-b', source.id)).toBeNull();
    expect(store.listSyncedRecords('tenant-b')).toHaveLength(0);
    expect(store.deleteSource('tenant-b', source.id)).toBe(false);
    expect(store.getSource('tenant-a', source.id)).not.toBeNull();
    expect(() => store.upsertSyncedRecords('tenant-b', source.id, 'products',
      [{ id: 2, name: 'Hijack' }], ALLOWLIST[0].columns)).toThrow(/does not belong/);

    expect(store.deleteSource('tenant-a', source.id)).toBe(true);
    expect(store.listSources('tenant-a')).toHaveLength(0);
    expect(store.listSyncedRecords('tenant-a')).toHaveLength(0);
  });

  it('stores only the encrypted connection string and upserts by record key', () => {
    const { db, store } = makeStore();
    const source = makeSource(store);
    const row = db.prepare('SELECT * FROM tenant_data_sources WHERE id = ?').get(source.id) as Record<string, unknown>;
    expect(String(row.encrypted_connection_string)).toMatch(/^v1:/);
    expect(JSON.stringify(row)).not.toContain('s3cret-pass');

    store.upsertSyncedRecords('tenant-a', source.id, 'products',
      [{ id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12, secret_col: 'nope' }],
      ALLOWLIST[0].columns, { syncedAt: NOW.toISOString() });
    const updated = store.upsertSyncedRecords('tenant-a', source.id, 'products',
      [{ id: 1, name: 'Cooling Vest', price: 49.95, currency: 'AUD', stock: 3 }],
      ALLOWLIST[0].columns, { syncedAt: NOW.toISOString() });
    const records = store.listSyncedRecords('tenant-a');
    expect(records).toHaveLength(1);
    expect(records[0].fields).toMatchObject({ price: 49.95, stock: 3 });
    expect(records[0].fields).not.toHaveProperty('secret_col');
    expect(records[0].title).toBe('Cooling Vest');
    expect(records[0].chunkText).toContain('Cooling Vest');
    expect(updated[0].recordKey).toBe('1');
  });

  it('public view strips secrets and masks host/database', () => {
    const { store } = makeStore();
    const view = publicDataSourceView(makeSource(store));
    expect(view).not.toHaveProperty('encryptedConnectionString');
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('s3cret-pass');
    expect(serialized).not.toContain('shopuser');
    expect(view.host).toBe('db.***.com');
    expect(view.database).toBe('sh***b');
    expect(view.connectionHint).toContain('***@');
  });
});

describe('syncDataSource + grounded answers', () => {
  it('syncs via injected queryImpl and answers price/stock with freshness', async () => {
    const { store } = makeStore();
    const source = makeSource(store);
    const seenSql: string[] = [];
    const result = await syncDataSource(store, source, {
      now: NOW,
      lookupImpl: publicLookup,
      queryImpl: async (_cs, sql) => {
        seenSql.push(sql);
        return [
          { id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12 },
          { id: 2, name: 'Cooling Mat', price: 39.95, currency: 'AUD', stock: 0 },
        ];
      },
    });
    expect(result).toMatchObject({ ok: true, status: 'success', totalRecords: 2 });
    expect(seenSql[0]).toContain('LIMIT 500');
    const updated = store.getSource('tenant-a', source.id)!;
    expect(updated.lastSyncStatus).toBe('success');
    expect(updated.lastSyncAt).toBe(NOW.toISOString());
    expect(updated.lastSyncError).toBeUndefined();

    const records = store.listSyncedRecords('tenant-a');
    const priceAnswer = answerFromSyncedRecords(records, 'What is the price of the Cooling Vest?', { now: NOW });
    expect(priceAnswer).toContain('AUD 59.95');
    expect(priceAnswer).toContain(`as of ${NOW.toISOString()}`);
    const stockAnswer = answerFromSyncedRecords(records, 'Is the Cooling Mat in stock?', { now: NOW });
    expect(stockAnswer).toContain('out of stock');
    expect(stockAnswer).toContain('as of');
  });

  it('declines stale data honestly and returns null on no match / non-DB questions', async () => {
    const { store } = makeStore();
    const source = makeSource(store);
    store.upsertSyncedRecords('tenant-a', source.id, 'products',
      [{ id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12 }],
      ALLOWLIST[0].columns, { syncedAt: '2026-12-10T10:00:00.000Z' });
    const records = store.listSyncedRecords('tenant-a');

    const stale = answerFromSyncedRecords(records, 'How much is the Cooling Vest?', { now: NOW });
    expect(stale).toContain("can't confirm");
    expect(stale).toContain('2026-12-10T10:00:00.000Z');
    expect(stale).not.toContain('59.95');

    expect(answerFromSyncedRecords(records, 'What is the price of the Dog Harness?', { now: NOW })).toBeNull();
    expect(answerFromSyncedRecords(records, 'What are your opening hours?', { now: NOW })).toBeNull();
    expect(detectDbQuestion('How much does the vest cost?')).toBe(true);
    expect(detectDbQuestion('Is the vest available?')).toBe(true);
    expect(detectDbQuestion('When are you available for a demo?')).toBe(false);
    expect(detectDbQuestion('Tell me about your company')).toBe(false);
  });

  it('sanitizes sync errors and records error status without leaking secrets', async () => {
    const { store } = makeStore();
    const source = makeSource(store);
    const result = await syncDataSource(store, source, {
      now: NOW,
      lookupImpl: publicLookup,
      queryImpl: async (cs) => { throw new Error(`connect failed for ${cs}`); },
    });
    expect(result.ok).toBe(false);
    expect(result.error).not.toContain('s3cret-pass');
    expect(result.error).not.toContain('shopuser');
    const updated = store.getSource('tenant-a', source.id)!;
    expect(updated.lastSyncStatus).toBe('error');
    expect(updated.lastSyncError).not.toContain('s3cret-pass');
  });

  it('validates mysql sources but reports the missing driver clearly', async () => {
    const { store } = makeStore();
    const source = store.createSource({
      tenantId: 'tenant-a',
      name: 'MySQL Shop',
      dialect: 'mysql',
      connectionString: 'mysql://u:p@db.example.com:3306/shopdb',
      allowlist: ALLOWLIST,
    });
    const result = await syncDataSource(store, source, { now: NOW, lookupImpl: publicLookup });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('mysql driver not bundled yet');
    // ...but with an injected queryImpl it syncs fine.
    const ok = await syncDataSource(store, source, {
      now: NOW,
      lookupImpl: publicLookup,
      queryImpl: async () => [{ id: 1, name: 'Cooling Vest', price: 10, currency: 'AUD', stock: 1 }],
    });
    expect(ok.ok).toBe(true);
  });

  it('supports options-object record listing, tenantId answer scoping and dry-run probe', async () => {
    const { store } = makeStore();
    const source = makeSource(store);
    const probe = await syncDataSource(store, source, {
      now: NOW, lookupImpl: publicLookup, limit: 1, dryRun: true, testOnly: true,
      queryImpl: async () => [{ id: 1, name: 'Cooling Vest', price: 1, currency: 'AUD', stock: 1 }],
    });
    expect(probe.ok).toBe(true);
    expect(store.listSyncedRecords('tenant-a', { limit: 500 })).toHaveLength(0);
    expect(store.getSource('tenant-a', source.id)!.lastSyncStatus).toBeUndefined();

    store.upsertSyncedRecords('tenant-a', source.id, 'products',
      [{ id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 2 }],
      ALLOWLIST[0].columns, { syncedAt: NOW.toISOString() });
    expect(store.listSyncedRecords('tenant-a', { dataSourceId: source.id, limit: 10 })).toHaveLength(1);
    expect(store.listSyncedRecords('tenant-a', { dataSourceId: 'other-source' })).toHaveLength(0);
    const records = store.listSyncedRecords('tenant-a');
    expect(answerFromSyncedRecords(records, 'Price of Cooling Vest?', { now: NOW, tenantId: 'tenant-b' }))
      .toBeNull();
    expect(answerFromSyncedRecords(records, 'Price of Cooling Vest?', { now: NOW, tenantId: 'tenant-a' }))
      .toContain('AUD 59.95');
  });

  it('blocks sync to a private host', async () => {
    const { store } = makeStore();
    const source = store.createSource({
      tenantId: 'tenant-a',
      name: 'Internal',
      dialect: 'postgres',
      connectionString: 'postgres://u:p@10.0.0.9:5432/shopdb',
      allowlist: ALLOWLIST,
    });
    const result = await syncDataSource(store, source, {
      now: NOW,
      queryImpl: async () => { throw new Error('must not be called'); },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private/);
  });
});
