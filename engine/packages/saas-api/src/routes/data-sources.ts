import { Router, Request, Response } from 'express';
import type { SqlDatabase, SubscriptionRepository } from '@conversation-engine/saas-core';
import { checkPlanLimit, refuseIfOverPlanLimit } from '../utils/plan-enforcement';
import { createLogger } from '@conversation-engine/logger';
import { adminOrOwner } from '../middleware/roles';
import { requireJsonObject, validationError, validateId } from '../middleware/validate';
import {
  DataSourceStore,
  encryptConnectionString,
  decryptConnectionString,
  publicDataSourceView,
  syncDataSource,
  assertPublicDbHost,
  normalizeDataSourceAllowlist,
  MAX_ALLOWLIST_TABLES,
} from '../services/db-connector';
import type { DataSourceAllowlistEntry } from '../services/db-connector';

const logger = createLogger('saas-api:data-sources');

/**
 * Tenant external-database connectors (admin API).
 *
 * Security rules enforced here, independent of the store implementation:
 *  - every route is tenant-scoped via req.tenantId (set by auth +
 *    tenantGuard in index.ts); a source belonging to another tenant is
 *    a 404, never a leak;
 *  - creating / deleting / testing / syncing / reading synced records
 *    requires owner or admin; listing uses the public (secret-free)
 *    view for any tenant member;
 *  - the raw connection string is validated (public host only),
 *    encrypted before storage, and never echoed, logged, or included
 *    in an error message. Errors from the external database are
 *    sanitized because driver errors routinely embed host/user/password.
 */

export const SUPPORTED_DIALECTS = ['postgres', 'mysql'] as const;
export type DataSourceDialect = (typeof SUPPORTED_DIALECTS)[number];

const MAX_NAME_LENGTH = 100;
const MAX_CONNECTION_STRING_LENGTH = 2048;
const MAX_ALLOWLIST_ENTRIES = MAX_ALLOWLIST_TABLES;
const DEFAULT_SYNC_INTERVAL_MINUTES = 60;
const MIN_SYNC_INTERVAL_MINUTES = 5;
const MAX_SYNC_INTERVAL_MINUTES = 7 * 24 * 60;
const DEFAULT_RECORDS_LIMIT = 50;
const MAX_RECORDS_LIMIT = 200;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function normalizeDialect(value: unknown): DataSourceDialect | null {
  if (typeof value !== 'string') return null;
  switch (value.trim().toLowerCase()) {
    case 'postgres':
    case 'postgresql':
    case 'pg':
      return 'postgres';
    case 'mysql':
    case 'mariadb':
      return 'mysql';
    default:
      return null;
  }
}

function dialectFromConnectionString(connectionString: string): DataSourceDialect | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(connectionString.trim());
  return match ? normalizeDialect(match[1]) : null;
}

/**
 * Strip anything that could be a credential out of an error message
 * before it reaches a response body or a log line. External DB driver
 * errors commonly contain the full connection string.
 */
export function sanitizeDataSourceError(err: unknown, fallback = 'Data source operation failed'): string {
  let message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!message) return fallback;
  message = message
    // scheme://user:pass@host/db  ->  scheme://[redacted]
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s'"]+/gi, '$1[redacted]')
    // password=... / pwd: ... / user=... style key-value pairs
    .replace(/\b(password|passwd|pwd|pass|secret|token|user|username|host|hostname|port|database|dbname)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    // bare user:pass@host fragments
    .replace(/[^\s/:@]+:[^\s/@]+@/g, '[redacted]@')
    .replace(/\s+/g, ' ')
    .trim();
  if (!message) return fallback;
  return message.length > 300 ? `${message.slice(0, 297)}...` : message;
}

const SECRET_KEY_RE = /(connection_?string|encrypted|password|passwd|secret|credential|private_?key)/i;
const CONNECTION_STRING_VALUE_RE = /^[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@/i;

/**
 * Defense in depth: recursively drop secret-looking keys (and values
 * that look like credentialed connection strings) from anything we
 * return, even if the store's public view regresses.
 */
export function stripSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripSecrets(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) continue;
      out[key] = stripSecrets(entry);
    }
    return out as T;
  }
  if (typeof value === 'string' && CONNECTION_STRING_VALUE_RE.test(value)) {
    return '[redacted]' as T;
  }
  return value;
}

