import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import * as http from 'http';
import {
  createDataSourceRoutes,
  validateCreateDataSourceBody,
  sanitizeDataSourceError,
  stripSecrets,
  normalizeSyncResult,
  parseRecordsLimit,
} from '../routes/data-sources';

// Real AES encryption in the route (encryptConnectionString) needs a key.
process.env.DATA_SOURCE_ENCRYPTION_KEY = 'a'.repeat(64);

const CONNECTION_STRING = 'postgres://shopuser:secretpass@db.example.com:5432/shop';

describe('validateCreateDataSourceBody', () => {
  it('normalizes allowlist shapes and infers dialect from the scheme', () => {
    const { errors, value } = validateCreateDataSourceBody({
      name: ' Shop DB ',
      connectionString: CONNECTION_STRING,
      allowlist: ['products', { table: 'orders', columns: ['id', 'total'] }, { table: 'stock', columns: ['*'] }],
    });
    expect(errors).toEqual([]);
    expect(value).toMatchObject({
      name: 'Shop DB',
      dialect: 'postgres',
      syncIntervalMinutes: 60,
      allowlist: [
        { table: 'products', columns: [] },
        { table: 'orders', columns: ['id', 'total'] },
        { table: 'stock', columns: [] },
      ],
    });
  });

  it('rejects dialect mismatch, bad identifiers and too-frequent sync without echoing secrets', () => {
    const { errors, value } = validateCreateDataSourceBody({
      name: 'Shop DB',
      dialect: 'mysql',
      connectionString: CONNECTION_STRING,
      allowlist: [{ table: 'products; DROP TABLE users', columns: [] }],
      syncIntervalMinutes: 0,
    });
    expect(value).toBeUndefined();
    expect(errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['dialect', 'allowlist', 'syncIntervalMinutes']),
    );
    expect(JSON.stringify(errors)).not.toContain('secretpass');
  });

  it('requires name, connection string and a non-empty allowlist', () => {
    const { errors } = validateCreateDataSourceBody({});
    expect(errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['name', 'connectionString', 'allowlist']),
    );
  });
});

describe('sanitization helpers', () => {
  it('strips connection strings and credentials from errors', () => {
    const clean = sanitizeDataSourceError(
      new Error(`connect failed postgres://shopuser:secretpass@db.example.com/shop password=secretpass`),
    );
    expect(clean).not.toContain('secretpass');
    expect(clean).not.toContain('shopuser');
  });

  it('stripSecrets removes secret keys and credentialed values recursively', () => {
    const clean: any = stripSecrets({
      id: 'src-1',
      encryptedConnectionString: 'v1:abc',
      nested: { password: 'x', note: CONNECTION_STRING, keep: 'yes' },
    });
    expect(clean.encryptedConnectionString).toBeUndefined();
    expect(clean.nested).toEqual({ note: '[redacted]', keep: 'yes' });
  });

  it('normalizes the connector SyncResult shape', () => {
    expect(normalizeSyncResult({
      ok: true, status: 'success', totalRecords: 7,
      tables: [{ table: 'products', rowCount: 7 }], syncedAt: '2026-12-16T00:00:00.000Z',
    })).toMatchObject({ ok: true, status: 'success', totalRecords: 7, recordsSynced: 7 });
    const failed = normalizeSyncResult({
      ok: false, status: 'error', totalRecords: 0, tables: [],
      error: `boom ${CONNECTION_STRING}`,
    });
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).not.toContain('secretpass');
  });

  it('caps record sample limits', () => {
    expect(parseRecordsLimit(undefined)).toBe(50);
    expect(parseRecordsLimit('9999')).toBe(200);
    expect(parseRecordsLimit('3')).toBe(3);
  });
});

// ─── Route-level tests with a fake store ────────────────────────────────

function makeFakeStore() {
  const sources = new Map<string, any>();
  let seq = 0;
  return {
    sources,
    ensureTables: () => undefined,
    createSource: (input: any) => {
      const source = {
        id: `src-${++seq}`,
        tenantId: input.tenantId,
        name: input.name,
        dialect: input.dialect,
        encryptedConnectionString: input.encryptedConnectionString,
        allowlist: input.allowlist,
        syncIntervalMinutes: input.syncIntervalMinutes,
        createdAt: '2026-12-16T00:00:00.000Z',
        updatedAt: '2026-12-16T00:00:00.000Z',
      };
      sources.set(source.id, source);
      return source;
    },
    listSources: (tenantId: string) => [...sources.values()].filter((s) => s.tenantId === tenantId),
    getSource: (tenantId: string, id: string) => {
      const source = sources.get(id);
      return source && source.tenantId === tenantId ? source : null;
    },
    deleteSource: (tenantId: string, id: string) => {
      const source = sources.get(id);
      if (!source || source.tenantId !== tenantId) return false;
      sources.delete(id);
      return true;
    },
    listSyncedRecords: (tenantId: string, _limit?: number) => [
      {
        id: 'rec-1', tenantId, dataSourceId: 'src-1', tableName: 'products',
        recordKey: '1', title: 'Cooling Vest',
        fields: { name: 'Cooling Vest', price: 59.95, password: 'should-not-leak' },
        chunkText: 'products: Cooling Vest', syncedAt: '2026-12-16T00:00:00.000Z',
      },
      {
        id: 'rec-2', tenantId, dataSourceId: 'src-other', tableName: 'products',
        recordKey: '2', title: 'Other Source Row', fields: {},
        chunkText: '', syncedAt: '2026-12-16T00:00:00.000Z',
      },
    ],
    setSyncStatus: () => null,
  };
}

