import { describe, it, expect, afterAll } from 'vitest';
import { FileConfigStore, defaultTenantConfig } from '../index';
import { rmSync, mkdirSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

/**
 * ops0553: one failed config save must not wedge the tenant forever.
 *
 * saveVersion serialises per tenant by chaining onto the previous
 * save's promise (`prevLock.then(fn)`). If that save rejected (disk
 * full, rename failure, transient IO), every later save chained onto
 * the rejected promise, its write function never ran, and the caller
 * got the original stale error replayed — tenant config sync
 * (POST /api/internal/sync-config) stayed broken until pipeline
 * restart even after the underlying fault cleared. The settled lock
 * entry was also retained forever, keeping the last save's closure
 * (full config JSON) alive per tenant.
 */
const TEST_DIR = join(tmpdir(), `burflow-ops0553-${process.pid}`);

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
});

function blockLatestRename(tenantId: string): () => void {
  // latest.json as a non-empty directory: renameSync(tmp, latest)
  // fails deterministically, like a transient filesystem fault.
  const latest = join(TEST_DIR, tenantId, 'latest.json');
  mkdirSync(latest, { recursive: true });
  writeFileSync(join(latest, 'blocker'), 'x');
  return () => rmSync(latest, { recursive: true, force: true });
}

describe('ops0553 config save lock recovery', () => {
  it('a failed save does not poison later saves for the tenant', async () => {
    const store = new FileConfigStore(TEST_DIR);
    const unblock = blockLatestRename('tenant-poison');

    await expect(
      store.saveVersion('tenant-poison', defaultTenantConfig('tenant-poison')),
    ).rejects.toThrow();

    unblock();

    // Fault cleared: the next save must actually run, not replay the
    // stale rejection.
    const config = defaultTenantConfig('tenant-poison');
    config.llm.model = 'recovered-model';
    const version = await store.saveVersion('tenant-poison', config);
    expect(version).toBeGreaterThanOrEqual(1);
    const latest = await store.latestVersion('tenant-poison');
    expect(latest).not.toBeNull();
    expect(latest!.llm.model).toBe('recovered-model');
    expect(existsSync(join(TEST_DIR, 'tenant-poison', `v${version}.json`))).toBe(true);
  });

  it('concurrent saves queued behind a failure still serialise with distinct versions', async () => {
    const store = new FileConfigStore(TEST_DIR);
    const unblock = blockLatestRename('tenant-queue');

    const first = store.saveVersion('tenant-queue', defaultTenantConfig('tenant-queue'));
    const secondConfig = defaultTenantConfig('tenant-queue');
    secondConfig.llm.model = 'queued-model';
    // Queued while the first is in flight; unblock before it runs is
    // impossible to time, so instead assert it settles (reject or
    // resolve) and a later save recovers with a fresh version.
    const second = store.saveVersion('tenant-queue', secondConfig);
    await expect(first).rejects.toThrow();
    await second.catch(() => undefined);
    unblock();

    const thirdConfig = defaultTenantConfig('tenant-queue');
    thirdConfig.llm.model = 'after-failure';
    const v3 = await store.saveVersion('tenant-queue', thirdConfig);
    const v4 = await store.saveVersion('tenant-queue', defaultTenantConfig('tenant-queue'));
    expect(v4).toBe(v3 + 1);
    const latest = await store.latestVersion('tenant-queue');
    expect(latest!.configVersion).toBe(v4);
  });

  it('settled lock entries are released (no retained closure per tenant)', async () => {
    const store = new FileConfigStore(TEST_DIR);
    await store.saveVersion('tenant-release', defaultTenantConfig('tenant-release'));
    const locks = (store as unknown as { versionLocks: Map<string, unknown> }).versionLocks;
    expect(locks.size).toBe(0);
  });
});
