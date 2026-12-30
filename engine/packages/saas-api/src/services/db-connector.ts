/**
 * Tenant database connector: sync an allowlisted slice of a tenant's own
 * Postgres/MySQL database into tenant-scoped local records, then answer
 * price/stock/availability questions ONLY from those synced records.
 *
 * Safety rules (do not weaken):
 * - Connection strings are stored AES-256-GCM encrypted
 *   (DATA_SOURCE_ENCRYPTION_KEY, base64 32 bytes or 64-char hex).
 *   Encryption fails closed when the key is missing/invalid, and secrets
 *   are never logged or included in errors / public views.
 * - Sync targets must be public hosts (SSRF guard from saas-core, incl.
 *   DNS answers) unless ALLOW_PRIVATE_DB_HOSTS=true (local dev only).
 * - Only SELECT statements against allowlisted tables ever run, with a
 *   LIMIT cap of 500 rows per table and a statement timeout. Postgres
 *   syncs additionally run inside a READ ONLY transaction.
 * - Every local query is tenant-scoped (tenant_id on every statement).
 * - Answers come only from synced fields, always carry an
 *   "as of <syncedAt>" freshness note, and stale data (>24h by default)
 *   is declined honestly instead of being presented as current.
 *
 * NOTE on the `pg` driver: it is a dependency of
 * @conversation-engine/saas-core and is hoisted to the workspace root,
 * so it is loaded with a dynamic import typed through a local interface
 * rather than adding a package.json dependency here. MySQL has no
 * bundled driver yet: sync validates everything, then fails with a
 * clear error unless a queryImpl is injected.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'crypto';
import { promises as dns } from 'dns';
import { isIP } from 'net';
import { isPrivateHostname, isPrivateIpAddress, type AsyncSqlDatabase } from '@conversation-engine/saas-core';

export type DbDialect = 'postgres' | 'mysql';

export interface DataSourceAllowlistEntry {
  table: string;
  /** Empty columns = all columns may be synced (SELECT * allowed). */
  columns: string[];
}

export interface DataSourceRecord {
  id: string;
  tenantId: string;
  name: string;
  dialect: DbDialect;
  /** Internal only — never return this to a client; use publicDataSourceView. */
  encryptedConnectionString: string;
  allowlist: DataSourceAllowlistEntry[];
  syncIntervalMinutes: number;
  lastSyncAt?: string;
  lastSyncStatus?: string;
  lastSyncError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SyncedRecord {
  id: string;
  tenantId: string;
  dataSourceId: string;
  tableName: string;
  recordKey: string;
  title: string;
  fields: Record<string, unknown>;
  chunkText: string;
  syncedAt: string;
}

export interface PublicDataSourceView extends Omit<DataSourceRecord, 'encryptedConnectionString'> {
  /** Masked host only (no user/password), e.g. "db.***.com"; null if undecryptable. */
  host: string | null;
  /** Masked database name; null if undecryptable. */
  database: string | null;
  connectionHint: string;
}

export const MAX_SYNC_ROWS_PER_TABLE = 500;
/** Allowlist shape caps: bound the work one sync can create before any query runs. */
export const MAX_ALLOWLIST_TABLES = 10;
export const MAX_ALLOWLIST_COLUMNS_PER_TABLE = 50;
export const MAX_ALLOWLIST_COLUMNS_TOTAL = 200;
/** Stored-size caps so one fat row cannot bloat records, chat parsing or memory. */
export const MAX_SYNC_FIELD_BYTES = 8 * 1024;
export const MAX_SYNC_RECORD_BYTES = 32 * 1024;
export const MAX_SYNC_TOTAL_BYTES = 16 * 1024 * 1024;
/** One sync request may hold the shared backend at most this long. */
export const DEFAULT_SYNC_DEADLINE_MS = 60_000;
/** Manual re-sync cooldown per source (dry-run probes exempt). */
export const DEFAULT_MIN_SYNC_INTERVAL_MS = 15_000;
export const MAX_CONCURRENT_SYNCS_PER_TENANT = 2;
export const MAX_CONCURRENT_SYNCS_GLOBAL = 4;
export const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_ANSWER_AGE_MS = 24 * 60 * 60 * 1000;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ---------------------------------------------------------------------------
// Encryption of connection strings at rest (AES-256-GCM)
// ---------------------------------------------------------------------------

function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw || !raw.trim()) {
    throw new Error(
      'DATA_SOURCE_ENCRYPTION_KEY is not set; refusing to store or read database connection strings without it',
    );
  }
  const value = raw.trim();
  let buf: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) buf = Buffer.from(value, 'hex');
  // base64 (standard or url-safe) of exactly 32 bytes
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    buf = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  }
  // All-zero is a known placeholder, not a secret (health reported
  // "configured" for it). Fail closed like any invalid key.
  if (buf && buf.length === 32 && buf.some((b) => b !== 0)) return buf;
  throw new Error(
    'DATA_SOURCE_ENCRYPTION_KEY is invalid; expected base64-encoded 32 bytes or a 64-character hex string',
  );
}

/**
 * Resolve the encryption key. `keyEnv`, when given, is the name of an
 * environment variable holding the key; a raw base64/hex key passed
 * directly is also accepted (tests). Defaults to
 * process.env.DATA_SOURCE_ENCRYPTION_KEY. Fails closed.
 */
function resolveKey(keyEnv?: string): Buffer {
  if (keyEnv) {
    const fromEnv = process.env[keyEnv];
    if (fromEnv) return parseEncryptionKey(fromEnv);
    // Not an env var name we can resolve — try it as raw key material,
    // which throws the clear invalid-key error if it is neither.
    return parseEncryptionKey(keyEnv);
  }
  return parseEncryptionKey(process.env.DATA_SOURCE_ENCRYPTION_KEY);
}

/**
 * Ops visibility for the encryption gate: 'configured' | 'missing' |
 * 'invalid', never the value. Boot/health use this so a missing or
 * mistyped key is visible immediately instead of only when a tenant
 * first tries a DB connector (which still fails closed per-request).
 * Note: there is no key versioning/rotation path — changing the key
 * orphans every stored connection string, so it must be set once and
 * backed up outside the host.
 */
export function encryptionKeyStatus(
  raw: string | undefined = process.env.DATA_SOURCE_ENCRYPTION_KEY,
): 'configured' | 'missing' | 'invalid' {
  if (!raw || !raw.trim()) return 'missing';
  try {
    parseEncryptionKey(raw);
    return 'configured';
  } catch {
    return 'invalid';
  }
}

/**
 * AAD binding a v2 ciphertext to its owning tenant (security41): a
 * ciphertext copied into another tenant's row (DB-write access or a
 * cross-tenant write bug) fails GCM authentication instead of
 * decrypting that tenant's database credentials under the wrong owner.
 */
function tenantAad(tenantId: string): Buffer {
  return Buffer.from(`burflow:data-source:v2:${tenantId}`, 'utf8');
}

/**
 * Encrypt a connection string.
 * With `tenantId`: format v2:<iv b64>:<tag b64>:<ciphertext b64>, the
 * tenant bound as AES-GCM AAD. Every production caller passes the
 * owning tenant. Without it: legacy v1 (no AAD), kept only so old
 * values remain readable by context-free tooling/tests — tenant-scoped
 * decrypt rejects v1, and no legitimate v1 rows can exist in prod
 * (encryption failed closed while the key was unset).
 */
export function encryptConnectionString(plain: string, keyEnv?: string, tenantId?: string): string {
  if (!plain) throw new Error('Connection string must not be empty');
  const key = resolveKey(keyEnv);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (tenantId) cipher.setAAD(tenantAad(tenantId));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [tenantId ? 'v2' : 'v1', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

export function decryptConnectionString(encrypted: string, keyEnv?: string, tenantId?: string): string {
  const key = resolveKey(keyEnv);
  const parts = (encrypted || '').split(':');
  // Tenant-scoped reads accept ONLY v2 bound to that tenant: a v1 value
  // here is either a downgrade or a swapped legacy ciphertext.
  // Context-free reads accept only v1: v2 without its tenant must fail.
  const expected = tenantId ? 'v2' : 'v1';
  if (parts.length !== 4 || parts[0] !== expected) {
    throw new Error('Stored connection string is not in a recognised encrypted format');
  }
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    if (tenantId) decipher.setAAD(tenantAad(tenantId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Never include key material or ciphertext details in the error.
    throw new Error('Could not decrypt stored connection string (wrong key or corrupted data)');
  }
}

// ---------------------------------------------------------------------------
// SSRF guard for database hosts
// ---------------------------------------------------------------------------

export type DbDnsLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: number } | string>>;

export interface AssertPublicDbHostOptions {
  /** Defaults to process.env.ALLOW_PRIVATE_DB_HOSTS === 'true'. Local dev only. */
  allowPrivateHosts?: boolean;
  lookupImpl?: DbDnsLookup;
  /**
   * Bound on DNS resolution (lat0953). Callers await this inside the
   * owner request (create/test data source) and inside syncDataSource
   * after the sync slot is taken and the sync deadline armed, so a
   * hung resolver latched the request and held the slot past every
   * downstream bound (pool connect 10s, statement 10s, sync 60s).
   * Timeout takes the existing resolution-failure path exactly
   * (public: fail closed; allowPrivate dev mode: unpinned fallback).
   * Resolution is read-only validation before any row is stored or
   * query issued, so a retry after timeout cannot double-apply.
   */
  dnsTimeoutMs?: number;
}

const defaultLookup: DbDnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true });

/** Default DNS bound, mirroring ssrf-guard DEFAULT_DNS_TIMEOUT_MS:
 *  generous for a cold resolver, far below the pool-connect bound. */
export const DEFAULT_DB_DNS_TIMEOUT_MS = 5_000;

