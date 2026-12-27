import * as http from 'http';
import * as https from 'https';
import { isIP } from 'net';
import { Readable } from 'stream';
import * as zlib from 'zlib';
import { resolvePublicUrl, SsrfBlockedError, isPrivateHostname, isPrivateIpAddress, isAllowedUrlPort } from './ssrf-guard';
import type { AssertPublicUrlOptions, ResolvedPublicUrl } from './ssrf-guard';

/**
 * Fetch a user-supplied URL with the connection pinned to the addresses
 * the SSRF guard validated — closing the DNS-rebinding TOCTOU that a
 * check-then-global-fetch sequence leaves open (fetch re-resolves, so a
 * TTL-0 rebinding answer can swap a public address for 169.254.169.254
 * between the check and the connect).
 *
 * Same shape as the agency scanner's pinned fetch (lib/agency/
 * website-scanner.js), generalised: http/https request with a custom
 * lookup that only ever returns the validated address set, Host header
 * and TLS SNI/cert validation against the original hostname, manual
 * redirects only (callers re-validate every hop), gzip/deflate/br
 * decompression (callers must still cap the decompressed body while
 * streaming — see readBodyCapped-style readers).
 *
 * The caller's AbortSignal governs the whole exchange including the
 * body stream: aborting destroys the socket mid-body, so a slow-drip
 * response cannot outlive the caller's deadline as long as the caller
 * keeps its timer armed until the body is consumed.
 */

export interface FetchPublicUrlOptions extends AssertPublicUrlOptions {
  /**
   * Address set already validated by resolvePublicUrl /
   * createPublicUrlResolver for this exact origin (ops 1153).
   * Threading it avoids a second DNS resolution inside the fetch —
   * the assert-then-fetch sequence previously resolved twice per
   * hop, so a transient DNS failure on the redundant lookup killed
   * fetches of healthy sites. Fail-closed: an origin mismatch or a
   * private address in the set throws instead of fetching.
   */
  resolved?: ResolvedPublicUrl;
}

function normaliseHeaders(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  const headers = init?.headers as any;
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value: string, key: string) => { out[key.toLowerCase()] = value; });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
  } else {
    for (const [key, value] of Object.entries(headers)) {
      if (value !== undefined) out[key.toLowerCase()] = String(value);
    }
  }
  // Host/content-length are derived from the URL/body by the request
  // itself; a caller-supplied Host would desync routing from the
  // validated hostname. Accept-Encoding is ours: we decompress.
  delete out.host;
  delete out['content-length'];
  delete out.connection;
  out['accept-encoding'] = 'gzip, deflate, br';
  return out;
}

function bodyBuffer(body: RequestInit['body']): Buffer | null {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new Error('fetchPublicUrl: unsupported request body type');
}

export async function fetchPublicUrl(
  rawUrl: string | URL,
  init: RequestInit = {},
  options: FetchPublicUrlOptions = {},
): Promise<Response> {
  if (init.redirect && init.redirect !== 'manual') {
    // Automatic redirects would bypass per-hop SSRF validation and can
    // forward signed payloads cross-origin. Callers follow manually.
    throw new Error('fetchPublicUrl: redirect must be manual');
  }
  let url: URL;
  let addresses: Array<{ address: string; family: number }>;
  if (options.resolved) {
    try {
      url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl;
    } catch {
      throw new SsrfBlockedError('Invalid URL');
    }
    if (options.resolved.url.origin !== url.origin) {
      throw new SsrfBlockedError('Resolved address set does not match the fetch URL origin');
    }
    if (url.username || url.password) {
      throw new SsrfBlockedError('URLs with embedded credentials are not allowed');
    }
    if (!options.allowPrivateHosts) {
      if (!isAllowedUrlPort(url, options.allowedPorts)) {
        throw new SsrfBlockedError('URL port is not allowed');
      }
      if (isPrivateHostname(url.hostname)) {
        throw new SsrfBlockedError('Local and private network addresses are not allowed');
      }
      if (!options.resolved.addresses.length) {
        throw new SsrfBlockedError('Resolved address set is empty');
      }
      for (const answer of options.resolved.addresses) {
        if (isPrivateIpAddress(answer.address)) {
          throw new SsrfBlockedError('Hostname resolves to a private network address');
        }
      }
    }
    addresses = options.resolved.addresses;
  } else {
    ({ url, addresses } = await resolvePublicUrl(rawUrl, options));
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const isHttps = url.protocol === 'https:';
  const port = url.port ? Number(url.port) : (isHttps ? 443 : 80);
  const payload = bodyBuffer(init.body);
  const headers = normaliseHeaders(init);
  if (payload) headers['content-length'] = String(payload.length);

  const signal = init.signal || undefined;
  if (signal?.aborted) {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  }

  return new Promise<Response>((resolve, reject) => {
    const mod = isHttps ? https : http;
    const req = mod.request({
      hostname,
      port,
      path: url.pathname + url.search,
      method: (init.method || 'GET').toUpperCase(),
      headers,
      // Pin: the resolver only ever sees the validated address set.
      // NOTE: `lookup` is an Agent option — passed at request level it
      // is silently ignored and the connection re-resolves (verified
      // empirically; the agency scanner's original pin had this bug).
      // A fresh agent per request also prevents pooled-socket reuse
      // across different pins. Empty address set happens only on the
      // allowPrivateHosts dev path when resolution failed there.
      ...(addresses.length ? {
        agent: new (mod as any).Agent({
          lookup: (_host: string, lookupOptions: any, callback: any) => {
            if (lookupOptions && lookupOptions.all) return callback(null, addresses);
            const first = addresses[0];
            return callback(null, first.address, first.family);
          },
          autoSelectFamily: true,
        }),
      } : {}),
      ...(isHttps && !isIP(hostname) ? { servername: hostname } : {}),
    } as http.RequestOptions, (res) => {
      const status = res.statusCode || 0;
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      // 101/204/205/304 must not carry a body in a Response.
      if (status === 101 || status === 204 || status === 205 || status === 304) {
        res.resume();
        resolve(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      let stream: NodeJS.ReadableStream = res;
      const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
      if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      if (stream !== res) {
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
        // A corrupt compressed body must error the reader, not hang it.
        res.on('error', (err) => (stream as any).destroy(err));
      }
      const webStream = Readable.toWeb(stream as Readable) as unknown as ReadableStream;
      resolve(new Response(webStream, { status, headers: responseHeaders }));
    });

    const onAbort = () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      req.destroy(err);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal.removeEventListener('abort', onAbort));
    }
    req.on('error', reject);
    req.on('close', () => { try { (req as any).agent?.destroy?.(); } catch { /* already gone */ } });
    if (payload) req.write(payload);
    req.end();
  });
}

export { SsrfBlockedError };