function validateAllowlist(value: unknown): { error?: string; allowlist?: DataSourceAllowlistEntry[] } {
  // Accepted input shapes, normalized to the store's canonical
  // DataSourceAllowlistEntry[] ({ table, columns }; empty columns =
  // all columns):
  //   ["products", "orders"]                       table names
  //   [{ table: "products", columns: ["id"] }]     table + columns
  //   { tables: [...] }                            wrapped form
  const entries: unknown = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as any).tables)
      ? (value as any).tables
      : null;
  if (!entries || !(entries as unknown[]).length) {
    return { error: 'allowlist must be a non-empty list of tables to sync' };
  }
  const list = entries as unknown[];
  if (list.length > MAX_ALLOWLIST_ENTRIES) {
    return { error: `allowlist must contain at most ${MAX_ALLOWLIST_ENTRIES} tables` };
  }
  const allowlist: DataSourceAllowlistEntry[] = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      const table = entry.trim();
      if (!IDENTIFIER_RE.test(table)) {
        return { error: 'allowlist table names must be plain identifiers' };
      }
      allowlist.push({ table, columns: [] });
      continue;
    }
    if (entry && typeof entry === 'object') {
      const rawTable = (entry as any).table ?? (entry as any).tableName ?? (entry as any).name;
      const table = typeof rawTable === 'string' ? rawTable.trim() : '';
      if (!IDENTIFIER_RE.test(table)) {
        return { error: 'allowlist entries must name a table with a plain identifier' };
      }
      const rawColumns = (entry as any).columns;
      let columns: string[] = [];
      if (rawColumns !== undefined) {
        if (!Array.isArray(rawColumns) || rawColumns.some(
          (c) => typeof c !== 'string' || (c.trim() !== '*' && !IDENTIFIER_RE.test(c.trim())),
        )) {
          return { error: 'allowlist columns must be plain identifiers' };
        }
        // '*' (or an empty list) means all columns in the store.
        columns = rawColumns.map((c: string) => c.trim()).filter((c: string) => c !== '*');
        if (rawColumns.some((c: string) => c.trim() === '*')) columns = [];
      }
      allowlist.push({ table, columns });
      continue;
    }
    return { error: 'allowlist entries must be table names or { table, columns } objects' };
  }
  // Shared normalization: duplicate tables/columns merge, table/column
  // caps apply — the same bounds the store and sync enforce, so the API
  // refuses oversized shapes with a 400 instead of storing them.
  try {
    return { allowlist: normalizeDataSourceAllowlist(allowlist) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'allowlist is invalid' };
  }
}

export interface CreateDataSourceInput {
  name: string;
  dialect: DataSourceDialect;
  connectionString: string;
  allowlist: DataSourceAllowlistEntry[];
  syncIntervalMinutes: number;
}

/**
 * Validate a POST / body. Error messages never echo the connection
 * string (or any other submitted value).
 */
