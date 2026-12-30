/**
 * API-key sync to the pipeline-orchestrator, shared by the api-keys
 * routes (create/rotate/delete) and the pre-hijack claim purge.
 * Revoking only the SaaS-side row left the synced pipeline copy
 * authenticating, so every revocation path must go through here.
 */
import { randomBytes } from 'crypto';
const PIPELINE_URL = (process.env.PIPELINE_URL || '').replace(/\/+$/, '');
const PIPELINE_SYNC_KEY = process.env.INTERNAL_SYNC_KEY || '';

if (PIPELINE_URL.startsWith('http://') && !PIPELINE_URL.includes('localhost') && !PIPELINE_URL.includes('127.0.0.1') && !PIPELINE_URL.includes('[::1]')) {
  const bold = '\x1b[1m';
  const dim = '\x1b[2m';
  const reset = '\x1b[0m';
  const yellow = '\x1b[33m';
  console.warn(`${yellow}[SECURITY]${reset} ${bold}PIPELINE_URL (${PIPELINE_URL}) uses HTTP to a non-localhost target.${reset}
${dim}  API key sync traffic will be transmitted in plaintext.
  Set PIPELINE_URL to an HTTPS endpoint in production, or use localhost for development.${reset}`);
}

// Read per call, not only at module load, so a corrected PIPELINE_URL /
// INTERNAL_SYNC_KEY takes effect without a process restart.
const pipelineUrl = () => (process.env.PIPELINE_URL || PIPELINE_URL).replace(/\/+$/, '');
const pipelineSyncKey = () => process.env.INTERNAL_SYNC_KEY || PIPELINE_SYNC_KEY;

function pipelineHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const syncKey = pipelineSyncKey();
  if (syncKey) {
    headers['Authorization'] = `Bearer ${syncKey}`;
    headers['X-Timestamp'] = String(Date.now());
    headers['X-Nonce'] = `saas-${randomBytes(16).toString('base64url')}`;
  }
  return headers;
}

export async function syncKeyToPipeline(tenantId: string, apiKey: string, label: string, role: string, expiresAt?: string | null, keyId?: string, permissions?: string[]): Promise<void> {
  const base = pipelineUrl();
  if (!base) return;
  try {
    await fetch(`${base}/api/internal/sync-key`, {
      method: 'POST',
      headers: pipelineHeaders(),
      // Expiry travels with the synced copy: a pipeline-side key without it
      // would outlive the SaaS-side expiry it was issued with. The key
      // record id travels too, so delete/rotate can revoke this exact
      // pipeline copy later.
      body: JSON.stringify({ tenantId, apiKey, label, role, expiresAt: expiresAt ?? null, keyId: keyId ?? null, permissions: permissions ?? null }),
      signal: AbortSignal.timeout(5000),
    });
  } catch { /* pipeline may not be available */ }
}

/**
 * Revoke the pipeline copy of a key deleted or rotated away on the
 * SaaS side. Syncing only the new secret left the old one
 * authenticating on the pipeline path after revocation/rotation.
 * Identified by prefix + record id (the raw secret is not stored).
 */
export async function revokeKeyInPipeline(tenantId: string, keyPrefix: string, keyId?: string): Promise<void> {
  const base = pipelineUrl();
  if (!base || !keyPrefix) return;
  try {
    await fetch(`${base}/api/internal/revoke-key`, {
      method: 'POST',
      headers: pipelineHeaders(),
      body: JSON.stringify({ tenantId, keyPrefix, keyId: keyId ?? null }),
      signal: AbortSignal.timeout(5000),
    });
  } catch { /* pipeline may not be available */ }
}

/**
 * Revoke every synced pipeline copy of a tenant's live keys
 * (security143: tenant deletion). The caller captures the live keys
 * BEFORE deleting the tenant — the cascade destroys the SaaS-side
 * rows and with them the prefixes this needs — then calls this
 * after the delete. Best-effort like the pre-hijack purge: a
 * pipeline outage must not block or undo the deletion.
 */
export async function revokeTenantKeysInPipeline(
  tenantId: string,
  keys: Array<{ id: string; keyPrefix: string }>,
): Promise<void> {
  await Promise.all(keys.map((k) => revokeKeyInPipeline(tenantId, k.keyPrefix, k.id)));
}
