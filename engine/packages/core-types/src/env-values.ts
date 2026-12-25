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