export function validateCreateDataSourceBody(body: unknown): {
  errors: { field: string; message: string }[];
  value?: CreateDataSourceInput;
} {
  const errors: { field: string; message: string }[] = [];
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, any>;

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) errors.push({ field: 'name', message: 'Required' });
  else if (name.length > MAX_NAME_LENGTH) {
    errors.push({ field: 'name', message: `Must be at most ${MAX_NAME_LENGTH} characters` });
  }

  const connectionString = typeof input.connectionString === 'string' ? input.connectionString.trim() : '';
  if (!connectionString) {
    errors.push({ field: 'connectionString', message: 'Required' });
  } else if (connectionString.length > MAX_CONNECTION_STRING_LENGTH || /\s/.test(connectionString)) {
    errors.push({ field: 'connectionString', message: 'Must be a valid connection string' });
  }

  let dialect = normalizeDialect(input.dialect);
  if (input.dialect !== undefined && input.dialect !== null && input.dialect !== '' && !dialect) {
    errors.push({ field: 'dialect', message: `Must be one of: ${SUPPORTED_DIALECTS.join(', ')}` });
  }
  if (connectionString) {
    const fromString = dialectFromConnectionString(connectionString);
    if (!fromString) {
      errors.push({ field: 'connectionString', message: 'Must start with postgres://, postgresql:// or mysql://' });
    } else if (dialect && dialect !== fromString) {
      errors.push({ field: 'dialect', message: 'Does not match the connection string scheme' });
    } else {
      dialect = fromString;
    }
  }
  if (!dialect && !errors.some((e) => e.field === 'dialect')) {
    errors.push({ field: 'dialect', message: `Must be one of: ${SUPPORTED_DIALECTS.join(', ')}` });
  }
  // MySQL has no bundled driver: accepting it would store a credential
  // for a source that can never sync. Refuse until it really works.
  if (dialect === 'mysql') {
    errors.push({
      field: 'dialect',
      message: 'MySQL is not supported yet — Postgres only for now',
    });
  }

  const { error: allowlistError, allowlist } = validateAllowlist(input.allowlist);
  if (allowlistError) errors.push({ field: 'allowlist', message: allowlistError });

  let syncIntervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES;
  if (input.syncIntervalMinutes !== undefined && input.syncIntervalMinutes !== null) {
    const parsed = Number(input.syncIntervalMinutes);
    // Sane floor so a tenant cannot hammer their (or our) database
    // every few seconds; the store also requires at least 1.
    if (!Number.isInteger(parsed)
      || parsed < MIN_SYNC_INTERVAL_MINUTES
      || parsed > MAX_SYNC_INTERVAL_MINUTES) {
      errors.push({
        field: 'syncIntervalMinutes',
        message: `Must be between ${MIN_SYNC_INTERVAL_MINUTES} and ${MAX_SYNC_INTERVAL_MINUTES}`,
      });
    } else {
      syncIntervalMinutes = parsed;
    }
  }

  if (errors.length || !dialect || !allowlist) return { errors };
  return { errors, value: { name, dialect, connectionString, allowlist, syncIntervalMinutes } };
}

