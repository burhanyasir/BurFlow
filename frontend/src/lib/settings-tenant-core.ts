// Settings tenant-load classification + chat-language options.
//
// The Workspace / Branding / Notifications sections all load through
// GET /tenants/:id. A failure there used to surface as a bare toast
// over an empty, save-disabled form ("Appearance khaali") with no
// retry and no distinction between causes:
//  - transient: cold-wake timeout / gateway / network — one retry
//    usually lands, and the owner must get an inline Retry.
//  - access: 401/403 — retrying cannot help; say so honestly instead
//    of showing empty fields that look like lost data.
//  - other: everything else, still inline + Retry.
import { WIDGET_LOCALE_OPTIONS } from './widget-locale-core.ts';

export type TenantLoadErrorKind = 'access' | 'transient' | 'other' | 'no-workspace';

/**
 * Whether a tenant-backed Settings section may load yet. Auth can
 * finish with no tenant linked (refresh found no workspace): the
 * sections used to clear their skeleton and render empty editable
 * forms whose Save silently no-oped — indistinguishable from lost
 * settings. Wait for auth, then surface no-workspace honestly.
 */
export type TenantSectionGate = 'wait-auth' | 'no-workspace' | 'load';

export function tenantSectionLoadGate(
  authLoading: boolean,
  tenantId: unknown,
): TenantSectionGate {
  if (authLoading) return 'wait-auth';
  return typeof tenantId === 'string' && tenantId ? 'load' : 'no-workspace';
}

const TRANSIENT_STATUSES = new Set([408, 425, 429, 502, 503, 504]);

export function tenantLoadErrorKind(err: unknown): TenantLoadErrorKind {
  const e = err as { status?: unknown; code?: unknown; name?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : undefined;
  if (status === 401 || status === 403) return 'access';
  if (e?.code === 'REQUEST_TIMEOUT') return 'transient';
  if (status !== undefined && TRANSIENT_STATUSES.has(status)) return 'transient';
  // fetch() network failure (offline, DNS, socket reset mid cold-wake)
  // rejects as a TypeError with no HTTP status.
  if (err instanceof TypeError) return 'transient';
  if (e?.name === 'AbortError') return 'transient';
  return 'other';
}

export function isTransientTenantLoadError(err: unknown): boolean {
  return tenantLoadErrorKind(err) === 'transient';
}

/**
 * Chat-language options for Settings > Your business. Same 26 widget
 * locales as the "Chat on your website" editor, Arabic/Urdu labelled
 * RTL and listed right after Auto so the RTL choice is findable —
 * Settings previously offered a partial 8-language list with no RTL
 * label, so the selector read as missing. Stored semantics are
 * unchanged: 'en' means Auto (visitor language, English fallback;
 * see resolvePublicLocale server-side), any other value pins that
 * locale.
 */
export const SETTINGS_LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'en', label: 'Auto — visitor language (English fallback)' },
  ...WIDGET_LOCALE_OPTIONS
    .filter(o => o.value !== 'auto' && o.value !== 'en')
    .map(o => ({ value: o.value as string, label: o.label as string })),
];

/** Stored settings.language -> selector value; anything unknown is Auto. */
export function settingsLanguageChoice(value: unknown): string {
  return typeof value === 'string'
    && SETTINGS_LANGUAGE_OPTIONS.some(o => o.value === value)
    ? value
    : 'en';
}