async function lookupDbHostBounded(
  lookup: DbDnsLookup,
  hostname: string,
  dnsTimeoutMs?: number,
): Promise<Array<{ address: string; family: number } | string>> {
  const budgetMs = Number.isFinite(dnsTimeoutMs) && (dnsTimeoutMs as number) > 0
    ? Math.min(30_000, Math.max(10, dnsTimeoutMs as number))
    : DEFAULT_DB_DNS_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookup(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out')), budgetMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Parse a DB connection string and reject private/loopback/link-local
 * targets, including public names that resolve to private addresses.
 * Errors never echo the connection string.
 */
export interface ResolvedPublicDbHost {
  url: URL;
  /** Validated public addresses; pin the connection to these. */
  addresses: Array<{ address: string; family: number }>;
}

/**
 * Query parameters that override the connection target in libpq/pg
 * (host/hostaddr/port/service/options) or identity: the URL hostname
 * is what gets SSRF-checked, so a tenant string like
 * postgres://u:p@public.example/db?host=169.254.169.254 must never
 * reach the driver. Rejected outright, in every mode.
 */
const FORBIDDEN_CONNECTION_PARAMS = new Set([
  'host', 'hostaddr', 'port', 'service', 'options', 'user', 'password',
  'dbname', 'passfile', 'sslcert', 'sslkey', 'sslrootcert',
]);

export async function resolvePublicDbHost(
  connectionString: string,
  opts: AssertPublicDbHostOptions = {},
): Promise<ResolvedPublicDbHost> {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('Invalid database connection string');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:' && url.protocol !== 'mysql:') {
    throw new Error('Database connection string must use postgres://, postgresql:// or mysql://');
  }
  if (!url.hostname) throw new Error('Database connection string must include a host');
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_CONNECTION_PARAMS.has(key.toLowerCase())) {
      throw new Error(`Database connection string parameter "${key.toLowerCase()}" is not allowed`);
    }
  }

  const bare = url.hostname.replace(/^\[|\]$/g, '');
  const allowPrivate = opts.allowPrivateHosts ?? process.env.ALLOW_PRIVATE_DB_HOSTS === 'true';
  if (allowPrivate) {
    if (isIP(bare)) return { url, addresses: [{ address: bare, family: isIP(bare) }] };
    try {
      const answers = await lookupDbHostBounded(opts.lookupImpl || defaultLookup, bare, opts.dnsTimeoutMs);
      const normalized = answers.map((a) => typeof a === 'string'
        ? { address: a, family: isIP(a) || 4 } : a);
      if (normalized.length) return { url, addresses: normalized };
    } catch { /* fall through: unpinned dev-only path */ }
    return { url, addresses: [] };
  }

  if (isPrivateHostname(url.hostname)) {
    throw new Error('Database host is a private, loopback or local address, which is not allowed');
  }
  if (isIP(bare)) return { url, addresses: [{ address: bare, family: isIP(bare) }] };

  let answers: Array<{ address: string; family: number } | string>;
  try {
    answers = await lookupDbHostBounded(opts.lookupImpl || defaultLookup, bare, opts.dnsTimeoutMs);
  } catch {
    throw new Error('Could not resolve database host');
  }
  if (!answers.length) throw new Error('Could not resolve database host');
  const addresses = answers.map((a) => typeof a === 'string'
    ? { address: a, family: isIP(a) || 4 } : a);
  for (const { address } of addresses) {
    if (isPrivateIpAddress(address)) {
      throw new Error('Database host resolves to a private network address, which is not allowed');
    }
  }
  return { url, addresses };
}

export async function assertPublicDbHost(
  connectionString: string,
  opts: AssertPublicDbHostOptions = {},
): Promise<URL> {
  return (await resolvePublicDbHost(connectionString, opts)).url;
}

/**
 * Explicit pg Pool config pinned to a guard-validated address, so DNS
 * rebinding between assert and connect cannot swap in a private IP
 * (the driver otherwise re-resolves the hostname). TLS keeps the
 * original hostname as servername for certificate validation.
 */
export function pinnedPostgresPoolConfig(
  connectionString: string,
  addresses: Array<{ address: string; family: number }>,
): Record<string, unknown> {
  const url = new URL(connectionString);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const pinned = addresses[0]?.address || hostname;
  const sslmode = (url.searchParams.get('sslmode') || '').toLowerCase();
  const sslParam = (url.searchParams.get('ssl') || '').toLowerCase();
  const wantsSsl = ['require', 'verify-ca', 'verify-full', 'prefer'].includes(sslmode)
    || sslParam === 'true' || sslParam === '1';
  const config: Record<string, unknown> = {
    host: pinned,
    port: url.port ? Number(url.port) : 5432,
    user: decodeURIComponent(url.username || ''),
    password: decodeURIComponent(url.password || ''),
    database: decodeURIComponent(url.pathname.replace(/^\//, '')) || undefined,
  };
  if (wantsSsl) {
    config.ssl = {
      rejectUnauthorized: sslmode === 'verify-ca' || sslmode === 'verify-full',
      ...(isIP(hostname) ? {} : { servername: hostname }),
    };
  }
  const appName = url.searchParams.get('application_name');
  if (appName) config.application_name = appName.slice(0, 64);
  return config;
}

// ---------------------------------------------------------------------------
// SELECT-only query validation + sync query building
// ---------------------------------------------------------------------------

const FORBIDDEN_KEYWORDS = [
  'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'TRUNCATE',
  'GRANT', 'REVOKE', 'COPY', 'CALL', 'EXEC', 'EXECUTE', 'MERGE', 'REPLACE',
  'VACUUM', 'INTO', 'LOCK', 'HANDLER', 'LOAD', 'OUTFILE', 'DUMPFILE',
  'PRAGMA', 'ATTACH', 'DETACH', 'REINDEX', 'CLUSTER', 'SET', 'RESET',
  'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'DO', 'LISTEN', 'NOTIFY',
];

function normalizeTableName(name: string): string {
  const unquoted = name.replace(/^["'`[]|["'`\]]$/g, '');
  const parts = unquoted.split('.');
  return parts[parts.length - 1].replace(/^["'`[]|["'`\]]$/g, '').toLowerCase();
}

/**
 * Replace string literals with '' so keyword/table/column parsing can't
 * be fooled. Must mirror Postgres lexing: E'...' (and U&'...') treat
 * backslash as an escape, so E'\'' is a one-quote string and whatever
 * follows it is real SQL — a naive '...' stripper would swallow that
 * SQL into the literal and hide it from every check below. Tagged
 * dollar quotes ($tag$...$tag$) are strings too, not just $$...$$.
 */
function stripStringLiterals(sql: string): string {
  // Hand scanner, not the old alternation regex: distinct unclosed
  // dollar-quote tags ($t1$ $t2$ ...) made the regex rescan to
  // end-of-input hunting each closer — quadratic in query length
  // (security15). This scan is left-to-right like the regex, and every
  // character a literal-body/closer search examines is charged against
  // a budget a few times the input length (a well-formed query charges
  // at most its own length: literal spans are disjoint). Pathological
  // unclosed-literal floods blow the budget and fail closed instead of
  // pinning the event loop. An unclosed literal is left verbatim, as
  // the regex left it, so its contents stay visible to the checks.
  const n = sql.length;
  let budget = 4 * n + 1024;
  const charge = (chars: number): void => {
    budget -= chars;
    if (budget < 0) {
      throw new Error('Query is too complex to validate safely');
    }
  };
  const isIdentStart = (c: string | undefined): boolean =>
    c !== undefined && /[A-Za-z_]/.test(c);
  const isIdentChar = (c: string | undefined): boolean =>
    c !== undefined && /[A-Za-z0-9_]/.test(c);

  let out = '';
  let i = 0;
  while (i < n) {
    const ch = sql[i];
    // Prefixed string: E'...' / B'...' / X'...' / U&'...' at a word
    // boundary (the regex's \b), backslash escapes inside.
    let bodyStart = -1;
    let backslashEscapes = false;
    if (ch === "'") {
      bodyStart = i + 1;
    } else if (!isIdentChar(sql[i - 1])) {
      if (/[EeBbXx]/.test(ch) && sql[i + 1] === "'") {
        bodyStart = i + 2;
        backslashEscapes = true;
      } else if (/[Uu]/.test(ch) && sql[i + 1] === '&' && sql[i + 2] === "'") {
        bodyStart = i + 3;
        backslashEscapes = true;
      }
    }
    if (bodyStart !== -1) {
      let j = bodyStart;
      let closedAt = -1;
      while (j < n) {
        const c = sql[j];
        if (backslashEscapes && c === '\\') {
          j += 2;
          continue;
        }
        if (c === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          closedAt = j;
          break;
        }
        j++;
      }
      charge((closedAt === -1 ? n : closedAt) - bodyStart);
      if (closedAt === -1) {
        out += ch;
        i++;
        continue;
      }
      out += "''";
      i = closedAt + 1;
      continue;
    }
    if (ch === '$') {
      // Dollar quote opener: $$ or $tag$ (tag = identifier).
      let j = i + 1;
      if (isIdentStart(sql[j])) {
        j++;
        while (isIdentChar(sql[j])) j++;
      }
      if (sql[j] === '$' && (j === i + 1 || isIdentStart(sql[i + 1]))) {
        const opener = sql.slice(i, j + 1);
        const closerAt = sql.indexOf(opener, j + 1);
        charge((closerAt === -1 ? n : closerAt) - (j + 1));
        if (closerAt === -1) {
          out += ch;
          i++;
          continue;
        }
        out += "''";
        i = closerAt + opener.length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function referencedTables(scan: string): string[] {
  const tables: string[] = [];
  // CTE names are not real tables.
  const cteNames = new Set<string>();
  const cteRe = /(?:\bWITH\b|,)\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?\s*(?:\([^)]*\))?\s+AS\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = cteRe.exec(scan)) !== null) cteNames.add(m[1].toLowerCase());

  const ident = '["\'`\\[]?([A-Za-z_][A-Za-z0-9_]*(?:\\s*\\.\\s*["\'`\\[]?[A-Za-z_][A-Za-z0-9_]*["\'`\\]]?)?)["\'`\\]]?';
  const fromJoinRe = new RegExp(`\\b(?:FROM|JOIN)\\s+(?!\\()${ident}`, 'gi');
  const specialFrom = specialSyntaxFromPositions(scan);
  while ((m = fromJoinRe.exec(scan)) !== null) {
    // extract(year FROM created_at): that FROM introduces no table.
    if (specialFrom.has(m.index)) continue;
    const table = normalizeTableName(m[1].replace(/\s+/g, ''));
    if (!cteNames.has(table)) tables.push(table);
  }
  // Comma joins: FROM a, b WHERE ... — capture the extra identifiers.
  const fromClauseRe = /\bFROM\s+([\s\S]*?)(?=\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|\bUNION\b|\bJOIN\b|\bON\b|\)|$)/gi;
  while ((m = fromClauseRe.exec(scan)) !== null) {
    const clause = m[1];
    if (!clause.includes(',')) continue;
    // Only top-level commas (ignore commas inside subqueries/functions).
    let depth = 0;
    const segments: string[] = [];
    let current = '';
    for (const ch of clause) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { segments.push(current); current = ''; } else current += ch;
    }
    segments.push(current);
    for (const segment of segments.slice(1)) {
      const seg = segment.trim().match(/^["'`[]?([A-Za-z_][A-Za-z0-9_]*(?:\s*\.\s*["'`[]?[A-Za-z_][A-Za-z0-9_]*["'`\]]?)?)["'`\]]?/);
      if (seg) {
        const table = normalizeTableName(seg[1].replace(/\s+/g, ''));
        if (!cteNames.has(table)) tables.push(table);
      }
    }
  }
  return [...new Set(tables)];
}

/** Functions whose SQL syntax uses FROM without introducing a table. */
const SPECIAL_SYNTAX_FUNCTIONS = new Set(['extract', 'substring', 'trim', 'position', 'overlay']);

/** Indexes of FROM keywords inside extract()/substring()/trim() syntax. */
function specialSyntaxFromPositions(scan: string): Set<number> {
  const positions = new Set<number>();
  const stack: string[] = [];
  let pending = '';
  const tokenRe = /([A-Za-z_][A-Za-z0-9_]*)|(\()|(\))/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(scan)) !== null) {
    if (m[2]) {
      stack.push(pending);
      pending = '';
    } else if (m[3]) {
      stack.pop();
      pending = '';
    } else {
      const word = m[1].toLowerCase();
      if (word === 'from' && SPECIAL_SYNTAX_FUNCTIONS.has(stack[stack.length - 1] || '')) {
        positions.add(m.index);
      }
      pending = word;
    }
  }
  return positions;
}

// Column/function allowlist enforcement (security13). The allowlist's
// explicit columns used to restrict only SELECT *; any other column of
// an allowlisted table could be named directly, and any function
// (pg_read_file, pg_sleep, LOAD_FILE, query_to_xml, dblink, ...) could
// run. Only the generated sync query reaches this validator today, so
// strictness here costs nothing live and keeps the stated contract if a
// custom-query surface is ever exposed: unknown columns/functions are
// rejected, output aliases never whitelist a real column of the same
// name (alias references are honoured only in a top-level ORDER BY,
// where Postgres resolves the output name first), and whole-row
// references (SELECT p FROM products p) are rejected like any other
// non-allowlisted column.
const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'group', 'by', 'order', 'having', 'limit',
  'offset', 'union', 'intersect', 'except', 'all', 'distinct', 'as', 'on',
  'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'natural',
  'using', 'lateral', 'and', 'or', 'not', 'null', 'true', 'false',
  'unknown', 'is', 'isnull', 'notnull', 'in', 'like', 'ilike', 'similar',
  'escape', 'between', 'exists', 'any', 'some', 'case', 'when', 'then',
  'else', 'end', 'asc', 'desc', 'nulls', 'first', 'last', 'with',
  'recursive', 'over', 'partition', 'window', 'filter', 'within', 'rows',
  'range', 'groups', 'unbounded', 'preceding', 'following', 'current',
  'row', 'exclude', 'ties', 'no', 'others', 'fetch', 'next', 'only',
  'percent', 'for', 'share', 'nowait', 'skip', 'locked', 'interval',
  'both', 'leading', 'trailing', 'placing', 'collate', 'at', 'zone',
  'overlaps', 'array', 'cast', 'extract', 'substring', 'trim', 'position',
  'overlay',
]);

