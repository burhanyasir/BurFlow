/**
 * Scan-time typed writes honour the per-tenant typed_plan_mode
 * override (2027-01-01) — closes the gap left by the Phase 4 prep
 * override slice: syncTypedRecordsFromTexts used to resolve env
 * only, so a tenant set to shadow via override scanned under
 * env-off got no typed plan/policy records.
 *
 * Precedence tenant value > env > default(off), same fail-safe
 * rules as readTypedPlanModeOverride: invalid/missing/boolean-only
 * never enables, other tenants' rows never apply, resolved off is
 * a strict no-op (extractor not run, nothing written).
 * Fixture data only, paisa 0.
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import type { SqlDatabase } from '../db/types';
import { getTypedRecords } from '../catalogue/typed-store';
import { syncTypedRecordsFromTexts } from '../catalogue/typed-extract-store';

const TENANT = 'fixture-tenant-scan-override';
const OTHER = 'fixture-tenant-scan-other';
const NOW = '2027-01-01T00:00:00.000Z';
const PRICING = [
  'Plan: Starter',
  'Monthly price: USD 29',
  'Annual price: USD 290/year (billed annually)',
  'Trial: 14 days',
  '',
  'Shipping policy: Free shipping Australia-wide.',
  '',
  'Booking: Book a demo',
  'Fields: name, contact, date, time',
].join('\n');
const SOURCES = [{ text: PRICING, sourceUrl: 'https://fixture.example/pricing' }];

function memoryDb(table: 'value' | 'pre031' | 'none' = 'value'): SqlDatabase {
  const raw = new DatabaseSync(':memory:');
  if (table !== 'none') {
    raw.exec(`CREATE TABLE tenant_feature_flag_overrides (
      tenant_id TEXT NOT NULL, flag_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      ${table === 'value' ? 'value TEXT,' : ''}
      updated_by TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, flag_key))`);
  }
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: () => void) => () => {
      raw.exec('BEGIN');
      try { fn(); raw.exec('COMMIT'); }
      catch (err) { raw.exec('ROLLBACK'); throw err; }
    },
  } as unknown as SqlDatabase;
}

function setOverride(db: SqlDatabase, tenantId: string,
  enabled: number, value: string | null) {
  db.prepare(`INSERT INTO tenant_feature_flag_overrides
    (tenant_id, flag_key, enabled, value, updated_at)
    VALUES (?, 'typed_plan_mode', ?, ?, ?)`)
    .run(tenantId, enabled, value, NOW);
}

function scan(db: SqlDatabase, tenantId: string,
  env: Record<string, string | undefined>) {
  return syncTypedRecordsFromTexts(db, tenantId, SOURCES,
    { currencyHint: 'USD', env });
}

const ENV_OFF = { BURFLOW_TYPED_PLAN_MODE: 'off' };
const ENV_SHADOW = { BURFLOW_TYPED_PLAN_MODE: 'shadow' };

describe('scan-time typed writes honour tenant override', () => {
  it('tenant shadow + env off writes typed records (the gap)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, 'shadow');
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('shadow');
    expect(r.modeSource).toBe('tenant');
    expect(r.written).toBeGreaterThan(0);
    expect(r.extracted).toBeGreaterThan(0);
    const kinds = getTypedRecords(db, TENANT).map((x) => x.kind);
    expect(kinds).toContain('plan');
    expect(kinds).toContain('policy');
  });

  it('tenant shadow + env unset writes (tenant > default)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, 'shadow');
    const r = scan(db, TENANT, {});
    expect(r.mode).toBe('shadow');
    expect(r.modeSource).toBe('tenant');
    expect(r.written).toBeGreaterThan(0);
  });

  it('tenant live + env off writes (scan writes same as shadow)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, 'live');
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('live');
    expect(r.modeSource).toBe('tenant');
    expect(r.written).toBeGreaterThan(0);
  });

  it('tenant off + env shadow writes nothing (tenant wins)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 0, 'off');
    const r = scan(db, TENANT, ENV_SHADOW);
    expect(r.mode).toBe('off');
    expect(r.modeSource).toBe('tenant');
    expect(r.written).toBe(0);
    expect(r.extracted).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('both off writes nothing; off result shape unchanged', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 0, 'off');
    const r = scan(db, TENANT, ENV_OFF);
    expect(r).toEqual({
      written: 0, records: 0, staleMarked: 0, conflicts: [],
      skipped: [], ownerReview: 0, extractConflicts: 0,
      mode: 'off', modeSource: 'tenant', extracted: 0,
    });
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('no override + env off/unset writes nothing (legacy default)', () => {
    const db = memoryDb();
    const envOff = scan(db, TENANT, ENV_OFF);
    expect(envOff.mode).toBe('off');
    expect(envOff.modeSource).toBe('env');
    expect(envOff.written).toBe(0);
    const unset = scan(db, TENANT, {});
    expect(unset.mode).toBe('off');
    expect(unset.modeSource).toBe('default');
    expect(unset.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('no override + env shadow still writes via env', () => {
    const db = memoryDb();
    const r = scan(db, TENANT, ENV_SHADOW);
    expect(r.mode).toBe('shadow');
    expect(r.modeSource).toBe('env');
    expect(r.written).toBeGreaterThan(0);
  });

  it('invalid tenant value falls back to env (shadow writes)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, 'banana');
    const r = scan(db, TENANT, ENV_SHADOW);
    expect(r.mode).toBe('shadow');
    expect(r.modeSource).toBe('env');
    expect(r.written).toBeGreaterThan(0);
  });

  it('invalid tenant value + env off never enables', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, 'banana');
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('off');
    expect(r.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it("other tenant's shadow never applies to this tenant", () => {
    const db = memoryDb();
    setOverride(db, OTHER, 1, 'shadow');
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('off');
    expect(r.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
    expect(getTypedRecords(db, OTHER)).toEqual([]);
  });

  it("other tenant's shadow does not override this tenant's off", () => {
    const db = memoryDb();
    setOverride(db, TENANT, 0, 'off');
    setOverride(db, OTHER, 1, 'shadow');
    const r = scan(db, TENANT, ENV_SHADOW);
    expect(r.mode).toBe('off');
    expect(r.modeSource).toBe('tenant');
    expect(r.written).toBe(0);
    // And the other tenant's own scan does write, for itself only.
    const other = scan(db, OTHER, ENV_OFF);
    expect(other.written).toBeGreaterThan(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
    expect(getTypedRecords(db, OTHER).length).toBeGreaterThan(0);
  });

  it('boolean-only row (enabled=1, value NULL) never enables', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 1, null);
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('off');
    expect(r.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('missing override table fail-safes to env, never throws', () => {
    const db = memoryDb('none');
    const off = scan(db, TENANT, ENV_OFF);
    expect(off.mode).toBe('off');
    expect(off.written).toBe(0);
    const shadow = scan(db, TENANT, ENV_SHADOW);
    expect(shadow.mode).toBe('shadow');
    expect(shadow.modeSource).toBe('env');
    expect(shadow.written).toBeGreaterThan(0);
  });

  it('pre-031 table (no value column) fail-safes to env', () => {
    const db = memoryDb('pre031');
    db.prepare(`INSERT INTO tenant_feature_flag_overrides
      (tenant_id, flag_key, enabled, updated_at)
      VALUES (?, 'typed_plan_mode', 1, ?)`).run(TENANT, NOW);
    const r = scan(db, TENANT, ENV_OFF);
    expect(r.mode).toBe('off');
    expect(r.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('explicit mode hook still bypasses tenant+env (unchanged)', () => {
    const db = memoryDb();
    setOverride(db, TENANT, 0, 'off');
    const shadow = syncTypedRecordsFromTexts(db, TENANT, SOURCES,
      { currencyHint: 'USD', mode: 'shadow', env: ENV_OFF });
    expect(shadow.modeSource).toBe('explicit');
    expect(shadow.written).toBeGreaterThan(0);

    const db2 = memoryDb();
    setOverride(db2, TENANT, 1, 'shadow');
    const off = syncTypedRecordsFromTexts(db2, TENANT, SOURCES,
      { currencyHint: 'USD', mode: 'off', env: ENV_SHADOW });
    expect(off.modeSource).toBe('explicit');
    expect(off.written).toBe(0);
    expect(getTypedRecords(db2, TENANT)).toEqual([]);
  });
});
