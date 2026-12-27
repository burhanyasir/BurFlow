import { resolvePublicUrl, fetchPublicUrl } from '@conversation-engine/saas-core';
import type { DnsLookupAll } from '@conversation-engine/saas-core';

/**
 * POST JSON to a tenant-configured webhook URL without becoming an SSRF
 * oracle. Tenant webhook URLs are attacker-controlled input: previously
 * they were fetched with no public-URL check, no timeout, and automatic
 * redirect following, so a workspace could point a "webhook" at cloud
 * metadata or LAN services and hang the request on a slow endpoint.
 *
 * Every hop (initial URL and each redirect target) goes through the same
 * assertPublicUrl guard the scanner uses: http/https only, standard port
 * only, no embedded credentials, no private/loopback/link-local hosts,
 * and DNS answers must all be public. The connection is pinned to the
 * validated addresses (fetchPublicUrl) so DNS rebinding cannot swap in
 * a private address between check and connect. Redirects are followed
 * manually, at most 3, only 307/308 (which preserve the POST) and only
 * same-origin: the payload carries lead PII, so a cross-origin bounce
 * must never receive it — other 3xx responses are returned to the
 * caller as-is. The whole exchange is time-boxed and the response body
 * is read with a small cap — callers only need a status and a short
 * error excerpt.
 */

export interface SafeWebhookOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupAll;
  /**
   * Operator escape hatch for self-hosted deployments whose webhook
   * receiver genuinely lives on a private network. Never set from
   * tenant input; defaults to the ALLOW_PRIVATE_WEBHOOK_URLS env flag.
   */
  allowPrivateHosts?: boolean;
}

export interface SafeWebhookResult {
  ok: boolean;
  status: number;
  /** Response body excerpt, capped. */
  bodyText: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 8192;

async function readCapped(res: Response): Promise<string> {
  const reader = (res as any).body?.getReader?.();
  if (!reader) {
    // Test doubles and some runtimes expose only text().
    try {
      return (await res.text()).slice(0, MAX_BODY_BYTES);
    } catch {
      return '';
    }
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const room = MAX_BODY_BYTES - total;
        chunks.push(value.length > room ? value.subarray(0, room) : value);
        total += value.length;
        if (total >= MAX_BODY_BYTES) {
          try { await reader.cancel(); } catch { /* already closed */ }
          break;
        }
      }
    }
  } catch {
    /* partial body is fine for an error excerpt */
  }
  return new TextDecoder('utf-8', { fatal: false })
    .decode(Buffer.concat(chunks))
    .slice(0, MAX_BODY_BYTES);
}

export async function postWebhookJson(
  rawUrl: string,
  payload: unknown,
  options: SafeWebhookOptions = {},
): Promise<SafeWebhookResult> {
  const fetchImpl = options.fetchImpl;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? 3;
  const allowPrivateHosts = options.allowPrivateHosts
    ?? process.env.ALLOW_PRIVATE_WEBHOOK_URLS === 'true';
  const body = JSON.stringify(payload);

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    // https only unless the operator explicitly allows private
    // self-hosted receivers: the payload carries lead PII.
    let parsed: URL;
    try { parsed = new URL(currentUrl); } catch { throw new Error('Webhook URL must be a valid https URL'); }
    if (parsed.protocol !== 'https:' && !allowPrivateHosts) {
      throw new Error('Webhook URL must use https');
    }
    // Throws SsrfBlockedError for private/internal targets, including
    // public names that resolve to private addresses.
    const allowedPorts = process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS === 'true'
      ? 'any' as const : undefined;
    // Ops 1353: keep the validated address set and thread it into
    // the pinned fetch — assert-then-fetch resolved twice per hop.
    const resolved = await resolvePublicUrl(currentUrl, {
      allowPrivateHosts,
      lookupImpl: options.lookupImpl,
      allowedPorts,
    });
    const validated = resolved.url;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const init: RequestInit = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        redirect: 'manual',
        signal: controller.signal,
      };
      const res = fetchImpl
        ? await fetchImpl(validated.toString(), init)
        : await fetchPublicUrl(validated, init, {
          allowPrivateHosts,
          lookupImpl: options.lookupImpl,
          allowedPorts,
          resolved,
        });

      if (res.status === 307 || res.status === 308) {
        const location = res.headers?.get?.('location');
        if (location && hop < maxRedirects) {
          const next = new URL(location, validated);
          // Never forward the (PII-bearing) payload cross-origin or
          // downgrade https->http; surface the redirect instead.
          if (next.origin === validated.origin) {
            try { await (res as any).body?.cancel?.(); } catch { /* best effort */ }
            currentUrl = next.toString();
            continue;
          }
        }
      }
      const bodyText = await readCapped(res);
      return { ok: res.ok, status: res.status, bodyText };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Webhook redirect limit exceeded');
}