/** Safe scalar/aggregate functions; everything else is rejected. */
const ALLOWED_FUNCTIONS = new Set([
  'count', 'sum', 'avg', 'min', 'max', 'string_agg', 'array_agg',
  'bool_and', 'bool_or', 'every', 'coalesce', 'nullif', 'greatest',
  'least', 'ifnull', 'lower', 'upper', 'initcap', 'length', 'char_length',
  'character_length', 'octet_length', 'bit_length', 'ltrim', 'rtrim',
  'btrim', 'concat', 'concat_ws', 'left', 'right', 'replace', 'split_part',
  'strpos', 'substr', 'repeat', 'reverse', 'abs', 'ceil', 'ceiling',
  'floor', 'round', 'trunc', 'mod', 'power', 'sqrt', 'exp', 'ln', 'log',
  'sign', 'now', 'date_trunc', 'date_part', 'date_format', 'age', 'to_char',
  'to_number', 'year', 'month', 'day', 'hour', 'minute', 'second',
  'curdate', 'curtime', 'datediff', 'row_number', 'rank', 'dense_rank',
  'lag', 'lead', 'first_value', 'last_value', 'ntile', 'row',
]);

interface IdentToken {
  name: string;
  lower: string;
  quoted: boolean;
  start: number;
  end: number;
}

