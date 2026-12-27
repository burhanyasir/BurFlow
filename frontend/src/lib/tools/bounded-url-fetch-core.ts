import { timeoutSignal } from '../poll-guard-core.ts';

/**
 * Bounded text fetch for the free tools' arbitrary user-supplied
 * URLs (lat1032). extract.ts fetchUrlHtml, sitemap.ts findSitemap
 * (seven candidates, sequential) and AiChatWithWebsitePage all
 * raw-fetched a visitor-typed URL with no signal and read the whole
 * body via res.text(): one hung third-party socket — or a huge /
 * never-ending body — left the tool spinning forever, busy state
 * never settling, so not even the honest CORS-blocked message could
 * render. The server-side sitemap fetch already caps at 2 MiB
 * (knowledge-pipeline parsers.ts SITEMAP_MAX_BYTES); this is the
 * browser-tools equivalent.
 *
 * Bound: 15s abort covering headers AND the body read (a stall
 * mid-body settles too), 2 MiB streaming cap — the reader is
 * cancelled the moment the cap is hit instead of downloading the
 * rest. Throws on network error / bound expiry exactly like the
 * raw fetch did, so each caller's existing mapping is preserved
 * (extract → null, sitemap → 'blocked', AiChat → CORS message);
 * ok/status/text/truncated are returned for the caller's own
 * semantics. Browser CORS fetch of a URL the visitor typed into
 * their own browser — no server fetch is added, no SSRF guard is
 * involved or weakened.
 */
export const TOOLS_URL_FETCH_TIMEOUT_MS = 15_000;
export const TOOLS_URL_FETCH_MAX_BYTES = 2 * 1024 * 1024;

export interface BoundedUrlFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  credentials?: RequestCredentials;
}

export interface BoundedUrlFetchResult {
  ok: boolean;
  status: number;
  text: string;
  truncated: boolean;
}

export async function fetchBoundedUrlText(
  url: string,
  options?: BoundedUrlFetchOptions,
): Promise<BoundedUrlFetchResult> {
  const timeoutMs = options?.timeoutMs !== undefined && options.timeoutMs > 0
    ? options.timeoutMs
    : TOOLS_URL_FETCH_TIMEOUT_MS;
  const maxBytes = options?.maxBytes !== undefined && options.maxBytes > 0
    ? options.maxBytes
    : TOOLS_URL_FETCH_MAX_BYTES;
  const bound = timeoutSignal(timeoutMs);
  try {
    const res = await fetch(url, { mode: 'cors', credentials: options?.credentials, signal: bound.signal });
    const reader = res.body?.getReader();
    if (!reader) {
      // No streaming body (very old browser): the abort bound still
      // applies; cap what we keep.
      const text = await res.text();
      return { ok: res.ok, status: res.status, text: text.slice(0, maxBytes), truncated: text.length > maxBytes };
    }
    const decoder = new TextDecoder();
    let text = '';
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const room = maxBytes - total;
      if (value.byteLength > room) {
        if (room > 0) text += decoder.decode(value.subarray(0, room), { stream: true });
        truncated = true;
        await reader.cancel().catch(() => { /* already closed */ });
        break;
      }
      total += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: res.ok, status: res.status, text, truncated };
  } finally {
    bound.cleanup();
  }
}
