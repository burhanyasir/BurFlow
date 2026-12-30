import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, createHash } from 'crypto';
import { v4 as uuid } from 'uuid';

const SALT_ROUNDS = 12;
const JWT_EXPIRY = '7d';
const API_KEY_LENGTH = 48;
const API_KEY_PREFIX_LENGTH = 8;

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, SALT_ROUNDS);
}

// ── Async bcrypt twins (freeze fast-track 2026-12-30) ─────────────
// Sync cost-12 hash/compare froze the whole event loop ~0.65s per
// op (measured on the VM): owner login paid it twice in a row,
// every API-key request paid it once, and a login burst stacked
// freezes behind chat turns. bcryptjs async yields between ~100ms
// CPU slices, but unbounded concurrency re-freezes the loop by
// queueing slices (4 concurrent compares = ~0.79s timer drift
// measured), so async ops run under a small semaphore: at most
// ASYNC_BCRYPT_MAX_CONCURRENT at once, the rest queue FIFO. Queue
// is capped; overflow rejects with a coded error instead of
// growing memory under a credential-stuffing flood (login/signup/
// reauth rate limiters bound the normal paths well below the cap).
// Sync functions stay for repository-internal creation paths that
// cannot await without a wider refactor (documented residual).
export const ASYNC_BCRYPT_MAX_CONCURRENT = 2;
const ASYNC_BCRYPT_QUEUE_CAP = 256;
let asyncBcryptActive = 0;
let asyncBcryptMaxActiveObserved = 0;
const asyncBcryptWaiters: Array<() => void> = [];

export function asyncBcryptStats(): {
  active: number; queued: number; maxActiveObserved: number;
} {
  return {
    active: asyncBcryptActive,
    queued: asyncBcryptWaiters.length,
    maxActiveObserved: asyncBcryptMaxActiveObserved,
  };
}

async function runAsyncBcrypt<T>(op: () => Promise<T>): Promise<T> {
  if (asyncBcryptActive >= ASYNC_BCRYPT_MAX_CONCURRENT) {
    if (asyncBcryptWaiters.length >= ASYNC_BCRYPT_QUEUE_CAP) {
      throw new Error('async bcrypt queue full (credential flood guard)');
    }
    await new Promise<void>((resolve) => asyncBcryptWaiters.push(resolve));
  }
  asyncBcryptActive++;
  if (asyncBcryptActive > asyncBcryptMaxActiveObserved) {
    asyncBcryptMaxActiveObserved = asyncBcryptActive;
  }
  try {
    return await op();
  } finally {
    asyncBcryptActive--;
    const next = asyncBcryptWaiters.shift();
    if (next) next();
  }
}

export function hashPasswordAsync(password: string): Promise<string> {
  return runAsyncBcrypt(() => new Promise<string>((resolve, reject) => {
    bcrypt.hash(password, SALT_ROUNDS, (err, hash) => (err ? reject(err) : resolve(hash)));
  }));
}

export function comparePasswordAsync(password: string, hash: string): Promise<boolean> {
  // Same malformed-hash guard as the sync twin: false, never throw.
  if (!isValidBcryptHash(hash)) return Promise.resolve(false);
  return runAsyncBcrypt(() => new Promise<boolean>((resolve, reject) => {
    bcrypt.compare(password, hash, (err, ok) => (err ? reject(err) : resolve(!!ok)));
  }));
}

export async function generateApiKeyAsync(): Promise<{ raw: string; prefix: string; hash: string; salt: string }> {
  const raw = `sk_${randomBytes(API_KEY_LENGTH).toString('base64url')}`;
  const prefix = raw.slice(0, API_KEY_PREFIX_LENGTH + 3);
  const salt = randomBytes(16).toString('hex');
  const hash = await hashPasswordAsync(raw);
  return { raw, prefix, hash, salt };
}

