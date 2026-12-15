import { assertPublicUrl } from '@conversation-engine/saas-core';
import type { DnsLookupAll } from '@conversation-engine/saas-core';

/**
 * POST JSON to a tenant-configured webhook URL without becoming an SSRF
 * oracle. Tenant webhook URLs are attacker-controlled input: previously
 * they were fetched with no public-URL check, no timeout, and automatic
 * redirect following, so a workspace could point a "webhook" at cloud
 * metadata or LAN services and hang the request on a slow endpoint.
 *
 * Every hop (initial URL and each redirect target) goes through the same
 * assertPublicUrl guard the scanner uses: http/https only, no embedded
 * credentials, no private/loopback/link-local hosts, and DNS answers
 * must all be public. Redirects are followed manually, at most 3, and
 * only 307/308 (which preserve the POST); other 3xx responses are
 * returned to the caller as-is. The whole exchange is time-boxed and the
 * response body is read with a small cap — callers only need a status
 * and a short error excerpt.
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
        chunks.push(value);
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
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? 3;
  const allowPrivateHosts = options.allowPrivateHosts
    ?? process.env.ALLOW_PRIVATE_WEBHOOK_URLS === 'true';
  const body = JSON.stringify(payload);

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    // Throws SsrfBlockedError for private/internal targets, including
    // public names that resolve to private addresses.
    const validated = await assertPublicUrl(currentUrl, {
      allowPrivateHosts,
      lookupImpl: options.lookupImpl,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(validated.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status === 307 || res.status === 308) {
        const location = res.headers?.get?.('location');
        if (location && hop < maxRedirects) {
          currentUrl = new URL(location, validated).toString();
          continue;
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
