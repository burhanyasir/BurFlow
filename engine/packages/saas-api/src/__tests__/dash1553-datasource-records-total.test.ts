import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import * as http from 'http';
import { createDataSourceRoutes } from '../routes/data-sources';

// dash1553 (dashboard owner powers): GET /data-sources/:id/records
// counted `total` AFTER slice(0, limit), so a capped sample read as
// the complete record count; and it fetched the tenant-wide newest
// 1000 then filtered, so another source's 1000 newer records starved
// this source to 0 shown / total 0 although it had synced records.
// The prod store already supports a source-scoped query
// (listSyncedRecords(tenantId, { dataSourceId, limit })).

process.env.DATA_SOURCE_ENCRYPTION_KEY = 'a'.repeat(64);

type Rec = Record<string, any>;
let records: Rec[] = [];

function rec(id: string, dataSourceId: string, syncedAt: string, tenantId = 'tenant-1'): Rec {
  return {
    id, tenantId, dataSourceId, tableName: 'products', recordKey: id,
    title: `Row ${id}`, fields: { name: `Row ${id}` }, chunkText: '', syncedAt,
  };
}

// Fake with prod DataSourceStore.listSyncedRecords semantics:
// tenant-scoped, optional source scope, newest first, cap 1000.
const store: any = {
  ensureTables: () => undefined,
  getSource: (tenantId: string, id: string) =>
    tenantId === 'tenant-1' && (id === 'src-1' || id === 'src-2')
      ? { id, tenantId, name: id, dialect: 'postgres', allowlist: [], syncIntervalMinutes: 60 }
      : null,
  listSyncedRecords: (tenantId: string, limitOrOpts: any = 1000) => {
    const opts = typeof limitOrOpts === 'number' ? { limit: limitOrOpts } : limitOrOpts || {};
    const capped = Math.max(1, Math.min(1000, Math.floor(opts.limit || 1000)));
    return records
      .filter((r) => r.tenantId === tenantId && (!opts.dataSourceId || r.dataSourceId === opts.dataSourceId))
      .sort((a, b) => String(b.syncedAt).localeCompare(String(a.syncedAt)))
      .slice(0, capped);
  },
};

describe('dash1553 data-source records total honesty', () => {
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.tenantId = req.headers['x-tenant-id'] || 'tenant-1';
      req.user = { sub: 'user-1', role: 'admin', tenantId: req.tenantId };
      next();
    });
    app.use('/api/data-sources', createDataSourceRoutes({} as any, { store } as any));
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

  async function get(path: string) {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  it('total counts owned records before the sample limit, capped disclosed', async () => {
    records = [
      ...Array.from({ length: 5 }, (_, i) => rec(`a${i}`, 'src-1', `2026-12-2${i}T00:00:00.000Z`)),
      rec('b0', 'src-2', '2026-12-29T00:00:00.000Z'),
    ];
    const res = await get('/api/data-sources/src-1/records?limit=2');
    expect(res.status).toBe(200);
    expect(res.body.records).toHaveLength(2);
    expect(res.body.total).toBe(5);
    expect(res.body.totalAtLeast).toBe(5);
    expect(res.body.capped).toBe(true);
    expect(res.body.scanCapped).toBe(false);
  });

  it('another source filling the tenant-wide newest 1000 does not starve this source', async () => {
    records = [
      ...Array.from({ length: 1000 }, (_, i) =>
        rec(`b${i}`, 'src-2', '2026-12-29T00:00:00.000Z')),
      ...Array.from({ length: 3 }, (_, i) => rec(`a${i}`, 'src-1', `2026-12-2${i}T00:00:00.000Z`)),
    ];
    const res = await get('/api/data-sources/src-1/records?limit=10');
    expect(res.status).toBe(200);
    expect(res.body.records.map((r: any) => r.id).sort()).toEqual(['a0', 'a1', 'a2']);
    expect(res.body.total).toBe(3);
    expect(res.body.capped).toBe(false);
  });

  it('scan cap hit: exact total unknown (null), at-least disclosed, never invented', async () => {
    records = Array.from({ length: 1000 }, (_, i) =>
      rec(`a${i}`, 'src-1', '2026-12-29T00:00:00.000Z'));
    const res = await get('/api/data-sources/src-1/records?limit=50');
    expect(res.status).toBe(200);
    expect(res.body.records).toHaveLength(50);
    expect(res.body.total).toBeNull();
    expect(res.body.totalAtLeast).toBe(1000);
    expect(res.body.capped).toBe(true);
    expect(res.body.scanCapped).toBe(true);
  });

  it('small source: exact total, uncapped (guard)', async () => {
    records = [rec('a0', 'src-1', '2026-12-29T00:00:00.000Z')];
    const res = await get('/api/data-sources/src-1/records?limit=10');
    expect(res.status).toBe(200);
    expect(res.body.records).toHaveLength(1);
    expect(res.body.total).toBe(1);
  });
});