export function verifyApiKeyAsync(rawKey: string, storedHash: string): Promise<boolean> {
  if (!isValidBcryptHash(storedHash)) return Promise.resolve(false);
  return runAsyncBcrypt(() => new Promise<boolean>((resolve, reject) => {
    bcrypt.compare(rawKey, storedHash, (err, ok) => (err ? reject(err) : resolve(!!ok)));
  }));
}

/**
 * Explicit "this account has no usable password" marker stored in
 * users.password_hash (NOT NULL, so a sentinel is used instead of NULL).
 * Google-created accounts and pre-hijack password rotations used to store
 * a bcrypt hash of a random discarded password, which is indistinguishable
 * from a real user-chosen password — destructive-action re-authentication
 * therefore could not tell "require the password" from "no password was
 * ever set". New no-password accounts store this sentinel; setting a
 * password (change/reset) overwrites it with a real bcrypt hash.
 * Legacy Google accounts still hold a random bcrypt hash and are treated
 * as password accounts (password reset sets a known password first).
 */
export const NO_PASSWORD_HASH_PREFIX = '!no-password!';

export function unusablePasswordHash(): string {
  return NO_PASSWORD_HASH_PREFIX + randomBytes(24).toString('base64url');
}

/** True only for a real bcrypt hash a user could know the password for. */
export function hasUsablePassword(passwordHash: string | null | undefined): boolean {
  return typeof passwordHash === 'string'
    && /^\$2[aby]\$\d{2}\$/.test(passwordHash);
}

/**
 * Full bcrypt hash shape: $2a/$2b/$2y, cost 04-31 (bcryptjs throws
 * "Illegal number of rounds" outside it), then the 53-char
 * salt+hash body in bcrypt's base64 alphabet — 60 chars total, the
 * only shape hashPassword can produce. The prefix-only check above
 * let a truncated OWNER_PASSWORD paste, an out-of-range cost, or
 * junk in the body pass boot and env preflight green while owner
 * login could never succeed (401 forever, or a thrown 500 on the
 * cost) — an owner lockout every gate called healthy. Env/boot
 * gates must use THIS; mirror in engine/scripts/validate-env.js.
 */
export function isValidBcryptHash(value: string | null | undefined): boolean {
  return typeof value === 'string'
    && /^\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$/.test(value);
}

export function comparePassword(password: string, hash: string): boolean {
  // Sentinel / malformed hashes can never match (and must not reach
  // bcrypt, which throws on an out-of-range cost instead of
  // returning false — a malformed stored/env hash turned every
  // login attempt into a 500).
  if (!isValidBcryptHash(hash)) return false;
  return bcrypt.compareSync(password, hash);
}

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  tenantId?: string;
  role?: string;
  panel?: string;
  /** Token version at issue time; must match users.token_version. Absent = 0 (pre-revocation tokens). */
  tv?: number;
}

export function generateToken(payload: JwtPayload, secret: string): string {
  return jwt.sign(payload, secret, { expiresIn: JWT_EXPIRY });
}

export function verifyToken(token: string, secret: string): JwtPayload | null {
  try {
    return jwt.verify(token, secret) as JwtPayload;
  } catch {
    return null;
  }
}

export function generateApiKey(): { raw: string; prefix: string; hash: string; salt: string } {
  const raw = `sk_${randomBytes(API_KEY_LENGTH).toString('base64url')}`;
  const prefix = raw.slice(0, API_KEY_PREFIX_LENGTH + 3);
  const salt = randomBytes(16).toString('hex');
  const hash = bcrypt.hashSync(raw, SALT_ROUNDS);
  return { raw, prefix, hash, salt };
}

export function verifyApiKey(rawKey: string, storedHash: string): boolean {
  // Same guard as comparePassword (hunt1953 H2): a malformed stored
  // hash must return false, never reach bcrypt — compareSync throws
  // on an out-of-range cost, turning API-key auth into a 500.
  if (!isValidBcryptHash(storedHash)) return false;
  return bcrypt.compareSync(rawKey, storedHash);
}

