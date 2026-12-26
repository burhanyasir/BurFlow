/**
 * Canonical parsers for operator-supplied env values that used to go
 * raw into fetch URLs / deletion cutoffs (ops2232). Junk is ignored
 * for the caller's fallback instead of breaking every request or
 * deleting every backup; validate-env.js mirrors these rules exactly
 * so preflight cannot read green on a value the runtime discards.
 */

/**
 * LLM provider base URL (LLM_BASE_URL / OPENAI_BASE_URL /
 * LOCAL_LLM_URL / AZURE_OPENAI_ENDPOINT). Callers concatenate
 * `${base}/chat/completions`, so the canonical form is an http/https
 * origin + optional path prefix with no trailing slash, userinfo,
 * query or hash. Anything else (missing scheme, padded internal
 * whitespace, non-http scheme) returns the fallback.
 */
export function resolveLlmBaseUrl(
  raw: string | undefined,
  fallback: string | undefined,
): string | undefined {
  const value = (raw || '').trim();
  if (!value || /\s/.test(value)) return fallback;
  try {
    const u = new URL(value);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:')
      || u.username || u.password || u.search || u.hash) {
      return fallback;
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

/**
 * DB_BACKUP_RETENTION_DAYS. Strict digits only: parseInt turned
 * "-5"/"0" into a cutoff that deleted every backup including the
 * one just created, "banana" into a NaN cutoff that never cleaned,
 * and "3abc" into 3. Junk/zero/negative fall back to 30 days;
 * absurd values clamp to 3650 so a typo cannot mean keep-forever.
 */
export function resolveBackupRetentionDays(raw: string | undefined): number {
  const value = (raw || '').trim();
  if (!/^\d+$/.test(value)) return 30;
  const days = Number(value);
  if (days < 1) return 30;
  return Math.min(days, 3650);
}

/**
 * Filesystem path env values (DATABASE_PATH / DB_PATH /
 * KNOWLEDGE_DB_PATH / DATA_DIR / DB_BACKUP_DIR, ops0032). Raw values
 * went straight into fs paths: a whitespace-only DATABASE_PATH
 * shadowed a valid DB_PATH (fresh empty DB named spaces, health
 * "connected"), padded/quoted values created sibling files. Blank
 * means unset (fall through to the alias/fallback), surrounding
 * whitespace and one pair of surrounding quotes are stripped,
 * control-char junk is ignored for the fallback. Internal spaces
 * are kept — real paths contain them.
 */
export function resolveEnvPath(raw: string | undefined, fallback: string): string {
  let value = (raw || '').trim();
  if (value.length >= 2
    && ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  if (!value || /[\0\r\n]/.test(value)) return fallback;
  return value;
}

/**
 * The one SQLite DB path chain every consumer must share:
 * DATABASE_PATH first, DB_PATH alias, then the caller's default.
 * backup/migrate/restore used to read DB_PATH only, so a
 * DATABASE_PATH-only operator got green backups of the wrong file.
 */
export function resolveDatabasePath(
  databasePath: string | undefined,
  dbPath: string | undefined,
  fallback: string,
): string {
  return resolveEnvPath(databasePath, resolveEnvPath(dbPath, fallback));
}