function identTokens(scan: string): IdentToken[] {
  const tokens: IdentToken[] = [];
  const re = /"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(scan)) !== null) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4];
    tokens.push({
      name,
      lower: name.toLowerCase(),
      quoted: m[4] === undefined,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return tokens;
}

/**
 * Enforce the column allowlist on every column reference and the
 * function allowlist on every call. `allowed` maps table -> entry,
 * `tables` are the referenced real tables (CTEs already excluded).
 */
function assertColumnsAndFunctionsAllowed(
  scan: string,
  allowed: Map<string, DataSourceAllowlistEntry>,
  tables: string[],
): void {
  if (/\bFOR\s+(?:UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b/i.test(scan)) {
    throw new Error('Locking reads (FOR UPDATE / FOR SHARE) are not allowed in a read-only query');
  }

  const tokens = identTokens(scan);
  const skipStarts = new Set<number>();
  // qualifier (table name or alias) -> table, or null for CTE/subquery
  // aliases whose output columns were already checked at their source.
  const qualifiers = new Map<string, string | null>();
  const definedAliases = new Set<string>();

  const skipTokenAt = (index: number) => {
    const tok = tokens.find((t) => t.start === index);
    if (tok) skipStarts.add(tok.start);
  };

  // CTE definitions: name and optional column list are definitions, and
  // the CTE name is a qualifier for its (already checked) output.
  const cteRe = /(?:\bWITH\b|,)\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?\s*(\([^)]*\))?\s+AS\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = cteRe.exec(scan)) !== null) {
    qualifiers.set(m[1].toLowerCase(), null);
    const nameAt = m.index + m[0].indexOf(m[1]);
    skipTokenAt(nameAt);
    if (m[2]) {
      const listAt = m.index + m[0].indexOf(m[2]);
      for (const tok of tokens) {
        if (tok.start > listAt && tok.start < listAt + m[2].length) skipStarts.add(tok.start);
      }
    }
  }

  // Table definitions (FROM/JOIN [schema.]table [[AS] alias], comma
  // joins, subquery aliases): definition occurrences are skipped, the
  // alias becomes a qualifier for that table.
  const tableDefRe = /\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?(?:(\()|["'`[]?([A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*["'`[]?([A-Za-z_][A-Za-z0-9_]*)["'`\]]?)?["'`\]]?)(?:\s+(?:AS\s+|(?!(?:WHERE|GROUP|ORDER|LIMIT|HAVING|UNION|INTERSECT|EXCEPT|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|NATURAL|ON|USING|FETCH|FOR|WINDOW|OFFSET)\b))["'`[]?([A-Za-z_][A-Za-z0-9_]*)["'`\]]?)?/gi;
  const specialFrom = specialSyntaxFromPositions(scan);
  const recordTableDef = (match: RegExpExecArray, tableName: string | null) => {
    const whole = match[0];
    for (const tok of tokens) {
      if (tok.start >= match.index && tok.start < match.index + whole.length) {
        // The alias is the last token of the match when it is not the
        // table itself and not a keyword that merely follows the table.
        skipStarts.add(tok.start);
      }
    }
    const alias = match[4];
    if (alias && !SQL_KEYWORDS.has(alias.toLowerCase())) {
      qualifiers.set(alias.toLowerCase(), tableName);
    }
    if (tableName) qualifiers.set(tableName, tableName);
  };
  while ((m = tableDefRe.exec(scan)) !== null) {
    if (specialFrom.has(m.index)) continue;
    if (m[1]) {
      // Subquery: alias sits after the closing paren, handled below by
      // the generic AS/implicit alias rules; nothing to record here.
      continue;
    }
    const table = normalizeTableName(m[3] || m[2]);
    // A following keyword (WHERE/JOIN/ON/...) is not an alias; the
    // regex may have consumed it, so un-skip it for normal checking
    // (keywords are skipped there anyway) and never register it.
    // A CTE shadowing an allowlisted table name must not un-restrict
    // qualified references to the real table inside the CTE body.
    recordTableDef(m, !allowed.has(table) && qualifiers.get(table) === null ? null : table);
  }
  // Comma-join definitions: FROM a, b [alias] — reuse the clause split.
  const fromClauseRe = /\bFROM\s+([\s\S]*?)(?=\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|\bUNION\b|\bJOIN\b|\bON\b|\)|$)/gi;
  while ((m = fromClauseRe.exec(scan)) !== null) {
    if (specialFrom.has(m.index)) continue;
    const clause = m[1];
    if (!clause.includes(',')) continue;
    const clauseStart = m.index + m[0].indexOf(clause);
    let depth = 0;
    let segmentStart = 0;
    const segments: Array<{ text: string; at: number }> = [];
    for (let i = 0; i < clause.length; i++) {
      const ch = clause[i];
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        segments.push({ text: clause.slice(segmentStart, i), at: clauseStart + segmentStart });
        segmentStart = i + 1;
      }
    }
    segments.push({ text: clause.slice(segmentStart), at: clauseStart + segmentStart });
    for (const segment of segments.slice(1)) {
      const seg = segment.text.match(/^\s*(?:["'`[]?([A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*["'`[]?([A-Za-z_][A-Za-z0-9_]*)["'`\]]?)?["'`\]]?)(?:\s+(?:AS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)["'`\]]?)?/);
      if (!seg) continue;
      const table = normalizeTableName(seg[2] || seg[1]);
      for (const tok of tokens) {
        if (tok.start >= segment.at && tok.start < segment.at + seg[0].length) skipStarts.add(tok.start);
      }
      qualifiers.set(table, !allowed.has(table) && qualifiers.get(table) === null ? null : table);
      if (seg[3] && !SQL_KEYWORDS.has(seg[3].toLowerCase())) {
        qualifiers.set(seg[3].toLowerCase(), table);
      }
    }
  }

  // First top-level FROM: output aliases are defined before it, table
  // aliases after it. Only output aliases may be referenced in ORDER BY.
  let firstFromAt = Number.POSITIVE_INFINITY;
  {
    let depth = 0;
    const re = /\(|\)|\bFROM\b/gi;
    let fm: RegExpExecArray | null;
    while ((fm = re.exec(scan)) !== null) {
      if (fm[0] === '(') depth++;
      else if (fm[0] === ')') depth--;
      else if (depth === 0 && !specialFrom.has(fm.index)) { firstFromAt = fm.index; break; }
    }
  }

  // AS aliases (output/table/subquery). CAST(x AS type) is a type name,
  // not an alias definition, and must not whitelist that name.
  const asAliasRe = /\bAS\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)["'`\]]?/gi;
  while ((m = asAliasRe.exec(scan)) !== null) {
    const aliasAt = m.index + m[0].indexOf(m[1]);
    skipTokenAt(aliasAt);
    const before = scan.slice(0, m.index);
    const castAt = before.toLowerCase().lastIndexOf('cast(');
    const insideCast = castAt >= 0
      && (before.slice(castAt).match(/\(/g) || []).length
        > (before.slice(castAt).match(/\)/g) || []).length;
    if (!insideCast && m.index < firstFromAt) definedAliases.add(m[1].toLowerCase());
  }

  // Top-level ORDER BY: output-alias references are honoured only after
  // it (Postgres resolves ORDER BY names to output columns first).
  let orderByAt = -1;
  {
    let depth = 0;
    const re = /\(|\)|\bORDER\s+BY\b/gi;
    let om: RegExpExecArray | null;
    while ((om = re.exec(scan)) !== null) {
      if (om[0] === '(') depth++;
      else if (om[0] === ')') depth--;
      else if (depth === 0) orderByAt = om.index;
    }
  }

  const restrictedTables = tables.filter((t) => (allowed.get(t)?.columns || []).length > 0);
  const allUnrestricted = restrictedTables.length === 0;
  const allowedColumns = new Set<string>();
  for (const t of restrictedTables) {
    for (const c of allowed.get(t)?.columns || []) allowedColumns.add(c.toLowerCase());
  }

  const prevNonSpace = (index: number) => {
    let i = index - 1;
    while (i >= 0 && /\s/.test(scan[i])) i--;
    return i;
  };
  const nextNonSpace = (index: number) => {
    let i = index;
    while (i < scan.length && /\s/.test(scan[i])) i++;
    return i;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (skipStarts.has(tok.start)) continue;
    const prevIdx = prevNonSpace(tok.start);
    const prevChar = prevIdx >= 0 ? scan[prevIdx] : '';
    const nextIdx = nextNonSpace(tok.end);
    const nextChar = nextIdx < scan.length ? scan[nextIdx] : '';
    const prevTok = i > 0 ? tokens[i - 1] : undefined;
    const prevWord = prevTok && prevNonSpace(tok.start) < prevTok.end + 1
      && scan.slice(prevTok.end, tok.start).trim() === ''
      ? prevTok.lower
      : '';

    // Function call: name must be allowlisted (keyword constructs such
    // as IN (...), EXISTS (...), CAST(...) are not functions here).
    if (nextChar === '(' && !SQL_KEYWORDS.has(tok.lower)) {
      if (!ALLOWED_FUNCTIONS.has(tok.lower)) {
        throw new Error(`Function "${tok.name}" is not allowed in a read-only query`);
      }
      continue;
    }
    if (!tok.quoted && SQL_KEYWORDS.has(tok.lower)) continue;
    // Qualifier of a qualified reference (p.id, public.products).
    if (nextChar === '.') continue;
    // Type name in a cast: price::numeric, price::pg_catalog.numeric.
    if (prevChar === ':' && scan[prevIdx - 1] === ':') continue;
    // extract(year FROM ...) date part; AT TIME ZONE.
    if (prevChar === '(' && prevTok && SPECIAL_SYNTAX_FUNCTIONS.has(prevTok.lower)) continue;
    if (tok.lower === 'time' && prevWord === 'at') continue;
    if (tok.lower === 'zone' && prevWord === 'time') continue;

    // Qualified column: qualifier.column.
    if (prevChar === '.') {
      const qualifier = prevTok?.lower || '';
      const table = qualifiers.get(qualifier);
      if (table) {
        const cols = allowed.get(table)?.columns || [];
        if (cols.length > 0 && !cols.some((c) => c.toLowerCase() === tok.lower)) {
          throw new Error(`Column "${tok.name}" is not in the allowlist for table "${table}"`);
        }
      }
      // CTE/subquery output or schema-qualified table name: the source
      // was checked where it was defined / by the table allowlist.
      continue;
    }

    // Implicit alias definition: <column|expr> alias, FROM t alias,
    // (subquery) alias, 'literal' alias. The definition occurrence is
    // skipped; later references still go through the checks below.
    const prevIsExprEnd = prevChar === ')' || prevChar === "'"
      || (prevTok !== undefined && prevWord !== '' && !SQL_KEYWORDS.has(prevTok.lower));
    if (prevIsExprEnd && prevWord !== 'as') {
      const after = tokens[i + 1];
      const followedByClause = nextChar === ',' || nextChar === ')' || nextIdx >= scan.length
        || (after !== undefined && SQL_KEYWORDS.has(after.lower));
      // Juxtaposition is valid SQL only as an alias definition.
      if (followedByClause) {
        if (tok.start < firstFromAt) definedAliases.add(tok.lower);
        continue;
      }
    }

    // Output-alias reference in a top-level ORDER BY.
    if (orderByAt >= 0 && tok.start > orderByAt && definedAliases.has(tok.lower)) continue;

    if (allUnrestricted) continue;
    if (!allowedColumns.has(tok.lower)) {
      throw new Error(`Column "${tok.name}" is not in the allowlist for this data source`);
    }
  }
}

/**
 * Validate a user/tenant-supplied query as a single read-only SELECT
 * against allowlisted tables. Returns normalized SQL with a LIMIT cap
 * (max 500) appended/capped. Throws with a clear reason otherwise.
 */
export function validateSelectQuery(sql: string, allowlist: DataSourceAllowlistEntry[]): string {
  if (!sql || !sql.trim()) throw new Error('Query must not be empty');
  let normalized = sql.trim();
  if (normalized.endsWith(';')) normalized = normalized.slice(0, -1).trimEnd();
  if (!normalized) throw new Error('Query must not be empty');
  if (normalized.includes(';')) throw new Error('Only a single statement is allowed');
  if (/--|\/\*|\*\//.test(normalized) || /(^|\s)#/.test(normalized)) {
    throw new Error('SQL comments are not allowed');
  }

  const scan = stripStringLiterals(normalized);

  if (!/^\s*(SELECT\b|WITH\b)/i.test(scan)) {
    throw new Error('Only SELECT queries are allowed');
  }
  if (/^\s*WITH\b/i.test(scan) && !/\bSELECT\b/i.test(scan)) {
    throw new Error('Only SELECT queries are allowed');
  }
  for (const keyword of FORBIDDEN_KEYWORDS) {
    if (new RegExp(`\\b${keyword}\\b`, 'i').test(scan)) {
      throw new Error(`Keyword ${keyword} is not allowed in a read-only query`);
    }
  }

  const allowed = new Map<string, DataSourceAllowlistEntry>();
  for (const entry of allowlist || []) allowed.set(normalizeTableName(entry.table), entry);

  const tables = referencedTables(scan);
  if (tables.length === 0) {
    throw new Error('Query must read from an allowlisted table');
  }
  for (const table of tables) {
    if (!allowed.has(table)) {
      throw new Error(`Table "${table}" is not in the allowlist for this data source`);
    }
  }

  // SELECT * (or table.*) only when every referenced table allows all columns.
  const hasStar = /(?:^|,|\bSELECT\b|\bDISTINCT\b)\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?\*(?=\s*(?:,|\bFROM\b|$))/i.test(scan);
  if (hasStar) {
    const restricted = tables.some((t) => (allowed.get(t)?.columns || []).length > 0);
    if (restricted) {
      throw new Error('SELECT * is not allowed when the allowlist restricts columns; list columns explicitly');
    }
  }

  assertColumnsAndFunctionsAllowed(scan, allowed, tables);

  if (/\bFETCH\s+(?:FIRST|NEXT)\b/i.test(scan)) {
    throw new Error('FETCH FIRST is not supported; use LIMIT');
  }
  const limitMatch = scan.match(/\bLIMIT\s+([^\s,;]+)(?:\s*,\s*([^\s;]+))?/i);
  if (!limitMatch) {
    return `${normalized} LIMIT ${MAX_SYNC_ROWS_PER_TABLE}`;
  }
  // LIMIT n  |  LIMIT offset, count (MySQL)
  const countRaw = limitMatch[2] !== undefined ? limitMatch[2] : limitMatch[1];
  if (!/^\d+$/.test(countRaw) || (limitMatch[2] !== undefined && !/^\d+$/.test(limitMatch[1]))) {
    throw new Error('LIMIT must be a plain number');
  }
  const count = Number(countRaw);
  if (count > MAX_SYNC_ROWS_PER_TABLE) {
    const capped = limitMatch[2] !== undefined
      ? `LIMIT ${limitMatch[1]}, ${MAX_SYNC_ROWS_PER_TABLE}`
      : `LIMIT ${MAX_SYNC_ROWS_PER_TABLE}`;
    return normalized.replace(/\bLIMIT\s+[^\s,;]+(?:\s*,\s*[^\s;]+)?/i, capped);
  }
  return normalized;
}

export function assertValidIdentifier(identifier: string, kind: 'table' | 'column'): void {
  if (!IDENTIFIER_RE.test(identifier || '')) {
    throw new Error(`Invalid ${kind} name: must match /^[A-Za-z_][A-Za-z0-9_]*$/`);
  }
}

/** Build the per-table sync SELECT with quoted, validated identifiers. */
export function buildSyncQuery(
  dialect: DbDialect,
  table: string,
  columns: string[],
  limit: number = MAX_SYNC_ROWS_PER_TABLE,
): string {
  if (dialect !== 'postgres' && dialect !== 'mysql') {
    throw new Error(`Unsupported dialect: ${String(dialect)}`);
  }
  assertValidIdentifier(table, 'table');
  const cols = columns || [];
  for (const column of cols) assertValidIdentifier(column, 'column');
  const quote = dialect === 'mysql' ? '`' : '"';
  const capped = Math.max(1, Math.min(MAX_SYNC_ROWS_PER_TABLE, Math.floor(limit) || MAX_SYNC_ROWS_PER_TABLE));
  const selectList = cols.length ? cols.map((c) => `${quote}${c}${quote}`).join(', ') : '*';
  return `SELECT ${selectList} FROM ${quote}${table}${quote} LIMIT ${capped}`;
}

// ---------------------------------------------------------------------------
// Local store (tenant_data_sources / tenant_synced_records)
// ---------------------------------------------------------------------------

export interface SqlStatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlDbLike {
  prepare(sql: string): SqlStatementLike;
  exec(sql: string): unknown;
}

export interface CreateDataSourceInput {
  id?: string;
  tenantId: string;
  name: string;
  dialect: DbDialect;
  /** Plain connection string — encrypted before storage. */
  connectionString?: string;
  /** Pre-encrypted, tenant-bound connection string (v2:...); binding re-verified before storage. */
  encryptedConnectionString?: string;
  allowlist: DataSourceAllowlistEntry[];
  syncIntervalMinutes?: number;
  /** Env var name / raw key override, see encryptConnectionString. */
  keyEnv?: string;
}

/**
 * Validate + normalize an allowlist: duplicate tables/columns are merged
 * (case-insensitively; an empty column list = all columns wins) and the
 * shape is capped, so a tenant cannot multiply sync work by repeating
 * the same fat table or listing unbounded columns.
 */
export function normalizeDataSourceAllowlist(
  allowlist: DataSourceAllowlistEntry[],
): DataSourceAllowlistEntry[] {
  if (!Array.isArray(allowlist) || allowlist.length === 0) {
    throw new Error('Allowlist must contain at least one table');
  }
  const byTable = new Map<string, DataSourceAllowlistEntry>();
  for (const entry of allowlist) {
    assertValidIdentifier(entry?.table, 'table');
    const columns = entry.columns || [];
    for (const column of columns) assertValidIdentifier(column, 'column');
    const key = entry.table.toLowerCase();
    const existing = byTable.get(key);
    if (!existing) {
      const seen = new Set<string>();
      const deduped = columns.filter((c) => {
        const k = c.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      byTable.set(key, { table: entry.table, columns: deduped });
      continue;
    }
    if (existing.columns.length === 0 || columns.length === 0) {
      existing.columns = [];
      continue;
    }
    const seen = new Set(existing.columns.map((c) => c.toLowerCase()));
    for (const column of columns) {
      if (!seen.has(column.toLowerCase())) {
        seen.add(column.toLowerCase());
        existing.columns.push(column);
      }
    }
  }
  const normalized = [...byTable.values()];
  if (normalized.length > MAX_ALLOWLIST_TABLES) {
    throw new Error(`Allowlist must contain at most ${MAX_ALLOWLIST_TABLES} tables`);
  }
  let totalColumns = 0;
  for (const entry of normalized) {
    if (entry.columns.length > MAX_ALLOWLIST_COLUMNS_PER_TABLE) {
      throw new Error(
        `Allowlist table "${entry.table}" must contain at most ${MAX_ALLOWLIST_COLUMNS_PER_TABLE} columns`,
      );
    }
    totalColumns += entry.columns.length;
  }
  if (totalColumns > MAX_ALLOWLIST_COLUMNS_TOTAL) {
    throw new Error(`Allowlist must contain at most ${MAX_ALLOWLIST_COLUMNS_TOTAL} columns in total`);
  }
  return normalized;
}

function validateAllowlist(allowlist: DataSourceAllowlistEntry[]): DataSourceAllowlistEntry[] {
  return normalizeDataSourceAllowlist(allowlist);
}

const TRUNCATED_MARKER = '…[truncated]';

function truncateToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  // Slice by code units first (cheap upper bound), then trim to bytes.
  let out = text.slice(0, maxBytes);
  while (Buffer.byteLength(out, 'utf8') > maxBytes - TRUNCATED_MARKER.length) {
    out = out.slice(0, Math.floor(out.length * 0.9));
  }
  return out + TRUNCATED_MARKER;
}

function sanitizeFieldValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  // Binary/blob columns (bytea etc.) JSON-expand massively and are never
  // quotable to visitors — omit instead of storing them.
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary value omitted]';
  if (typeof value === 'string') return truncateToBytes(value, MAX_SYNC_FIELD_BYTES);
  if (typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      if (json === undefined) return undefined;
      if (Buffer.byteLength(json, 'utf8') > MAX_SYNC_FIELD_BYTES) {
        return truncateToBytes(json, MAX_SYNC_FIELD_BYTES);
      }
      return JSON.parse(json);
    } catch { return truncateToBytes(String(value), MAX_SYNC_FIELD_BYTES); }
  }
  return value;
}