describe('data-source routes', () => {
  const store = makeFakeStore();
  let syncBehavior: 'ok' | 'error' = 'ok';
  const syncCalls: any[] = [];
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    // Stub auth + tenant guard: role/tenant come from test headers.
    app.use((req: any, _res, next) => {
      req.tenantId = req.headers['x-tenant-id'] || 'tenant-1';
      req.user = { sub: 'user-1', role: req.headers['x-role'] || 'admin', tenantId: req.tenantId };
      next();
    });
    app.use('/api/data-sources', createDataSourceRoutes({} as any, {
      store,
      assertHostFn: async (cs: string) => {
        if (/localhost|127\.0\.0\.1/.test(cs)) throw new Error('Database host is a private address');
        return new URL(cs);
      },
      syncDataSourceFn: async (_store: any, source: any, opts: any) => {
        syncCalls.push(opts);
        if (syncBehavior === 'error') {
          return {
            ok: false, status: 'error', tenantId: source.tenantId, dataSourceId: source.id,
            tables: [], totalRecords: 0, syncedAt: '2026-12-16T00:00:00.000Z',
            error: `connect ECONNREFUSED ${CONNECTION_STRING}`,
          };
        }
        return {
          ok: true, status: 'success', tenantId: source.tenantId, dataSourceId: source.id,
          tables: [{ table: 'products', rowCount: 3 }], totalRecords: 3,
          syncedAt: '2026-12-16T00:00:00.000Z',
        };
      },
    } as any));
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        base = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function request(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  const createBody = {
    name: 'Shop DB',
    dialect: 'postgres',
    connectionString: CONNECTION_STRING,
    allowlist: ['products'],
    syncIntervalMinutes: 30,
  };

  it('rejects creation by a viewer', async () => {
    const res = await request('POST', '/api/data-sources', createBody, { 'x-role': 'viewer' });
    expect(res.status).toBe(403);
  });

  it('creates a source, encrypts at rest, and never echoes the connection string', async () => {
    const res = await request('POST', '/api/data-sources', createBody);
    expect(res.status).toBe(201);
    expect(res.body.dataSource).toMatchObject({
      id: 'src-1', tenantId: 'tenant-1', name: 'Shop DB', dialect: 'postgres',
      allowlist: [{ table: 'products', columns: [] }],
    });
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('secretpass');
    expect(serialized).not.toContain('encryptedConnectionString');
    const stored = store.sources.get('src-1');
    expect(stored.encryptedConnectionString).not.toContain('secretpass');
    expect(stored.encryptedConnectionString.startsWith('v1:')).toBe(true);
  });

  it('rejects a private host with a sanitized 400', async () => {
    const res = await request('POST', '/api/data-sources', {
      ...createBody,
      connectionString: 'postgres://shopuser:secretpass@localhost:5432/shop',
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('secretpass');
  });

  it('lists sources in the public view only', async () => {
    const res = await request('GET', '/api/data-sources', undefined, { 'x-role': 'viewer' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain('secretpass');
    expect(JSON.stringify(res.body)).not.toContain('encryptedConnectionString');
  });

  it('tests a source via a bounded sync probe', async () => {
    syncBehavior = 'ok';
    const res = await request('POST', '/api/data-sources/src-1/test', {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: 'success', probe: 'sync', totalRecords: 3 });
    expect(syncCalls[syncCalls.length - 1]).toEqual({ limitPerTable: 1, dryRun: true, testOnly: true });
  });

  it('syncs and returns counts + status; failures are sanitized 502s', async () => {
    syncBehavior = 'ok';
    const ok = await request('POST', '/api/data-sources/src-1/sync', {});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, status: 'success', totalRecords: 3, recordsSynced: 3 });

    syncBehavior = 'error';
    const failed = await request('POST', '/api/data-sources/src-1/sync', {});
    expect(failed.status).toBe(502);
    expect(failed.body.ok).toBe(false);
    expect(JSON.stringify(failed.body)).not.toContain('secretpass');
    syncBehavior = 'ok';
  });

  it('returns a tenant-scoped, source-filtered record sample without secret fields', async () => {
    const res = await request('GET', '/api/data-sources/src-1/records?limit=10');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.records[0]).toMatchObject({ id: 'rec-1', tableName: 'products', title: 'Cooling Vest' });
    expect(JSON.stringify(res.body)).not.toContain('should-not-leak');
  });

  it('hides other tenants\' sources and deletes its own', async () => {
    const foreign = await request('DELETE', '/api/data-sources/src-1', undefined, { 'x-tenant-id': 'tenant-2' });
    expect(foreign.status).toBe(404);
    const deleted = await request('DELETE', '/api/data-sources/src-1');
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ success: true, deleted: true });
    const missing = await request('POST', '/api/data-sources/src-1/sync', {});
    expect(missing.status).toBe(404);
  });
});