export function generateId(): string {
  return uuid();
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

export function generateVerificationToken(): { token: string; expiresAt: string } {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  return { token, expiresAt };
}

export function generateResetToken(): { token: string; expiresAt: string } {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  return { token, expiresAt };
}

export function isExpired(expiry: string): boolean {
  return new Date(expiry).getTime() < Date.now();
}

/**
 * API-key expiry, fail-closed. `null`/`undefined` means the key was issued
 * with no expiry and stays valid until revoked. Any other value must parse
 * to a future instant: an expired OR unparseable expiry is dead, never
 * silently treated as "no expiry" (that silent drop was the Phase 1C bug:
 * expiresAt was accepted at creation, never stored, never checked).
 */
export function isApiKeyExpired(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  if (expiresAt === null || expiresAt === undefined) return false;
  const t = new Date(expiresAt).getTime();
  return !Number.isFinite(t) || t <= now;
}

/**
 * Validate + normalize a caller-supplied expiry to ISO-8601 UTC for storage
 * (lexical comparison then stays exact on SQLite and PostgreSQL). Throws on
 * anything unparseable instead of storing a key that would never expire.
 * Returns null for "no expiry".
 */
export function normalizeApiKeyExpiry(expiresAt: string | null | undefined): string | null {
  if (expiresAt === null || expiresAt === undefined) return null;
  const t = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : NaN;
  if (!Number.isFinite(t)) throw new Error('Invalid expiresAt: must be a valid date/time');
  return new Date(t).toISOString();
}

/**
 * API-key permissions (2026-12-21 P1: the dashboard offered Read/Write/Admin
 * checkboxes but no auth path ever read them, so a read-only key could send
 * chat messages and write data). One semantics for every service:
 * - read:  GET surfaces (chat history/events)
 * - write: send messages / create data (chat, handoff, visitor behavior);
 *          implies read
 * - admin: pipeline admin/knowledge management; implies write + read.
 *          Workspace management itself still requires a dashboard login —
 *          no API key reaches tenant/team/billing routes.
 *
 * Stored permissions win when present. Keys issued before permissions were
 * stored (empty/missing) keep the access their role always implied, so
 * existing server-to-server integrations do not break on upgrade; new keys
 * always store an explicit list (see the create route).
 */
export type ApiKeyPermissionName = 'read' | 'write' | 'admin';
export const API_KEY_PERMISSIONS: readonly ApiKeyPermissionName[] = ['read', 'write', 'admin'];

export function defaultApiKeyPermissions(role: string | null | undefined): ApiKeyPermissionName[] {
  return role === 'admin' ? ['read', 'write', 'admin'] : ['read', 'write'];
}

/** Normalize a stored/caller permissions value; null when not a valid list. */
export function normalizeApiKeyPermissions(value: unknown): ApiKeyPermissionName[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: ApiKeyPermissionName[] = [];
  for (const entry of value) {
    // Tolerate the legacy object shape { resource, actions: [...] }.
    const names = typeof entry === 'string'
      ? [entry]
      : (entry && typeof entry === 'object' && Array.isArray((entry as any).actions)
        ? (entry as any).actions : null);
    if (!names) return null;
    for (const name of names) {
      if (!API_KEY_PERMISSIONS.includes(name)) return null;
      if (!out.includes(name)) out.push(name);
    }
  }
  return out.length > 0 ? out : null;
}

export function effectiveApiKeyPermissions(
  role: string | null | undefined,
  stored: unknown,
): ApiKeyPermissionName[] {
  return normalizeApiKeyPermissions(stored) ?? defaultApiKeyPermissions(role);
}

export function apiKeyCan(
  role: string | null | undefined,
  stored: unknown,
  needed: ApiKeyPermissionName,
): boolean {
  const perms = effectiveApiKeyPermissions(role, stored);
  if (needed === 'read') return perms.length > 0;
  if (needed === 'write') return perms.includes('write') || perms.includes('admin');
  return perms.includes('admin');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