/** Drop largest non-key fields until the stored record fits the byte cap. */
function capRecordFields(fields: Record<string, unknown>): Record<string, unknown> {
  const size = () => Buffer.byteLength(JSON.stringify(fields), 'utf8');
  if (size() <= MAX_SYNC_RECORD_BYTES) return fields;
  const keep = new Set(['id', 'sku', 'code', 'slug', 'name', 'title', 'price', 'stock']);
  const bySize = Object.entries(fields)
    .filter(([k]) => !keep.has(k.toLowerCase()))
    .sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length);
  for (const [key] of bySize) {
    if (size() <= MAX_SYNC_RECORD_BYTES) break;
    delete fields[key];
  }
  // Still too large (huge key/name fields): truncate remaining strings.
  for (const key of Object.keys(fields)) {
    if (size() <= MAX_SYNC_RECORD_BYTES) break;
    if (typeof fields[key] === 'string') {
      fields[key] = truncateToBytes(fields[key] as string, 1024);
    }
  }
  return fields;
}

function pickFields(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  // SELECT * (empty columns) can return arbitrarily many columns; store
  // at most the per-table column cap so records stay bounded.
  const keys = (columns.length ? columns.filter((c) => c in row) : Object.keys(row))
    .slice(0, MAX_ALLOWLIST_COLUMNS_PER_TABLE);
  for (const key of keys) {
    const value = sanitizeFieldValue(row[key]);
    if (value !== undefined) fields[key] = value;
  }
  return capRecordFields(fields);
}

