import Database from 'better-sqlite3';
import { randomBytes, createHash, timingSafeEqual } from 'crypto';
import { StoreHealth, configureSqliteWalConnection, startSqliteWalCheckpointing, SqliteWalCheckpointHandle } from '@conversation-engine/core-types';

export interface TenantRegistryEntry {
  tenantId: string;
  status: 'active' | 'deactivated';
  createdAt: string;
  deactivatedAt?: string;
  deactivationReason?: string;
}

export type TenantRegistryRole = 'admin' | 'operator' | 'service' | 'end-user';

/**
 * API-key permissions, mirroring saas-core (this package cannot import it):
 * read = GET surfaces, write = chat/data creation (implies read),
 * admin = pipeline admin/knowledge management (implies write).
 * Stored permissions win; legacy rows synced before permissions existed
 * keep role-implied access (admin role -> admin, others -> read+write,
 * which is exactly the chat access they always had — but no longer the
 * admin/knowledge access every key silently had).
 */
export type ApiKeyPermissionName = 'read' | 'write' | 'admin';

export function normalizeRegistryPermissions(value: unknown): ApiKeyPermissionName[] | null {
  const list = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value;
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: ApiKeyPermissionName[] = [];
  for (const entry of list) {
    if (entry !== 'read' && entry !== 'write' && entry !== 'admin') return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out.length > 0 ? out : null;
}

export function registryApiKeyCan(
  role: string | null | undefined,
  stored: unknown,
  needed: ApiKeyPermissionName,
): boolean {
  const perms = normalizeRegistryPermissions(stored)
    ?? (role === 'admin' ? ['read', 'write', 'admin'] as ApiKeyPermissionName[] : ['read', 'write'] as ApiKeyPermissionName[]);
  if (needed === 'read') return perms.length > 0;
  if (needed === 'write') return perms.includes('write') || perms.includes('admin');
  return perms.includes('admin');
}

export interface ApiKeyRecord {
  keyHash: string;
  keyPrefix: string;
  salt: string;
  tenantId: string;
  role: TenantRegistryRole;
  label?: string;
  createdAt: string;
  revokedAt?: string;
  /** ISO-8601 expiry; absent/null = no expiry (operator-seeded keys). */
  expiresAt?: string | null;
}

/**
 * Fail-closed API-key expiry for the pipeline registry (mirrors
 * saas-core isApiKeyExpired; this package cannot import saas-core).
 * Null/absent = no expiry. Expired or unparseable = dead.
 */
export function isRegistryApiKeyExpired(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  if (expiresAt === null || expiresAt === undefined) return false;
  const t = new Date(expiresAt).getTime();
  return !Number.isFinite(t) || t <= now;
}

function normalizeRegistryExpiry(expiresAt: string | null | undefined): string | null {
  if (expiresAt === null || expiresAt === undefined) return null;
  const t = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : NaN;
  if (!Number.isFinite(t)) throw new Error('Invalid expiresAt: must be a valid date/time');
  return new Date(t).toISOString();
}

export interface TenantRegistry {
  lookupTenant(tenantId: string): Promise<TenantRegistryEntry | null>;
  resolveApiKey(keyHash: string): Promise<string | null>;
  validateApiKey(rawKey: string): Promise<{ tenantId: string; role: TenantRegistryRole; permissions: ApiKeyPermissionName[] | null } | null>;
  health(): Promise<StoreHealth>;
}

export class SqliteTenantRegistry implements TenantRegistry {
  private db: Database.Database;
  private walCheckpoint: SqliteWalCheckpointHandle;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    // Ops 2053: shared WAL config (journal_size_limit, FK, sync/temp)
    // + periodic PASSIVE checkpoint; see core-types sqlite-connection.
    configureSqliteWalConnection(this.db);
    this.walCheckpoint = startSqliteWalCheckpointing(this.db);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenant_registry (
        tenant_id TEXT NOT NULL PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('active', 'deactivated')),
        created_at TEXT NOT NULL,
        deactivated_at TEXT,
        deactivation_reason TEXT
      );
      CREATE TABLE IF NOT EXISTS api_keys (
        key_hash TEXT NOT NULL PRIMARY KEY,
        key_prefix TEXT NOT NULL,
        salt TEXT NOT NULL,
        tenant_id TEXT NOT NULL REFERENCES tenant_registry(tenant_id),
        role TEXT NOT NULL DEFAULT 'end-user' CHECK (role IN ('admin', 'operator', 'service', 'end-user')),
        label TEXT,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        expires_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);
    `);
    // Add columns missing in databases created by earlier schema versions
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN role TEXT NOT NULL DEFAULT \'end-user\''); } catch {}
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN label TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN revoked_at TEXT'); } catch {}
    // Phase 1C: synced SaaS keys carry an expiry; without this column the
    // pipeline copy of an expiring key authenticated forever.
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN expires_at TEXT'); } catch {}
    // Revoke-sync: the SaaS key record id, so a delete/rotate on the SaaS
    // side can revoke exactly this pipeline copy (legacy rows synced
    // before this column are matched by key prefix instead).
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN saas_key_id TEXT'); } catch {}
    // API-key permissions synced from the SaaS side; NULL = legacy row
    // (role-implied access, see registryApiKeyCan).
    try { this.db.exec('ALTER TABLE api_keys ADD COLUMN permissions TEXT'); } catch {}
  }

  async lookupTenant(tenantId: string): Promise<TenantRegistryEntry | null> {
    const row = this.db.prepare(
      'SELECT tenant_id, status, created_at, deactivated_at, deactivation_reason FROM tenant_registry WHERE tenant_id = ?'
    ).get(tenantId) as any;
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      status: row.status,
      createdAt: row.created_at,
      deactivatedAt: row.deactivated_at ?? undefined,
      deactivationReason: row.deactivation_reason ?? undefined,
    };
  }

  async resolveApiKey(keyHash: string): Promise<string | null> {
    const row = this.db.prepare(
      `SELECT r.tenant_id, k.expires_at FROM api_keys k
       JOIN tenant_registry r ON k.tenant_id = r.tenant_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL AND r.status = 'active'`
    ).get(keyHash) as any;
    if (!row || isRegistryApiKeyExpired(row.expires_at)) return null;
    return row.tenant_id ?? null;
  }

  async validateApiKey(rawKey: string): Promise<{ tenantId: string; role: TenantRegistryRole; permissions: ApiKeyPermissionName[] | null } | null> {
    if (!rawKey || rawKey.length < 8) return null;
    const prefix = rawKey.substring(0, 8);
    const candidates = this.db.prepare(
      'SELECT key_hash, salt, tenant_id, role, expires_at, permissions FROM api_keys WHERE key_prefix = ? AND revoked_at IS NULL'
    ).all(prefix) as Array<{ key_hash: string; salt: string; tenant_id: string; role: string; expires_at: string | null; permissions: string | null }>;

    for (const candidate of candidates) {
      const computedHash = createHash('sha256').update(candidate.salt + rawKey).digest('hex');
      const hashBuf = Buffer.from(computedHash, 'hex');
      const candidateBuf = Buffer.from(candidate.key_hash, 'hex');
      if (hashBuf.length === candidateBuf.length && timingSafeEqual(hashBuf, candidateBuf)) {
        // Correct secret, dead key: expired/malformed expiry never
        // authenticates on the pipeline path either.
        if (isRegistryApiKeyExpired(candidate.expires_at)) return null;
        const tenant = this.db.prepare(
          'SELECT status FROM tenant_registry WHERE tenant_id = ?'
        ).get(candidate.tenant_id) as any;
        if (tenant && tenant.status === 'active') {
          return { tenantId: candidate.tenant_id, role: candidate.role as TenantRegistryRole, permissions: normalizeRegistryPermissions(candidate.permissions) };
        }
        return null;
      }
    }
    return null;
  }

  async health(): Promise<StoreHealth> {
    const start = Date.now();
    try {
      this.db.prepare('SELECT 1').get();
      return { status: 'healthy', latencyMs: Date.now() - start };
    } catch (err: any) {
      return { status: 'unavailable', latencyMs: Date.now() - start, error: err.message };
    }
  }

  close(): void {
    this.walCheckpoint.stop();
    this.db.close();
  }

  // Seed helpers for dev/test
  seedTenant(tenantId: string, status: 'active' | 'deactivated' = 'active'): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO tenant_registry (tenant_id, status, created_at)
      VALUES (?, ?, datetime('now'))
    `).run(tenantId, status);
  }

  seedApiKey(tenantId: string, rawKey: string, label?: string, role: TenantRegistryRole = 'end-user', expiresAt?: string | null, saasKeyId?: string | null, permissions?: ApiKeyPermissionName[] | null): { keyHash: string; salt: string } {
    // Throws on an unparseable expiry instead of seeding a key that
    // would never expire. Re-seeding the same key (sync/rotation) also
    // refreshes its expiry via INSERT OR REPLACE.
    const normalizedExpiry = normalizeRegistryExpiry(expiresAt);
    // Re-seeding the same secret (sync retry, expiry update) must replace
    // its previous row, not add a second one: each seed uses a fresh salt,
    // so INSERT OR REPLACE on key_hash never collided and a stale
    // no-expiry copy kept authenticating beside the expiring one. Match
    // prior rows by verifying the secret against each candidate salt —
    // never delete by prefix alone (a different key may share it).
    const prior = this.db.prepare(
      'SELECT key_hash, salt FROM api_keys WHERE tenant_id = ? AND key_prefix = ?'
    ).all(tenantId, rawKey.substring(0, 8)) as Array<{ key_hash: string; salt: string }>;
    for (const row of prior) {
      const priorHash = createHash('sha256').update(row.salt + rawKey).digest('hex');
      if (priorHash === row.key_hash) {
        this.db.prepare('DELETE FROM api_keys WHERE key_hash = ?').run(row.key_hash);
      }
    }
    // Rotation reuses the SaaS key record id with a new secret: any
    // prior pipeline row for that record is the superseded secret and
    // must not keep authenticating beside the new one.
    if (saasKeyId) {
      this.db.prepare('DELETE FROM api_keys WHERE tenant_id = ? AND saas_key_id = ?')
        .run(tenantId, saasKeyId);
    }
    const salt = randomBytes(16).toString('hex');
    const hash = createHash('sha256').update(salt + rawKey).digest('hex');
    const prefix = rawKey.substring(0, 8);
    this.db.prepare(`
      INSERT OR REPLACE INTO api_keys (key_hash, key_prefix, salt, tenant_id, role, label, created_at, expires_at, saas_key_id, permissions)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)
    `).run(hash, prefix, salt, tenantId, role, label ?? null, normalizedExpiry, saasKeyId ?? null,
      permissions ? JSON.stringify(permissions) : null);
    return { keyHash: hash, salt };
  }

  /**
   * Revoke a synced key (SaaS-side delete/rotate). The SaaS side no
   * longer holds the raw secret, so the key is identified by its
   * prefix (SaaS prefixes are 11 chars; this registry stores the
   * first 8) and, when known, the SaaS key record id. Matching on
   * both when an id is given means a rotate-revoke for the OLD prefix
   * cannot kill the newly synced secret under the same record id;
   * legacy rows without a record id fall back to prefix-only.
   * Returns how many rows were revoked.
   */
  revokeApiKey(tenantId: string, keyPrefix: string, saasKeyId?: string | null): number {
    const prefix = String(keyPrefix || '').substring(0, 8);
    if (!tenantId || prefix.length < 8) return 0;
    const now = new Date().toISOString();
    if (saasKeyId) {
      const exact = this.db.prepare(
        'UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND key_prefix = ? AND saas_key_id = ? AND revoked_at IS NULL'
      ).run(now, tenantId, prefix, saasKeyId);
      if (exact.changes > 0) return exact.changes;
      const legacy = this.db.prepare(
        'UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND key_prefix = ? AND saas_key_id IS NULL AND revoked_at IS NULL'
      ).run(now, tenantId, prefix);
      return legacy.changes;
    }
    const result = this.db.prepare(
      'UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND key_prefix = ? AND revoked_at IS NULL'
    ).run(now, tenantId, prefix);
    return result.changes;
  }
}
