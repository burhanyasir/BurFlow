import { describe, it, expect } from 'vitest';
import express from 'express';
import { createWebsiteScannerRoutes } from '../routes/website-scanner';

// Ops 2232 (owner rescan readiness): PUT /scan/schedule with an
// explicit url must schedule THAT site's scan or fail honestly.
// startScan stores rootUrl normalized (https://shop.example/ —
// trailing slash, hash stripped, host lowercased), but the schedule
// route exact-matched the raw string and, on any miss, silently
// fell back to the tenant's LATEST scan. An owner setting daily
// auto-rescan for site A with an un-normalized variant (no trailing
// slash) got a success toast while site B (the latest scan) was
// scheduled instead — A never auto-rescans, B rescans unasked.
// Same for a never-scanned or malformed url.

interface FakeScan {
  id: string;
  tenantId: string;
  rootUrl: string;
  schedule: string;
  nextScanAt: string | null;
  createdAt: string;
}

function makeHarness() {
  const scans: FakeScan[] = [
    {
      id: 'scan-a', tenantId: 'tenant-1', rootUrl: 'https://shop.example/',
      schedule: 'manual', nextScanAt: null, createdAt: '2026-12-20T00:00:00.000Z',
    },
    {
      id: 'scan-b', tenantId: 'tenant-1', rootUrl: 'https://other.example/',
      schedule: 'manual', nextScanAt: null, createdAt: '2026-12-26T00:00:00.000Z',
    },
  ];
  const scanRepo: any = {
    findById: (id: string) => scans.find((s) => s.id === id) || null,
    findLatestByTenant: (tenantId: string) =>
      [...scans].filter((s) => s.tenantId === tenantId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null,
    findLatestByTenantAndUrl: (tenantId: string, rootUrl: string) =>
      [...scans].filter((s) => s.tenantId === tenantId && s.rootUrl === rootUrl)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null,
    updateSchedule: (id: string, schedule: string, nextScanAt: string | null) => {
      const scan = scans.find((s) => s.id === id);
      if (scan) { scan.schedule = schedule; scan.nextScanAt = nextScanAt; }
    },
    listByTenant: () => scans,
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = { sub: 'owner-1', role: 'owner' };
    req.tenantId = 'tenant-1';
    next();
  });
  app.use('/api/knowledge', createWebsiteScannerRoutes({
    scanner: {} as any,
    scanRepo,
    pageRepo: { listMetadataByScan: () => [] } as any,
  }));
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const put = async (body: any) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/knowledge/scan/schedule`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as any };
  };
  return { scans, put, close: () => server.close() };
}

describe('ops2232 scan schedule target', () => {
  it('schedules the named site even when the url is not in stored normalized form', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ url: 'https://shop.example', schedule: 'daily' });
      expect(res.status).toBe(200);
      expect(res.body.scan.id).toBe('scan-a');
      expect(h.scans[0].schedule).toBe('daily');
      expect(h.scans[1].schedule).toBe('manual');
    } finally { h.close(); }
  });

  it('fails honestly for a never-scanned url instead of scheduling the latest scan', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ url: 'https://never-scanned.example/', schedule: 'daily' });
      expect(res.status).toBe(404);
      expect(h.scans.every((s) => s.schedule === 'manual')).toBe(true);
    } finally { h.close(); }
  });

  it('rejects a malformed url instead of scheduling the latest scan', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ url: 'not-a-url', schedule: 'daily' });
      expect(res.status).toBe(400);
      expect(h.scans.every((s) => s.schedule === 'manual')).toBe(true);
    } finally { h.close(); }
  });

  it('rejects a non-string url instead of scheduling the latest scan', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ url: 123, schedule: 'daily' });
      expect(res.status).toBe(400);
      expect(h.scans.every((s) => s.schedule === 'manual')).toBe(true);
    } finally { h.close(); }
  });

  it('still schedules the latest scan when no url is given', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ schedule: 'weekly' });
      expect(res.status).toBe(200);
      expect(res.body.scan.id).toBe('scan-b');
      expect(h.scans[1].schedule).toBe('weekly');
    } finally { h.close(); }
  });

  it('still schedules the named site on an exact stored url', async () => {
    const h = makeHarness();
    try {
      const res = await h.put({ url: 'https://shop.example/', schedule: 'daily' });
      expect(res.status).toBe(200);
      expect(res.body.scan.id).toBe('scan-a');
    } finally { h.close(); }
  });
});