function recordKeyFor(fields: Record<string, unknown>): string {
  for (const key of ['id', 'sku', 'code', 'slug', 'name', 'title']) {
    const value = fields[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
  }
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
}

function titleFor(fields: Record<string, unknown>, recordKey: string): string {
  for (const key of ['name', 'title', 'product_name', 'label']) {
    const value = fields[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value !== undefined && value !== null && String(value).trim()) return String(value);
  }
  return truncateToBytes(recordKey, 512);
}

function chunkTextFor(table: string, title: string, fields: Record<string, unknown>): string {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  return truncateToBytes(
    `${table}: ${title}${parts.length ? `. ${parts.join('; ')}` : ''}`,
    MAX_SYNC_FIELD_BYTES,
  );
}

export class DataSourceStore {
  constructor(private db: SqlDbLike) {
    this.ensureTables();
  }

  /** Idempotent DDL; safe alongside the migration that creates the same tables. */
  ensureTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenant_data_sources (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        dialect TEXT NOT NULL,
        encrypted_connection_string TEXT NOT NULL,
        allowlist_json TEXT NOT NULL DEFAULT '[]',
        sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
        last_sync_at TEXT,
        last_sync_status TEXT,
        last_sync_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tenant_data_sources_tenant
        ON tenant_data_sources (tenant_id);
      CREATE TABLE IF NOT EXISTS tenant_synced_records (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        data_source_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        record_key TEXT NOT NULL,
        title TEXT NOT NULL,
        fields_json TEXT NOT NULL DEFAULT '{}',
        chunk_text TEXT NOT NULL DEFAULT '',
        synced_at TEXT NOT NULL,
        UNIQUE (tenant_id, data_source_id, table_name, record_key)
      );
      CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_tenant
        ON tenant_synced_records (tenant_id, synced_at);
      CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_source
        ON tenant_synced_records (tenant_id, data_source_id);
    `);
  }

  createSource(input: CreateDataSourceInput): DataSourceRecord {
    if (!input.tenantId) throw new Error('tenantId is required');
    if (!input.name?.trim()) throw new Error('name is required');
    if (input.dialect !== 'postgres' && input.dialect !== 'mysql') {
      throw new Error(`Unsupported dialect: ${String(input.dialect)}`);
    }
    const allowlist = validateAllowlist(input.allowlist);
    let encrypted = input.encryptedConnectionString;
    if (!encrypted) {
      if (!input.connectionString) throw new Error('connectionString is required');
      encrypted = encryptConnectionString(input.connectionString, input.keyEnv, input.tenantId);
    } else {
      // Pre-encrypted values (route path) must already be bound to this
      // tenant; refuse legacy v1 / another tenant's ciphertext at write
      // time instead of storing a row that can never legitimately sync.
      decryptConnectionString(encrypted, input.keyEnv, input.tenantId);
    }
    const syncIntervalMinutes = input.syncIntervalMinutes ?? 60;
    if (!Number.isFinite(syncIntervalMinutes) || syncIntervalMinutes < 1) {
      throw new Error('syncIntervalMinutes must be at least 1');
    }
    const now = new Date().toISOString();
    const id = input.id || randomUUID();
    this.db.prepare(
      `INSERT INTO tenant_data_sources
         (id, tenant_id, name, dialect, encrypted_connection_string, allowlist_json,
          sync_interval_minutes, last_sync_at, last_sync_status, last_sync_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    ).run(id, input.tenantId, input.name.trim(), input.dialect, encrypted,
      JSON.stringify(allowlist), Math.floor(syncIntervalMinutes), now, now);
    return this.getSource(input.tenantId, id)!;
  }

  /** Full internal records (includes encrypted string). Map through publicDataSourceView before returning to clients. */
  listSources(tenantId: string): DataSourceRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM tenant_data_sources WHERE tenant_id = ? ORDER BY created_at ASC',
    ).all(tenantId) as Record<string, unknown>[];
    return rows.map((row) => this.mapSourceRow(row));
  }

  getSource(tenantId: string, id: string): DataSourceRecord | null {
    const row = this.db.prepare(
      'SELECT * FROM tenant_data_sources WHERE tenant_id = ? AND id = ?',
    ).get(tenantId, id) as Record<string, unknown> | undefined;
    return row ? this.mapSourceRow(row) : null;
  }

  deleteSource(tenantId: string, id: string): boolean {
    const existing = this.getSource(tenantId, id);
    if (!existing) return false;
    this.db.prepare(
      'DELETE FROM tenant_synced_records WHERE tenant_id = ? AND data_source_id = ?',
    ).run(tenantId, id);
    this.db.prepare(
      'DELETE FROM tenant_data_sources WHERE tenant_id = ? AND id = ?',
    ).run(tenantId, id);
    return true;
  }

  upsertSyncedRecords(
    tenantId: string,
    sourceId: string,
    table: string,
    rows: Array<Record<string, unknown>>,
    columns: string[] = [],
    opts: { now?: Date | string; syncedAt?: string } = {},
  ): SyncedRecord[] {
    if (!tenantId || !sourceId) throw new Error('tenantId and sourceId are required');
    assertValidIdentifier(table, 'table');
    for (const column of columns || []) assertValidIdentifier(column, 'column');
    // Cross-tenant guard: a source id owned by another tenant can never
    // receive records under this tenant.
    const owner = this.db.prepare(
      'SELECT tenant_id FROM tenant_data_sources WHERE id = ?',
    ).get(sourceId) as { tenant_id: string } | undefined;
    if (owner && owner.tenant_id !== tenantId) {
      throw new Error('Data source does not belong to this tenant');
    }
    const syncedAt = opts.syncedAt
      || (opts.now instanceof Date ? opts.now.toISOString() : opts.now)
      || new Date().toISOString();
    const capped = (rows || []).slice(0, MAX_SYNC_ROWS_PER_TABLE);
    const records: SyncedRecord[] = [];
    const stmt = this.db.prepare(
      `INSERT INTO tenant_synced_records
         (id, tenant_id, data_source_id, table_name, record_key, title, fields_json, chunk_text, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, data_source_id, table_name, record_key) DO UPDATE SET
         title = excluded.title,
         fields_json = excluded.fields_json,
         chunk_text = excluded.chunk_text,
         synced_at = excluded.synced_at`,
    );
    for (const row of capped) {
      const fields = pickFields(row || {}, columns || []);
      const recordKey = recordKeyFor(fields);
      const title = titleFor(fields, recordKey);
      const chunkText = chunkTextFor(table, title, fields);
      const id = `dsr_${createHash('sha256')
        .update(`${tenantId}\n${sourceId}\n${table}\n${recordKey}`)
        .digest('hex').slice(0, 40)}`;
      stmt.run(id, tenantId, sourceId, table, recordKey, title,
        JSON.stringify(fields), chunkText, syncedAt);
      records.push({
        id, tenantId, dataSourceId: sourceId, tableName: table,
        recordKey, title, fields, chunkText, syncedAt,
      });
    }
    return records;
  }

  /** Shared SQL/params for the sync and async-pool synced-record reads. */
  private syncedRecordsQuery(
    tenantId: string,
    limitOrOpts: number | { limit?: number; dataSourceId?: string },
  ): { sql: string; params: unknown[] } {
    const opts = typeof limitOrOpts === 'number' ? { limit: limitOrOpts } : limitOrOpts || {};
    const capped = Math.max(1, Math.min(1000, Math.floor(opts.limit || MAX_SYNC_ROWS_PER_TABLE)));
    return opts.dataSourceId
      ? {
        sql: `SELECT * FROM tenant_synced_records WHERE tenant_id = ? AND data_source_id = ?
         ORDER BY synced_at DESC, title ASC LIMIT ?`,
        params: [tenantId, opts.dataSourceId, capped],
      }
      : {
        sql: `SELECT * FROM tenant_synced_records WHERE tenant_id = ?
         ORDER BY synced_at DESC, title ASC LIMIT ?`,
        params: [tenantId, capped],
      };
  }

  private mapSyncedRecordRow(row: Record<string, unknown>): SyncedRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      dataSourceId: String(row.data_source_id),
      tableName: String(row.table_name),
      recordKey: String(row.record_key),
      title: String(row.title),
      fields: safeJsonParse<Record<string, unknown>>(row.fields_json, {}),
      chunkText: String(row.chunk_text || ''),
      syncedAt: String(row.synced_at),
    };
  }

  listSyncedRecords(
    tenantId: string,
    limitOrOpts: number | { limit?: number; dataSourceId?: string } = MAX_SYNC_ROWS_PER_TABLE,
  ): SyncedRecord[] {
    const { sql, params } = this.syncedRecordsQuery(tenantId, limitOrOpts);
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((row) => this.mapSyncedRecordRow(row));
  }

  /**
   * Async-pool twin of listSyncedRecords (lat1953): same SQL, params,
   * order and row mapping, off the sync bridge. The chat route runs
   * this on every price/stock/availability ask; on the bridge one
   * dropped Neon connection froze every concurrent visitor
   * (Atomics.wait watchdog + worker respawn). Bounded like the
   * knowledge relevance prefilter — a wedged read falls through to
   * the normal answer pipeline instead of holding the turn.
   */
  async listSyncedRecordsAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    limitOrOpts: number | { limit?: number; dataSourceId?: string } = MAX_SYNC_ROWS_PER_TABLE,
  ): Promise<SyncedRecord[]> {
    const { sql, params } = this.syncedRecordsQuery(tenantId, limitOrOpts);
    const rows = await asyncDb.query(sql, params, { timeoutMs: 700 }) as Record<string, unknown>[];
    return rows.map((row) => this.mapSyncedRecordRow(row));
  }

  /**
   * Record sync outcome. Accepts (tenantId, id, status, error?, syncedAt?)
   * or (tenantId, id, status, { error, lastSyncAt, now }).
   * lastSyncAt is set on success (or when explicitly provided).
   */
  setSyncStatus(
    tenantId: string,
    id: string,
    status: string,
    errorOrOpts?: string | null | { error?: string | null; lastSyncAt?: string; now?: Date | string },
    syncedAtArg?: string,
  ): DataSourceRecord | null {
    const existing = this.getSource(tenantId, id);
    if (!existing) return null;
    let error: string | null = null;
    let lastSyncAt: string | undefined;
    if (typeof errorOrOpts === 'string' || errorOrOpts === null) {
      error = errorOrOpts ?? null;
      lastSyncAt = syncedAtArg;
    } else if (errorOrOpts) {
      error = errorOrOpts.error ?? null;
      lastSyncAt = errorOrOpts.lastSyncAt
        || (errorOrOpts.now instanceof Date ? errorOrOpts.now.toISOString() : errorOrOpts.now);
    }
    if (!lastSyncAt && (status === 'success' || status === 'ok')) {
      lastSyncAt = new Date().toISOString();
    }
    const cleanError = error ? sanitizeErrorMessage(error).slice(0, 500) : null;
    this.db.prepare(
      `UPDATE tenant_data_sources
         SET last_sync_status = ?, last_sync_error = ?,
             last_sync_at = COALESCE(?, last_sync_at), updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
    ).run(status, cleanError, lastSyncAt ?? null, new Date().toISOString(), tenantId, id);
    return this.getSource(tenantId, id);
  }

  private mapSourceRow(row: Record<string, unknown>): DataSourceRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      dialect: String(row.dialect) as DbDialect,
      encryptedConnectionString: String(row.encrypted_connection_string),
      allowlist: safeJsonParse<DataSourceAllowlistEntry[]>(row.allowlist_json, []),
      syncIntervalMinutes: Number(row.sync_interval_minutes ?? 60),
      lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : undefined,
      lastSyncStatus: row.last_sync_status ? String(row.last_sync_status) : undefined,
      lastSyncError: row.last_sync_error ? String(row.last_sync_error) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}

function safeJsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// Public view + error sanitisation
// ---------------------------------------------------------------------------

function maskHost(host: string): string {
  const labels = host.split('.');
  if (labels.length >= 3) return `${labels[0]}.***.${labels[labels.length - 1]}`;
  if (labels.length === 2) return `${labels[0].slice(0, 2)}***.${labels[1]}`;
  return `${host.slice(0, 2)}***`;
}

function maskName(name: string): string {
  if (name.length <= 2) return `${name.slice(0, 1)}***`;
  return `${name.slice(0, 2)}***${name.slice(-1)}`;
}

/** Client-safe view: no encrypted string, no credentials, host/db masked. */
export function publicDataSourceView(
  source: DataSourceRecord,
  opts: { keyEnv?: string } = {},
): PublicDataSourceView {
  const { encryptedConnectionString, ...rest } = source;
  let host: string | null = null;
  let database: string | null = null;
  try {
    const url = new URL(decryptConnectionString(encryptedConnectionString, opts.keyEnv, source.tenantId));
    host = url.hostname ? maskHost(url.hostname) : null;
    const dbName = decodeURIComponent(url.pathname.replace(/^\//, ''));
    database = dbName ? maskName(dbName) : null;
  } catch {
    host = null;
    database = null;
  }
  const scheme = source.dialect === 'mysql' ? 'mysql' : 'postgres';
  return {
    ...rest,
    host,
    database,
    connectionHint: `${scheme}://***@${host || '***'}/${database || '***'}`,
  };
}