export function parseRecordsLimit(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_RECORDS_LIMIT;
  return Math.min(Math.floor(parsed), MAX_RECORDS_LIMIT);
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** Secret-free view of a source row, tolerant of camel/snake casing. */
export function toPublicDataSource(source: any, viewFn?: (source: any) => unknown): Record<string, unknown> {
  if (viewFn) {
    try {
      const view = viewFn(source);
      if (view && typeof view === 'object') return stripSecrets(view) as Record<string, unknown>;
    } catch { /* fall through to the manual view */ }
  }
  const view = {
    id: source?.id,
    tenantId: source?.tenantId ?? source?.tenant_id,
    name: source?.name,
    dialect: source?.dialect,
    allowlist: parseMaybeJson(source?.allowlist ?? source?.allowlistJson ?? source?.allowlist_json ?? []),
    syncIntervalMinutes: source?.syncIntervalMinutes ?? source?.sync_interval_minutes ?? DEFAULT_SYNC_INTERVAL_MINUTES,
    lastSyncAt: source?.lastSyncAt ?? source?.last_sync_at ?? null,
    lastSyncStatus: source?.lastSyncStatus ?? source?.last_sync_status ?? null,
    lastSyncError: source?.lastSyncError ?? source?.last_sync_error
      ? sanitizeDataSourceError(source?.lastSyncError ?? source?.last_sync_error)
      : null,
    createdAt: source?.createdAt ?? source?.created_at ?? null,
    updatedAt: source?.updatedAt ?? source?.updated_at ?? null,
  };
  return stripSecrets(view);
}

function toPublicRecord(record: any): Record<string, unknown> {
  const fields = parseMaybeJson(record?.fields ?? record?.fieldsJson ?? record?.fields_json ?? {});
  return stripSecrets({
    id: record?.id,
    dataSourceId: record?.dataSourceId ?? record?.data_source_id ?? record?.sourceId ?? null,
    tableName: record?.tableName ?? record?.table_name ?? null,
    recordKey: record?.recordKey ?? record?.record_key ?? null,
    title: record?.title ?? null,
    fields: fields && typeof fields === 'object' ? fields : {},
    chunkText: typeof (record?.chunkText ?? record?.chunk_text) === 'string'
      ? String(record?.chunkText ?? record?.chunk_text).slice(0, 2000)
      : '',
    syncedAt: record?.syncedAt ?? record?.synced_at ?? null,
  });
}

function sourceTenantId(source: any): string | undefined {
  const tenantId = source?.tenantId ?? source?.tenant_id;
  return typeof tenantId === 'string' ? tenantId : undefined;
}

export function normalizeSyncResult(result: any): Record<string, unknown> {
  // Canonical shape is the connector's SyncResult:
  // { ok, status: 'success'|'error', tables: [{table,rowCount}],
  //   totalRecords, syncedAt, error? }
  const counts: Record<string, unknown> = {};
  if (result && typeof result === 'object') {
    for (const key of ['totalRecords', 'recordsSynced', 'synced', 'count', 'total', 'inserted', 'updated', 'deleted']) {
      if (typeof result[key] === 'number') counts[key] = result[key];
    }
    if (counts.recordsSynced === undefined) {
      const fallback = counts.totalRecords ?? counts.synced ?? counts.count ?? counts.total;
      if (typeof fallback === 'number') counts.recordsSynced = fallback;
    }
    if (Array.isArray(result.tables)) {
      counts.tables = result.tables
        .filter((t: any) => t && typeof t.table === 'string')
        .map((t: any) => ({ table: t.table, rowCount: Number(t.rowCount) || 0 }));
    }
    if (typeof result.syncedAt === 'string') counts.syncedAt = result.syncedAt;
    if (typeof result.code === 'string') counts.code = result.code;
  } else if (typeof result === 'number') {
    counts.recordsSynced = result;
    counts.totalRecords = result;
  }
  const failed = !!result && typeof result === 'object'
    && (result.ok === false || result.status === 'error' || !!result.error);
  return {
    ok: !failed,
    status: failed ? 'error' : (typeof result?.status === 'string' ? result.status : 'success'),
    ...counts,
    ...(failed ? { error: sanitizeDataSourceError(result.error, 'Sync failed') } : {}),
  };
}

export interface DataSourceRoutesOptions {
  /** Inject a store (tests); defaults to `new DataSourceStore(db)`. */
  store?: InstanceType<typeof DataSourceStore> | any;
  syncDataSourceFn?: typeof syncDataSource;
  encryptFn?: typeof encryptConnectionString;
  assertHostFn?: typeof assertPublicDbHost;
  publicViewFn?: typeof publicDataSourceView;
  testConnectionFn?: ((...args: any[]) => unknown) | null;
  /** Plan gate (dataSources limit); production passes it, unit mounts may omit. */
  subRepo?: SubscriptionRepository;
}

export function createDataSourceRoutes(db: SqlDatabase | any, options: DataSourceRoutesOptions = {}): Router {
  const router = Router();
  // Accept a store directly as `db` too, so tests/callers that already
  // built one do not need the options bag. Construction runs DDL
  // (ensureTables); if that fails the app must still boot — routes
  // then fail with a sanitized 500 instead of crashing startup.
  let store: any = options.store
    || (db && typeof db.listSources === 'function' ? db : null);
  if (!store) {
    try {
      store = new DataSourceStore(db);
    } catch (err) {
      logger.error(
        { error: sanitizeDataSourceError(err) },
        'Data source store unavailable — data-source routes will return 500',
      );
      const unavailable = () => { throw new Error('Data source store unavailable'); };
      store = {
        ensureTables: unavailable, createSource: unavailable,
        listSources: unavailable, getSource: unavailable,
        deleteSource: unavailable, listSyncedRecords: unavailable,
        setSyncStatus: unavailable,
      };
    }
  }
  const syncFn: any = options.syncDataSourceFn || syncDataSource;
  const encryptFn: any = options.encryptFn || encryptConnectionString;
  const assertHostFn: any = options.assertHostFn || assertPublicDbHost;
  const viewFn: any = options.publicViewFn || publicDataSourceView;
  // The connector has no dedicated testConnection export; the probe
  // below falls back to a bounded sync. Injection point kept for tests.
  const testConnectionFn: any = options.testConnectionFn || null;
  const subRepo = options.subRepo;
  const decryptFn: any = decryptConnectionString;

  // ensureTables is idempotent DDL (CREATE TABLE IF NOT EXISTS); run it
  // once, lazily, so local/SQLite deployments without the migration
  // runner still work. A failure is retried on the next request.
  let ensured: Promise<void> | null = null;
  const ensureTables = (): Promise<void> => {
    if (!ensured) {
      ensured = Promise.resolve()
        .then(() => (typeof store.ensureTables === 'function' ? store.ensureTables() : undefined))
        .then(() => undefined)
        .catch((err) => { ensured = null; throw err; });
    }
    return ensured;
  };

  const fail = (res: Response, status: number, error: string) => res.status(status).json({ error });

  const getOwnedSource = async (tenantId: string, id: string): Promise<any | null> => {
    const source = await store.getSource(tenantId, id);
    if (!source) return null;
    const owner = sourceTenantId(source);
    if (owner && owner !== tenantId) return null;
    return source;
  };

  const logFailure = (action: string, tenantId: string, err: unknown, sourceId?: string) => {
    // Sanitized message only — never the raw error object, which may
    // embed the tenant's connection string.
    logger.error(
      { action, tenantId, sourceId, error: sanitizeDataSourceError(err) },
      `Data source ${action} failed`,
    );
  };

  // GET / — list this tenant's sources (public view, no secrets).
  router.get('/', async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    try {
      await ensureTables();
      const result = await store.listSources(tenantId);
      const sources = Array.isArray(result) ? result : (result?.sources ?? result?.dataSources ?? []);
      const owned = sources.filter((s: any) => {
        const owner = sourceTenantId(s);
        return !owner || owner === tenantId;
      });
      res.json({ dataSources: owned.map((s: any) => toPublicDataSource(s, viewFn)), total: owned.length });
    } catch (err) {
      logFailure('list', tenantId, err);
      fail(res, 500, 'Failed to list data sources');
    }
  });

  // POST / — register a source. Owner/admin only; the connection
  // string is host-checked, encrypted, and never echoed back.
  router.post('/', adminOrOwner(), requireJsonObject, async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const { errors, value } = validateCreateDataSourceBody(req.body);
    if (errors.length || !value) return validationError(res, errors);

    // Plan gate: connected databases are a paid-plan feature with a
    // per-plan cap (free = 0). Checked before any credential is stored.
    try {
      await ensureTables();
      const existing = await store.listSources(tenantId);
      const current = (Array.isArray(existing) ? existing : existing?.sources ?? existing?.dataSources ?? [])
        .filter((src: any) => { const o = sourceTenantId(src); return !o || o === tenantId; }).length;
      if (refuseIfOverPlanLimit(res, subRepo, tenantId, 'dataSources', current)) return;
    } catch (err) {
      logFailure('create-plan-check', tenantId, err);
      return fail(res, 500, 'Failed to create data source');
    }

    try {
      await assertHostFn(value.connectionString);
    } catch (err) {
      return fail(res, 400, sanitizeDataSourceError(
        err, 'Connection string host is not allowed (public hosts only)',
      ));
    }

    try {
      await ensureTables();
      // Bind the ciphertext to this tenant (AES-GCM AAD, security41);
      // the store re-verifies the binding before persisting.
      const encryptedConnectionString = await encryptFn(value.connectionString, undefined, tenantId);
      const created = await store.createSource({
        tenantId,
        name: value.name,
        dialect: value.dialect,
        encryptedConnectionString,
        allowlist: value.allowlist,
        syncIntervalMinutes: value.syncIntervalMinutes,
      });
      let source = created && typeof created === 'object' ? created : null;
      const createdId = typeof created === 'string' ? created : source?.id;
      if ((!source || !source.name) && createdId) {
        source = await getOwnedSource(tenantId, String(createdId)).catch(() => null) || source;
      }
      const view = source
        ? toPublicDataSource(source, viewFn)
        : {
            id: createdId ?? null,
            tenantId,
            name: value.name,
            dialect: value.dialect,
            allowlist: value.allowlist,
            syncIntervalMinutes: value.syncIntervalMinutes,
            lastSyncAt: null,
            lastSyncStatus: null,
            lastSyncError: null,
          };
      res.status(201).json({ dataSource: stripSecrets(view) });
    } catch (err) {
      logFailure('create', tenantId, err);
      // Encryption fails closed without DATA_SOURCE_ENCRYPTION_KEY;
      // say so plainly (operator action) without any secret material.
      const message = err instanceof Error && /DATA_SOURCE_ENCRYPTION_KEY/.test(err.message)
        ? 'Data source encryption is not configured on the server (DATA_SOURCE_ENCRYPTION_KEY)'
        : 'Failed to create data source';
      fail(res, 500, message);
    }
  });

  // DELETE /:id — owner/admin only; synced records cascade in the DB.
  router.delete('/:id', adminOrOwner(), async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const idErr = validateId(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);
    try {
      await ensureTables();
      const source = await getOwnedSource(tenantId, req.params.id);
      if (!source) return fail(res, 404, 'Data source not found');
      const result = await store.deleteSource(tenantId, req.params.id);
      const deleted = result === undefined || result === null
        ? true
        : typeof result === 'boolean' ? result
          : typeof result === 'number' ? result > 0
            : result.deleted !== false && result.changes !== 0;
      if (!deleted) return fail(res, 404, 'Data source not found');
      res.json({ success: true, deleted: true, id: req.params.id });
    } catch (err) {
      logFailure('delete', tenantId, err, req.params.id);
      fail(res, 500, 'Failed to delete data source');
    }
  });

  // Sync/test are entitlement-gated too (a downgrade to free stops new
  // sync work), while list/delete/records stay open so owners can always
  // inspect and remove stored credentials.
  const refuseIfNotEntitled = (res: Response, tenantId: string): boolean => {
    const check = checkPlanLimit(subRepo, tenantId, 'dataSources', 0);
    if (check.allowed) return false;
    res.status(402).json({
      error: 'Plan limit reached for dataSources',
      code: 'PLAN_LIMIT_EXCEEDED',
      metric: 'dataSources',
      plan: check.plan,
      limit: check.limit,
      current: check.current,
      upgradeUrl: '/dashboard/billing',
      message: `Your ${check.plan} plan does not include connected databases. Upgrade your plan to sync records.`,
    });
    return true;
  };
  const syncHttpStatus = (normalized: Record<string, unknown>): number => {
    if (normalized.ok) return 200;
    if (normalized.code === 'SYNC_IN_PROGRESS' || normalized.code === 'SYNC_COOLDOWN') return 429;
    return 502;
  };

  // POST /:id/test — probe reachability/credentials. Always 200 with
  // { ok } for a probe outcome; 404/403 remain HTTP errors.
  router.post('/:id/test', adminOrOwner(), async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const idErr = validateId(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);
    try {
      await ensureTables();
      const source = await getOwnedSource(tenantId, req.params.id);
      if (!source) return fail(res, 404, 'Data source not found');
      if (refuseIfNotEntitled(res, tenantId)) return;

      // Re-check the host at probe time (DNS may have changed since
      // registration) whenever we can decrypt locally.
      const encrypted = source.encryptedConnectionString ?? source.encrypted_connection_string;
      if (typeof decryptFn === 'function' && encrypted) {
        const connectionString = await decryptFn(encrypted, undefined, tenantId);
        await assertHostFn(connectionString);
      }

      if (typeof testConnectionFn === 'function') {
        const result = testConnectionFn.length >= 2
          ? await testConnectionFn(store, source)
          : await testConnectionFn(source);
        const ok = result === undefined || result === true
          || (result && typeof result === 'object' && result.ok !== false && !result.error);
        return res.json({
          ok: !!ok,
          status: ok ? 'ok' : 'error',
          probe: 'testConnection',
          ...(ok ? {} : { error: sanitizeDataSourceError(result?.error, 'Connection test failed') }),
        });
      }

      // No dedicated probe in the connector: a bounded sync (1 row
      // per allowlisted table) is the reachability check. It also
      // records the outcome as the source's last sync status.
      const result = await syncFn(store, source, { limitPerTable: 1, dryRun: true, testOnly: true });
      const normalized = normalizeSyncResult(result);
      const status = syncHttpStatus(normalized);
      return res.status(status === 502 ? 200 : status).json({ ...normalized, probe: 'sync' });
    } catch (err) {
      logFailure('test', tenantId, err, req.params.id);
      return res.json({
        ok: false,
        status: 'error',
        error: sanitizeDataSourceError(err, 'Connection test failed'),
      });
    }
  });

  // POST /:id/sync — sync allowlisted tables now; returns counts+status.
  router.post('/:id/sync', adminOrOwner(), async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const idErr = validateId(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);
    try {
      await ensureTables();
      const source = await getOwnedSource(tenantId, req.params.id);
      if (!source) return fail(res, 404, 'Data source not found');
      if (refuseIfNotEntitled(res, tenantId)) return;
      const result = await syncFn(store, source, {});
      const normalized = normalizeSyncResult(result);
      const refreshed = await getOwnedSource(tenantId, req.params.id).catch(() => null);
      const body = {
        ...normalized,
        dataSource: refreshed ? toPublicDataSource(refreshed, viewFn) : toPublicDataSource(source, viewFn),
      };
      return res.status(syncHttpStatus(normalized)).json(body);
    } catch (err) {
      const message = sanitizeDataSourceError(err, 'Sync failed');
      logFailure('sync', tenantId, err, req.params.id);
      // Best effort: record the failure on the source row. The sync
      // implementation normally does this itself; a signature mismatch
      // here simply matches no row.
      try { await store.setSyncStatus?.(tenantId, req.params.id, 'error', message); } catch { /* best effort */ }
      return res.status(502).json({ ok: false, status: 'error', error: message });
    }
  });

  // GET /:id/records — tenant-scoped sample of synced records.
  router.get('/:id/records', adminOrOwner(), async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const idErr = validateId(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);
    const limit = parseRecordsLimit(req.query.limit);
    try {
      await ensureTables();
      const source = await getOwnedSource(tenantId, req.params.id);
      if (!source) return fail(res, 404, 'Data source not found');
      // dash1553: query this source's records scoped, at the store's
      // cap. The old tenant-wide newest-1000 fetch let another
      // source's newer records starve this one to an empty sample,
      // and `total` was counted after the sample slice, so a capped
      // sample read as the complete count. The tenant/source filter
      // below stays as defence in depth for injected stores.
      const SCAN_CAP = 1000;
      const result = await store.listSyncedRecords(tenantId, {
        dataSourceId: req.params.id,
        limit: SCAN_CAP,
      });
      const records = Array.isArray(result) ? result : (result?.records ?? []);
      const owned = records.filter((r: any) => {
        const owner = r?.tenantId ?? r?.tenant_id;
        const recordSourceId = r?.dataSourceId ?? r?.data_source_id;
        return (!owner || owner === tenantId) && recordSourceId === req.params.id;
      });
      const shown = owned.slice(0, limit);
      // A full scan window may hide older records of this source, so
      // the exact total is unknown then: total null + totalAtLeast,
      // never an invented exact count.
      const scanCapped = records.length >= SCAN_CAP;
      res.json({
        records: shown.map(toPublicRecord),
        total: scanCapped ? null : owned.length,
        totalAtLeast: owned.length,
        capped: scanCapped || owned.length > shown.length,
        scanCapped,
        limit,
      });
    } catch (err) {
      logFailure('records', tenantId, err, req.params.id);
      fail(res, 500, 'Failed to list synced records');
    }
  });

  return router;
}