/** Strip anything that looks like a connection string / credentials from an error. */
export function sanitizeErrorMessage(message: string, secrets: string[] = []): string {
  let clean = String(message || 'Unknown error');
  for (const secret of secrets) {
    if (!secret) continue;
    if (secret.length >= 4) {
      clean = clean.split(secret).join('[redacted]');
    } else {
      // Short secrets: redact only as a standalone token, otherwise a
      // 1-char password would mangle ordinary words ("private" -> "[redacted]rivate").
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      clean = clean.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'g'), '[redacted]');
    }
  }
  clean = clean
    .replace(/\b(?:postgres(?:ql)?|mysql):\/\/[^\s'"]+/gi, '[redacted connection string]')
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, '//[redacted]@')
    .replace(/\bpassword\s*=\s*[^\s;]+/gi, 'password=[redacted]');
  return clean;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export interface DbQueryContext {
  dialect: DbDialect;
  table: string;
  statementTimeoutMs: number;
  rowCap: number;
}

/**
 * Injected query runner (tests, MySQL driver, ...). Receives the decrypted
 * connection string and the validated SELECT; must return row objects
 * (or a pg-style { rows }).
 */
export type DbQueryImpl = (
  connectionString: string,
  sql: string,
  context: DbQueryContext,
) => Promise<Array<Record<string, unknown>> | { rows: Array<Record<string, unknown>> }>;

export interface SyncDataSourceOptions {
  queryImpl?: DbQueryImpl;
  now?: Date | string;
  allowPrivateHosts?: boolean;
  lookupImpl?: DbDnsLookup;
  limitPerTable?: number;
  /** Alias for limitPerTable. */
  limit?: number;
  /** Probe only: validate + query (LIMIT 1 default), no upsert, no status write. */
  dryRun?: boolean;
  testOnly?: boolean;
  statementTimeoutMs?: number;
  keyEnv?: string;
  /** Overall wall-clock budget for the whole sync (default 60s). */
  deadlineMs?: number;
  /** Total raw bytes accepted across all tables (default 16 MiB). */
  maxSyncBytes?: number;
  /** Per-source manual re-sync cooldown; 0 disables (tests). Dry runs exempt. */
  minSyncIntervalMs?: number;
}

export interface SyncResult {
  ok: boolean;
  status: 'success' | 'error';
  tenantId: string;
  dataSourceId: string;
  tables: Array<{ table: string; rowCount: number }>;
  totalRecords: number;
  syncedAt: string;
  error?: string;
  /** Machine-readable refusal: SYNC_IN_PROGRESS | SYNC_COOLDOWN | SYNC_DEADLINE | SYNC_TOO_LARGE. */
  code?: string;
}

/**
 * In-process sync admission control. One source syncs at a time, a tenant
 * runs at most MAX_CONCURRENT_SYNCS_PER_TENANT, and the shared backend
 * runs at most MAX_CONCURRENT_SYNCS_GLOBAL — extra requests are refused
 * immediately (429 at the route) instead of queueing unbounded work.
 * Single-instance deployment (Render) makes in-process state sufficient;
 * the deadline/byte caps bound each admitted sync regardless.
 */
const inFlightSyncs = new Map<string, string>(); // sourceKey -> tenantId
const lastSyncStartedAt = new Map<string, number>();

class SyncRefusedError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

function acquireSyncSlot(tenantId: string, sourceId: string, minIntervalMs: number, dryRun: boolean): string {
  const key = `${tenantId}:${sourceId}`;
  if (inFlightSyncs.has(key)) {
    throw new SyncRefusedError('SYNC_IN_PROGRESS', 'A sync for this data source is already running');
  }
  const tenantRunning = [...inFlightSyncs.values()].filter((t) => t === tenantId).length;
  if (tenantRunning >= MAX_CONCURRENT_SYNCS_PER_TENANT || inFlightSyncs.size >= MAX_CONCURRENT_SYNCS_GLOBAL) {
    throw new SyncRefusedError('SYNC_IN_PROGRESS', 'Too many syncs are already running; try again shortly');
  }
  if (!dryRun && minIntervalMs > 0) {
    const last = lastSyncStartedAt.get(key);
    if (last !== undefined && Date.now() - last < minIntervalMs) {
      throw new SyncRefusedError(
        'SYNC_COOLDOWN',
        'This data source was synced moments ago; wait a few seconds before syncing again',
      );
    }
  }
  inFlightSyncs.set(key, tenantId);
  if (!dryRun) {
    lastSyncStartedAt.set(key, Date.now());
    if (lastSyncStartedAt.size > 1000) {
      const cutoff = Date.now() - Math.max(minIntervalMs, DEFAULT_MIN_SYNC_INTERVAL_MS);
      for (const [k, at] of lastSyncStartedAt) if (at < cutoff) lastSyncStartedAt.delete(k);
    }
  }
  return key;
}

function approxRowBytes(row: Record<string, unknown>): number {
  let bytes = 0;
  for (const value of Object.values(row || {})) {
    if (typeof value === 'string') bytes += Buffer.byteLength(value, 'utf8');
    else if (Buffer.isBuffer(value) || value instanceof Uint8Array) bytes += value.byteLength;
    else if (value && typeof value === 'object') {
      try { bytes += Buffer.byteLength(JSON.stringify(value), 'utf8'); } catch { bytes += 64; }
    } else bytes += 16;
    if (bytes > MAX_SYNC_TOTAL_BYTES) break;
  }
  return bytes;
}

interface PgClientLike {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  release(): void;
}
interface PgPoolLike {
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}
interface PgModuleLike {
  Pool?: new (config: Record<string, unknown>) => PgPoolLike;
  default?: { Pool?: new (config: Record<string, unknown>) => PgPoolLike };
}

async function defaultPostgresQuery(
  connectionString: string,
  sql: string,
  context: DbQueryContext,
  addresses: Array<{ address: string; family: number }> = [],
): Promise<Array<Record<string, unknown>>> {
  // Dynamic import via a non-literal specifier: `pg` is provided (hoisted)
  // by @conversation-engine/saas-core, not declared by saas-api, so its
  // types are described by the local PgModuleLike interface above.
  const specifier: string = 'pg';
  const mod = (await import(specifier)) as PgModuleLike;
  const Pool = mod.Pool || mod.default?.Pool;
  if (!Pool) throw new Error('Postgres driver (pg) is not available');
  const pool = new Pool({
    ...pinnedPostgresPoolConfig(connectionString, addresses),
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.statementTimeoutMs + 5_000,
    application_name: 'burflow-db-connector',
  });
  let client: PgClientLike | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    try {
      const result = await client.query(sql);
      return result.rows || [];
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
    }
  } finally {
    client?.release();
    await pool.end().catch(() => undefined);
  }
}

/**
 * Sync every allowlisted table of a data source into local records.
 * Never throws for sync failures: returns { ok: false, error } with a
 * sanitized error and records the status on the source.
 */
export async function syncDataSource(
  store: DataSourceStore,
  source: DataSourceRecord,
  opts: SyncDataSourceOptions = {},
): Promise<SyncResult> {
  const syncedAt = opts.now instanceof Date
    ? opts.now.toISOString()
    : opts.now || new Date().toISOString();
  const dryRun = !!(opts.dryRun || opts.testOnly);
  const limitPerTable = Math.max(
    1,
    Math.min(
      MAX_SYNC_ROWS_PER_TABLE,
      Math.floor(opts.limitPerTable || opts.limit || (dryRun ? 1 : MAX_SYNC_ROWS_PER_TABLE)),
    ),
  );
  const statementTimeoutMs = opts.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  const deadlineMs = Math.max(1, opts.deadlineMs ?? DEFAULT_SYNC_DEADLINE_MS);
  const maxSyncBytes = Math.max(1, opts.maxSyncBytes ?? MAX_SYNC_TOTAL_BYTES);
  const deadlineAt = Date.now() + deadlineMs;
  let plainConnectionString = '';
  let slotKey: string | null = null;

  try {
    slotKey = acquireSyncSlot(
      source.tenantId, source.id, opts.minSyncIntervalMs ?? DEFAULT_MIN_SYNC_INTERVAL_MS, dryRun,
    );
    const allowlist = validateAllowlist(source.allowlist);
    plainConnectionString = decryptConnectionString(source.encryptedConnectionString, opts.keyEnv, source.tenantId);
    const { url, addresses } = await resolvePublicDbHost(plainConnectionString, {
      allowPrivateHosts: opts.allowPrivateHosts,
      lookupImpl: opts.lookupImpl,
    });
    const schemeDialect: DbDialect = url.protocol === 'mysql:' ? 'mysql' : 'postgres';
    if (schemeDialect !== source.dialect) {
      throw new Error(`Connection string scheme does not match dialect "${source.dialect}"`);
    }

    // Build + validate every query before running any of them.
    const planned = allowlist.map((entry) => {
      const sql = buildSyncQuery(source.dialect, entry.table, entry.columns, limitPerTable);
      return { entry, sql: validateSelectQuery(sql, allowlist) };
    });

    if (source.dialect === 'mysql' && !opts.queryImpl) {
      throw new Error('MySQL connections are not supported yet — please connect a Postgres database');
    }
    const queryImpl: DbQueryImpl = opts.queryImpl
      || ((cs, sql, context) => defaultPostgresQuery(cs, sql, context, addresses));

    const tables: Array<{ table: string; rowCount: number }> = [];
    let totalRecords = 0;
    let totalBytes = 0;
    for (const { entry, sql } of planned) {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        throw new SyncRefusedError('SYNC_DEADLINE', 'Sync exceeded its time deadline and was stopped');
      }
      // Race the query against the remaining budget so a hung driver
      // cannot hold the request (and its slot) past the deadline; the
      // per-statement timeout passed down is capped the same way.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        queryImpl(plainConnectionString, sql, {
          dialect: source.dialect,
          table: entry.table,
          statementTimeoutMs: Math.min(statementTimeoutMs, remainingMs),
          rowCap: limitPerTable,
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new SyncRefusedError('SYNC_DEADLINE', 'Sync timed out at its deadline and was stopped')),
            remainingMs,
          );
        }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      const rows = (Array.isArray(result) ? result : result.rows || [])
        .slice(0, limitPerTable);
      for (const row of rows) totalBytes += approxRowBytes(row);
      if (totalBytes > maxSyncBytes) {
        throw new SyncRefusedError(
          'SYNC_TOO_LARGE',
          'Synced data exceeds the size limit for one sync; connect fewer tables/columns or smaller records',
        );
      }
      if (dryRun) {
        tables.push({ table: entry.table, rowCount: rows.length });
        totalRecords += rows.length;
        continue;
      }
      const records = store.upsertSyncedRecords(
        source.tenantId, source.id, entry.table, rows, entry.columns, { syncedAt },
      );
      tables.push({ table: entry.table, rowCount: records.length });
      totalRecords += records.length;
    }

    // Freshness is stamped at completion (records keep the sync-start
    // stamp, which is the conservative bound for quoting).
    const completedAt = opts.now ? syncedAt : new Date().toISOString();
    if (!dryRun) {
      store.setSyncStatus(source.tenantId, source.id, 'success', { error: null, lastSyncAt: completedAt });
    }
    return {
      ok: true, status: 'success', tenantId: source.tenantId,
      dataSourceId: source.id, tables, totalRecords, syncedAt: completedAt,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    let password = '';
    try { password = plainConnectionString ? new URL(plainConnectionString).password : ''; } catch { /* ignore */ }
    const error = sanitizeErrorMessage(raw, [plainConnectionString, password]).slice(0, 500);
    // Admission refusals (already running / cooldown) must not clobber
    // the status of the sync that is legitimately in flight.
    const refused = err instanceof SyncRefusedError
      && (err.code === 'SYNC_IN_PROGRESS' || err.code === 'SYNC_COOLDOWN');
    if (!dryRun && !refused) {
      try {
        store.setSyncStatus(source.tenantId, source.id, 'error', { error });
      } catch { /* status write must not mask the sync error */ }
    }
    return {
      ok: false, status: 'error', tenantId: source.tenantId,
      dataSourceId: source.id, tables: [], totalRecords: 0, syncedAt, error,
      ...(err instanceof SyncRefusedError ? { code: err.code } : {}),
    };
  } finally {
    if (slotKey) inFlightSyncs.delete(slotKey);
  }
}

// ---------------------------------------------------------------------------
// Grounded answering from synced records
// ---------------------------------------------------------------------------

const PRICE_RE = /\b(price|cost|how much|rate|charges?|fee)\b/i;
const STOCK_RE = /\b(stock|inventory|in stock|out of stock|quantity|qty|left|remaining|units?)\b/i;
const AVAILABILITY_RE = /\b(available|availability|in stock|out of stock|sold out)\b/i;

export function detectDbQuestion(question: string): boolean {
  const text = (question || '').trim();
  if (!text) return false;
  const priceOrStock = PRICE_RE.test(text) || STOCK_RE.test(text);
  if (priceOrStock) return true;
  if (AVAILABILITY_RE.test(text)) {
    // "When are you available / opening hours / book a table" is not a
    // product-availability question for the synced DB.
    if (/\b(open|opening|hours|appointment|booking|book|demo|table|reservation|call|meeting)\b/i.test(text)) {
      return false;
    }
    return true;
  }
  return false;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'do', 'does', 'you', 'your', 'yours', 'i',
  'me', 'my', 'we', 'for', 'of', 'to', 'in', 'on', 'at', 'and', 'or',
  'what', 'whats', 'how', 'much', 'many', 'please', 'tell', 'can', 'could',
  'price', 'cost', 'rate', 'charge', 'charges', 'fee', 'stock', 'inventory',
  'available', 'availability', 'quantity', 'qty', 'left', 'remaining',
  'units', 'unit', 'have', 'has', 'got', 'any', 'there', 'it', 'this',
  'that', 'with', 'per', 'each', 'buy', 'get', 'want', 'need', 'looking',
  'out', 'sold', 'currently', 'now', 'today',
]);

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function fieldValue(fields: Record<string, unknown>, names: string[]): unknown {
  const byLower = new Map(Object.entries(fields).map(([k, v]) => [k.toLowerCase(), v]));
  for (const name of names) {
    const value = byLower.get(name);
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

function formatPrice(price: unknown, currency: unknown): string {
  const currencyText = currency !== undefined ? String(currency).trim() : '';
  if (typeof price === 'number') {
    const amount = Number.isInteger(price) ? String(price) : price.toFixed(2);
    return currencyText ? `${currencyText} ${amount}` : amount;
  }
  const priceText = String(price).trim();
  // Already carries a symbol/code — use exactly as synced, never invent one.
  if (/[A-Za-z$€£₹]/.test(priceText)) return priceText;
  const numeric = Number(priceText.replace(/,/g, ''));
  if (Number.isFinite(numeric) && currencyText) {
    return `${currencyText} ${Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(2)}`;
  }
  return priceText;
}

export interface AnswerFromSyncedRecordsOptions {
  now?: Date | string;
  /** Default 24h. Older matched records are declined, not quoted. */
  maxAgeMs?: number;
  /** When set, records belonging to any other tenant are ignored. */
  tenantId?: string;
}

/**
 * Answer a price/stock/availability question from synced records only.
 * Returns null when the question is not a DB question or nothing matches
 * (caller falls through to the knowledge base). Never invents values.
 */
export function answerFromSyncedRecords(
  records: SyncedRecord[],
  question: string,
  opts: AnswerFromSyncedRecordsOptions = {},
): string | null {
  if (!detectDbQuestion(question)) return null;
  const questionTokens = [...new Set(tokens(question))];
  if (questionTokens.length === 0) return null;

  const scoped = (records || []).filter(
    (record) => !opts.tenantId || !record.tenantId || record.tenantId === opts.tenantId,
  );
  const scored = scoped.map((record) => {
    const titleTokens = new Set(tokens(record.title));
    const fieldTokens = new Set<string>();
    for (const value of Object.values(record.fields || {})) {
      if (typeof value === 'string') for (const t of tokens(value)) fieldTokens.add(t);
    }
    let score = 0;
    for (const token of questionTokens) {
      if (titleTokens.has(token)) score += 2;
      else if (fieldTokens.has(token)) score += 1;
    }
    return { record, score };
  }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;

  const best = scored[0];
  const tied = scored.filter((s) => s.score === best.score && s.record.id !== best.record.id
    && s.record.title !== best.record.title);
  if (tied.length > 0) {
    // Do not enumerate the tied titles: synced names may be internal
    // (orders/customers), and listing them turns chat into an oracle.
    return `I found more than one matching item in the synced data. Could you be more specific about which one you mean? (as of ${best.record.syncedAt})`;
  }

  const record = best.record;
  const nowMs = opts.now instanceof Date
    ? opts.now.getTime()
    : opts.now ? new Date(opts.now).getTime() : Date.now();
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_MAX_ANSWER_AGE_MS;
  const syncedMs = new Date(record.syncedAt).getTime();
  const asksPrice = PRICE_RE.test(question);
  const asksStock = STOCK_RE.test(question) || AVAILABILITY_RE.test(question);

  if (!Number.isFinite(syncedMs) || nowMs - syncedMs > maxAgeMs) {
    const topic = asksPrice && asksStock ? 'price or stock' : asksPrice ? 'price' : 'stock/availability';
    return `I can't confirm the current ${topic} for ${record.title} — my last sync of that data was at ${record.syncedAt}, which may be out of date. Please check with the team for the latest ${topic}.`;
  }

  const fields = record.fields || {};
  const name = fieldValue(fields, ['name', 'title', 'product_name', 'label']);
  const displayName = name !== undefined ? String(name) : record.title;
  const parts: string[] = [];

  if (asksPrice) {
    // Only explicit selling-price columns count. cost/amount/rate are
    // routinely internal (margin leak / wrong commitment if quoted).
    const price = fieldValue(fields, ['price', 'sale_price', 'unit_price', 'selling_price', 'retail_price', 'list_price']);
    if (price !== undefined) {
      const currency = fieldValue(fields, ['currency', 'currency_code', 'curr']);
      parts.push(`the price of ${displayName} is ${formatPrice(price, currency)}`);
    } else {
      parts.push(`I don't have a synced price for ${displayName}`);
    }
  }

  if (asksStock) {
    const stock = fieldValue(fields, [
      'stock', 'stock_quantity', 'stock_count', 'inventory', 'inventory_quantity',
      'quantity', 'qty', 'units_available', 'available_quantity',
    ]);
    // Bare `status` is not availability (order/account status etc.).
    const availability = fieldValue(fields, [
      'availability', 'in_stock', 'available', 'is_available',
    ]);
    if (stock !== undefined) {
      const numeric = typeof stock === 'number' ? stock : Number(String(stock).replace(/,/g, ''));
      if (Number.isFinite(numeric)) {
        // In/out only — exact counts are inventory intelligence.
        parts.push(numeric > 0
          ? `${displayName} is in stock`
          : `${displayName} is out of stock`);
      } else {
        parts.push(`the synced stock for ${displayName} is ${String(stock)}`);
      }
    } else if (availability !== undefined) {
      if (typeof availability === 'boolean') {
        parts.push(availability ? `${displayName} is available` : `${displayName} is not available`);
      } else if (/^(true|yes|in stock|available)$/i.test(String(availability).trim())) {
        parts.push(`${displayName} is available`);
      } else if (/^(false|no|out of stock|unavailable|sold out)$/i.test(String(availability).trim())) {
        parts.push(`${displayName} is not available`);
      } else {
        parts.push(`the synced availability for ${displayName} is "${String(availability)}"`);
      }
    } else if (!asksPrice) {
      parts.push(`I don't have synced stock/availability for ${displayName}`);
    }
  }

  if (parts.length === 0) return null;
  const sentence = parts.join(', and ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)} (as of ${record.syncedAt}).`;
}
