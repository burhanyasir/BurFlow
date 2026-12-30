#!/usr/bin/env node
/**
 * Staged load test for BurFlow saas-api — PREP ONLY, approval-gated.
 *
 * History: 2026-12-20 staged run aborted at stage 5 (2/15 HTTP 502 on
 * the homepage-tenant pricing question). Root cause was Node's 5s
 * keep-alive vs proxy socket pooling; fixed by proxy-safe keep-alive
 * (65s) in saas-api http-server.ts. This script is the retest harness
 * for stages 5 -> 10. It must NOT be run against production without
 * Burhan's explicit approval for that run.
 *
 * Harness defects fixed 2026-12-21 (load502b) — the previous version
 * could not produce a valid verdict:
 *  - Auth shape was wrong: it sent `Authorization: Bearer <widget
 *    token>` + body tenantId, but publicChatAuth only accepts a
 *    dashboard JWT as Bearer and the widget token via `x-widget-token`
 *    (+ `x-tenant-id`, Origin-bound). Every turn would have 401'd.
 *    Now it mints a public widget token exactly like the widget
 *    (GET /api/widget/public-token?tenantId=... with Origin) unless
 *    BURFLOW_LOAD_TOKEN is supplied, and sends widget-shaped headers.
 *  - Stage 10 sent 30 turns from one IP, but the chat mount limiter
 *    is 20/min/IP (middleware/chat-load.ts) — ~10 turns were
 *    guaranteed 429, and 429 was not counted as an error, so the run
 *    would have printed PASS on a third of its turns being rejected.
 *    Turns per stage are now capped at 18 (margin under 20/min),
 *    settle between stages is 65s (limiter window), and any 429
 *    aborts with a distinct "rate-limit window" reason.
 *  - A 200 `isFallback` answer (honest unavailable bubble) counted as
 *    success. It is now a failure: the gate is grounded answers.
 *  - Workers kept sending after a 502/auth failure. The first
 *    502/401/403/429 now stops new turns in that stage.
 *  - Non-200s recorded no proxy evidence. Each failure now logs the
 *    attribution headers (server, x-vercel-id, x-request-id,
 *    retry-after, content-type) + a body snippet, which is what
 *    separates a Vercel-edge 502 from a Render-edge 502 from an
 *    origin JSON error. See docs/load-test-runbook.md.
 *
 * Safety rails (enforced in code, not just documented):
 *  - Default base is http://127.0.0.1:3000 (local).
 *  - Any non-localhost base requires BOTH --i-have-approval AND
 *    BURFLOW_LOAD_APPROVED=1 in the environment.
 *  - --dry-run prints the plan and exits without any request.
 *  - Hard abort between stages on: any HTTP 502, any 429, any
 *    503 CHAT_BUSY (cap is 20, stages are <=10 — busy means external
 *    load or a slot leak, either way the run is invalid), any
 *    fallback/empty 200, error rate > 5%, p95 latency > 20s, health
 *    uptime reset / commit change (restart or deploy mid-run),
 *    RSS > 450MB, event-loop lag p95 > 1000ms.
 *  - 401/403 from chat = setup error (bad tenant/token/origin),
 *    abort immediately; that is not a load result.
 *
 * Usage (local):
 *   node scripts/load-test-staged.mjs --dry-run
 *   BURFLOW_LOAD_TENANT=<tenant> node scripts/load-test-staged.mjs --stages 5,10
 *
 * Usage (production, ONLY with Burhan approval for that run):
 *   BURFLOW_LOAD_APPROVED=1 BURFLOW_LOAD_TENANT=burflow-1e3aad \
 *     node scripts/load-test-staged.mjs --base https://bur-flow.vercel.app \
 *       --stages 5,10 --expect-commit <shipped-SHA> --i-have-approval
 *   (--expect-commit is mandatory non-localhost: the verdict binds to
 *   the shipped build, never to whatever happens to be live.)
 *
 * A "stage" = that many concurrent in-flight chat turns. Each stage
 * sends min(stage*3, 18) turns (stage 5 = 15, matching the
 * 2026-12-20 run; stage 10 = 18, capped under the 20/min/IP chat
 * limiter), workers paced ~1s between turns (visitor-like, not a
 * socket flood), 65s settle between stages so the limiter window
 * resets. Health is sampled before/after every stage: commit,
 * uptime, RSS, event-loop lag, async pool occupancy — the signals
 * that separate a proxy 502 from a restart, an OOM climb, or an
 * event-loop freeze.
 */

import { pathToFileURL } from 'node:url';

export const CHAT_RATE_LIMIT_PER_MIN = 20; // middleware/chat-load.ts CHAT_MAX_MESSAGES_PER_IP
export const MAX_TURNS_PER_STAGE = 18; // margin under the limiter for stray same-IP turns
export const DEFAULT_SETTLE_SECONDS = 65; // > 60s limiter window
export const DEFAULT_QUESTION = 'how much does it cost per month?'; // exact 2026-12-20 failing question
export const MIN_WARM_UPTIME_SECONDS = 120; // below this the instance just cold-woke / restarted
export const MAX_HEALTH_MS = 10_000; // a health sample slower than this is a cold wake or a stall, not a warm origin
export const MAX_SETTLE_SECONDS = 3600; // beyond this the run is not a gate retest, it is a hang
export const MAX_RESPONSE_BYTES = 2_000_000; // chat/health/mint JSON is KBs; an unbounded body read OOMs the harness

export const ABORT = {
  maxErrorRate: 0.05,
  maxP95Ms: 20_000,
  maxRssMb: 450,
  maxEventLoopLagP95Ms: 1_000,
};

export function turnsForStage(concurrency) {
  return Math.min(concurrency * 3, MAX_TURNS_PER_STAGE);
}

export function isLocalhost(url) {
  try {
    const { hostname } = new URL(url);
    // URL keeps the brackets on IPv6 hostnames: '[::1]', not '::1'.
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Parse --stages. Returns null on anything invalid (empty, non-integer,
 * <1, or >20 — past the in-flight cap a stage can only produce
 * CHAT_BUSY, never a verdict). The old inline parse silently dropped
 * invalid entries, so `--stages abc` ran zero stages and still printed
 * ALL STAGES PASS with exit 0 (found 2026-12-21 team3 re-verify).
 */
export function parseStages(raw) {
  // '5,,10' / '5,10,' silently dropped the empty entry and ran
  // the gate sequence on a typo'd plan (team3 0032 dry-run).
  const parts = String(raw).split(',').map((n) => n.trim());
  if (parts.length === 0 || parts.some((n) => n === '')) return null;
  // '0x5,10' / '5e0,10' Number()-parsed into the gate sequence
  // (team3 2232 dry-run); a stage is decimal digits only.
  if (parts.some((n) => !/^\d+$/.test(n))) return null;
  const stages = parts.map(Number);
  if (stages.some((n) => !Number.isInteger(n) || n < 1 || n > 20)) return null;
  // A verdict is "stage 5 -> 10"; 5,5 or 10,5 would print ALL STAGES
  // PASS without ever running the escalating sequence (team3 1832).
  if (stages.some((n, i) => i > 0 && n <= stages[i - 1])) return null;
  return stages;
}

/** The load gate is exactly stage 5 -> 10. --stages 1 (or 5 alone)
 *  printed ALL STAGES PASS exit 0 on 3 turns — a sub-gate run that
 *  reads exactly like the gate verdict in a report (team3 2232 mock).
 *  Non-localhost runs must be the gate sequence; localhost non-gate
 *  runs finish with a NON-GATE label, never ALL STAGES PASS. */
export function isGateStages(stages) {
  return Array.isArray(stages) && stages.length === 2 && stages[0] === 5 && stages[1] === 10;
}

/** Exact JSON media type (params allowed). /^application\/json\b/
 *  also matched application/json-patch — a different media type
 *  carrying JSON text PASSed every content-type check (team3 0432). */
export function isJsonContentType(contentType) {
  if (typeof contentType !== 'string') return false;
  // charset=utf-7 (and any non-UTF-8 charset) PASSed on the media
  // type alone; res.json always emits charset=utf-8 (team3 2032).
  const m = contentType.match(/^application\/json\s*(;.*)?$/i);
  if (!m) return false;
  if (!m[1]) return true;
  return m[1].split(';').slice(1).every((param) => {
    const t = param.trim();
    return t === '' || /^charset\s*=\s*"?utf-?8"?$/i.test(t);
  });
}

/** Cache-served response headers. Only HIT/Age were judged:
 *  x-vercel-cache: STALE (and cf-cache-status STALE/REVALIDATED/
 *  UPDATING) on chat/health/mint PASSed — a stale cached replay
 *  is not the live origin answering (team3 1232 mock). MISS/
 *  BYPASS/DYNAMIC/EXPIRED mean the origin was consulted. */
export function isCacheServedHeaders(headers) {
  if (!headers) return false;
  // Combined multi-layer values ('x-vercel-cache: HIT, MISS',
  // 'cf-cache-status: HIT, DYNAMIC'), Akamai 'x-cache: TCP_HIT
  // from ...' (underscore before HIT), and 'Warning: 110
  // Response is stale' all PASSed as live origin — exact-value
  // compares and a [\s:,] boundary missed every one (1632 mock).
  // Semicolon-joined 'HIT; MISS' tokenized to 'hit;' and missed
  // (1832 mock); split on any non-alphanumeric.
  const tokens = (h) => String(headers[h] ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const vercel = tokens('x-vercel-cache');
  const cf = tokens('cf-cache-status');
  // Other CDNs' hit headers (x-cache: Hit from cloudfront,
  // x-cache-status/x-proxy-cache: HIT) and a garbage Age ('abc'
  // -> NaN, not > 0) PASSed as live origin (team3 1432 mock).
  const other = ['x-cache', 'x-cache-status', 'x-proxy-cache', 'x-nextjs-cache', 'x-drupal-cache']
    .map((h) => String(headers[h] ?? '').trim().toLowerCase());
  // x-cache-hits: 3 / x-nextjs-cache: HIT PASSed — headers were
  // never captured (1832 mock). A hits count of 0 is a miss.
  const cacheHits = headers['x-cache-hits'];
  // Any other cache-named header carrying hit/stale (x-litespeed-
  // cache: hit, x-cache-lookup: HIT, x-sucuri-cache: HIT),
  // HitFromCloudfront (no word boundary), x-varnish with two ids
  // (second id = the cached original), and refresh/location
  // redirect headers on a 200 all PASSed as live origin — the
  // named-header list could never enumerate every CDN (2032).
  const genericCache = Object.entries(headers).some(([k, v]) => {
    const key = k.toLowerCase();
    if (key === 'refresh' || key === 'location') return String(v ?? '').trim() !== '';
    // 200 + Retry-After is a backoff/rate-limit signal, and
    // x-served-from-cache: 1 / x-is-cached: true carry no 'hit'
    // token — both PASSed as live origin (team3 2232 mock).
    if (key === 'retry-after') return String(v ?? '').trim() !== '';
    // x-cached-response: true / x-served-from-edge-cache: true
    // PASSed: boolean names the alternation did not spell
    // (team3 1032 mock).
    // x-served-via-cache / x-from-edge-cache booleans PASSed:
    // via/from-edge spellings the alternation did not carry
    // (team3 2026-12-23 1232 mock).
    if (/(served-from-cache|served-by-cache|cache-served|is-cached|from-cache|cached-response|served-(from|via)-.*cache|from-.*-cache)/.test(key)) {
      return /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
    }
    // x-age: 3600, x-served-from: cache, x-cached: true and
    // x-cache-result: cached PASSed — no 'hit' token and x-age/
    // x-served-from were never even captured (team3 0032 mock).
    // x-cacheable: yes stays allowed (cacheable != cache-served).
    if (key === 'x-age') return !/^\d+$/.test(String(v ?? '').trim()) || Number(v) > 0;
    // x-served-from: edge / x-upstream-source: cache /
    // x-served-by: edge-node-7 PASSed: only the word 'cache'
    // in x-served-from and three named source headers were
    // judged (team3 2026-12-23 1832 mock). 'origin' allowed.
    if (key === 'x-served-from') return /\b(cache|edge|cdn)\b/i.test(String(v ?? ''));
    // x-edge-status/x-proxy-status: HIT and x-upstream-status:
    // STALE PASSed: no 'cache' in the name, and proxy/upstream
    // headers were never captured (team3 2026-12-23 2032 mock).
    // MISS stays allowed.
    if (/(edge|cdn|proxy|upstream|origin)-status$/.test(key)) {
      return /(^|[^a-z])(refresh)?hit([^a-z]|$)|(^|[^a-z])(stale|revalidated|updating|cached)([^a-z]|$)/.test(String(v ?? '').toLowerCase());
    }
    if (key !== 'via' && /(source|via)$/.test(key)) return /\b(cache|edge|cdn)\b/i.test(String(v ?? ''));
    // x-backend: cache-1 / x-origin: edge-2 PASSed: neither
    // header was captured nor judged (team3 2026-12-24 0232
    // mock). An origin/app backend value stays allowed.
    if (/(^|-)backend$/.test(key) || key === 'x-origin') return /\b(cache|edge|cdn)\b/i.test(String(v ?? ''));
    // x-node: cache-1 / x-host: edge-2 / x-instance: cdn-3
    // PASSed: none was captured or judged (2026-12-24 0432
    // mock). An app/origin node value stays allowed.
    if (/(^|-)(node|host|instance|pop)$/.test(key)) return /\b(cache|edge|cdn|squid|varnish)\b/i.test(String(v ?? ''));
    // x-region: edge-1 / x-datacenter: cdn-1 / x-zone: cache-2 /
    // x-cluster: squid-1 PASSed: none was captured or judged
    // (team3 2026-12-24 0632 mock). App/origin values allowed.
    if (/(^|-)(region|datacenter|data-center|zone|cluster|machine|worker|replica|shard|facility)$/.test(key)) return /\b(cache|edge|cdn|squid|varnish)\b/i.test(String(v ?? ''));
    if (/(^|-)cached$/.test(key)) return /^(1|true|yes|on|cached)$/i.test(String(v ?? '').trim());
    if (key.includes('cache') && /(^|[^a-z])cached([^a-z]|$)/.test(String(v ?? '').toLowerCase())) return true;
    if (key === 'x-varnish') return String(v ?? '').trim().split(/\s+/).filter((t) => /^\d+$/.test(t)).length >= 2;
    // x-cache-hit: true / x-cdn-cache-hit: 1 PASSed — the hit
    // token lives in the header NAME, the value is a boolean
    // (team3 0432 mock). Akamai Server-Timing cdn-cache;desc=HIT
    // carries no cache-named header at all.
    if (/(^|-)(cache-hit|cdn-hit|edge-hit)$/.test(key)) {
      return /^(1|true|yes|on|hit)$/i.test(String(v ?? '').trim());
    }
    // x-served-from-edge: true / x-cdn-served: true PASSed: no
    // 'cache' word in the name, and they were never even
    // captured (team3 2026-12-23 1432 mock).
    if (/(served-(from|by)-edge|(cdn|edge)-served)$/.test(key)) {
      return /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
    }
    // x-response-source: cache / x-served-via: edge /
    // x-delivery-source: cdn PASSed: no cache word in the
    // name, never captured (team3 2026-12-23 1632 mock).
    // A source/via of 'origin' stays allowed.
    if (/(response-source|origin-source|delivery-source|served-via|delivery-via)$/.test(key)) {
      return /\b(cache|edge|cdn)\b/i.test(String(v ?? ''));
    }
    if (key === 'server-timing') {
      // edge-cache;desc=HIT PASSed: only cdn-cache / bare cache
      // metric names were judged (team3 0632 mock).
      // server-timing: edge;desc=HIT PASSed: metric name carried
      // no 'cache' word, desc=HIT is the hit signal (1032 mock).
      // desc='HIT' (single-quoted) PASSed beside desc=HIT /
      // desc="HIT" (team3 2026-12-23 1232 mock).
      // desc=STALE/CACHED/TCP_HIT PASSed beside desc=HIT (1432).
      return /(^|,)\s*[^,;=]+;[^,]*desc\s*=\s*["']?(hit|stale|cached|tcp_hit|refresh_hit)\b/i.test(String(v ?? ''));
    }
    // x-cache-age: 3600 and x-cached-at: <past> PASSed: age/at
    // values carry no 'hit' token (team3 0632 mock).
    if (key === 'x-cache-age') return !/^\d+$/.test(String(v ?? '').trim()) || Number(v) > 0;
    if (/(^|-)cached-at$/.test(key)) return String(v ?? '').trim() !== '';
    if (!key.includes('cache')) return false;
    return /(^|[^a-z])(refresh)?hit([^a-z]|$)|hitfrom|(^|[^a-z])(stale|revalidated|prerender|updating)([^a-z]|$)/.test(String(v ?? '').toLowerCase());
  });
  const warning = String(headers.warning ?? '').trim().toLowerCase();
  const age = headers.age;
  // Stale Date header (1h old) and Fastly x-served-by: cache-...
  // PASSed — neither header was captured (team3 0232 mock). A
  // live origin dates its response now; 600s allows clock skew,
  // matching the health-timestamp tolerance.
  const dateMs = headers.date === undefined ? null : Date.parse(String(headers.date));
  const staleDate = headers.date !== undefined && (!Number.isFinite(dateMs) || Math.abs(Date.now() - dateMs) > 600_000);
  // x-served-by: varnish-123 PASSed: only cache/edge/cdn words
  // were judged, CDN product names were not (2026-12-24 0232).
  // x-served-by: squid-1 PASSed beside them (0432 mock).
  const servedByCache = /\b(cache|edge|cdn|varnish|fastly|akamai|cloudfront|cloudflare|squid)\b/i.test(String(headers['x-served-by'] ?? headers['served-by'] ?? ''));
  // x-served-by-cache/x-cache-served booleans and an hour-old
  // Last-Modified on a dynamic chat/health/mint JSON PASSed: the
  // boolean names were unjudged and Last-Modified was never even
  // captured (team3 0832 mock). res.json sets no Last-Modified;
  // a stale one means a static/cache layer answered. 600s grace
  // matches the Date tolerance.
  const lmMs = headers['last-modified'] === undefined ? null : Date.parse(String(headers['last-modified']));
  const staleLastModified = headers['last-modified'] !== undefined
    && (!Number.isFinite(lmMs) || Date.now() - lmMs > 600_000);
  return vercel.some((t) => ['hit', 'stale', 'prerender', 'revalidated'].includes(t))
    || cf.some((t) => ['hit', 'stale', 'revalidated', 'updating'].includes(t))
    // CloudFront 'RefreshHit from cloudfront' — hit preceded by
    // 'refresh', no boundary — PASSed (1832 mock).
    || other.some((v) => /(^|[\s:,_-])(refresh)?hit\b/.test(v) || /(^|[\s:,_-])(stale|updating)\b/.test(v))
    || (cacheHits !== undefined && cacheHits !== '' && String(cacheHits).trim() !== '0')
    // Warning is a list: '299 - "misc", 110 - "x"' — the stale
    // code in second position missed the ^ anchor (1832 mock).
    || /(^|,)\s*1(10|11|12)\b/.test(warning) || /response is stale|disconnected operation/.test(warning)
    || genericCache
    || staleDate || servedByCache || staleLastModified
    || (age !== undefined && age !== '' && (!/^\d+$/.test(String(age).trim()) || Number(age) > 0));
}

/** Duplicate JSON keys at ANY depth in the raw body. JSON.parse
 *  is last-wins, so {"response":"temporarily unavailable",
 *  "strategy":"emergency_redirect", ...clean payload} — and
 *  health {"status":"degraded","database":"disconnected",
 *  ...ok body}, mint {"tenantId":"other", ...real mint} —
 *  PASSed judged on the second copy only; res.json never emits
 *  duplicates, a body carrying them came from a smuggling/
 *  merging layer, not this API (team3 1632 mock). Nested
 *  duplicates PASSed too: composition {"leakageDetected":true,
 *  "leakageDetected":false}, policy strategy emergency->answer,
 *  checks.database status unavailable->healthy, checks.ops
 *  trustProxyTwoHops false->true (team3 1832 mock). */
export function hasDuplicateKeys(text) {
  if (typeof text !== 'string') return false;
  let i = 0;
  const skipWs = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const readString = () => { // text[i] === '"'; returns decoded or null
    const start = i;
    i++;
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '"') {
        i++;
        try { return JSON.parse(text.slice(start, i)); } catch { return null; }
      }
      i++;
    }
    return null;
  };
  // Returns true if a duplicate key exists at/below this value.
  const scanValue = () => {
    skipWs();
    if (text[i] === '"') { readString(); return false; }
    if (text[i] === '{') {
      i++;
      const keys = new Set();
      let dup = false;
      skipWs();
      if (text[i] === '}') { i++; return false; }
      for (;;) {
        skipWs();
        if (text[i] !== '"') return dup;
        const key = readString();
        if (key === null) return dup;
        if (keys.has(key)) dup = true;
        keys.add(key);
        skipWs();
        if (text[i] !== ':') return dup;
        i++;
        if (scanValue()) dup = true;
        skipWs();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') i++;
        return dup;
      }
    }
    if (text[i] === '[') {
      i++;
      let dup = false;
      skipWs();
      if (text[i] === ']') { i++; return false; }
      for (;;) {
        if (scanValue()) dup = true;
        skipWs();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') i++;
        return dup;
      }
    }
    while (i < text.length && text[i] !== ',' && text[i] !== '}' && text[i] !== ']') i++;
    return false;
  };
  return scanValue();
}
export const hasDuplicateTopLevelKeys = hasDuplicateKeys;

/** Widget-token mint verdict, or null. Mint status was never checked:
 *  a 500 mint carrying {token} — and a 200 mint with token:{...} /
 *  token:12345, coerced into the x-widget-token header — both PASSed
 *  a full stage against a mock that accepted anything (team3 2232).
 *  The real mint (widget.ts) always returns {token, tenantId,
 *  expiresIn:1800} as JSON; a 200 {token, expiresIn:0} with no
 *  tenantId and a text/html content-type PASSed too (team3 0232). */
/** Widget-token structure/payload verdict, or null. The real token
 *  (widget.ts generateWidgetToken) is base64url({tenantId,
 *  type:'widget', aud:origin, iat, exp:iat+1800}) + '.' + hex64 HMAC.
 *  Charset alone PASSed 'abc.def', an already-expired token, a token
 *  minted for a different tenant than the mint body claims, and a
 *  token bound to a different origin — all forwarded as
 *  x-widget-token against an accept-all mock (team3 0632). The
 *  payload segment is unsigned-readable by design; decoding it here
 *  judges binding/expiry, the server still verifies the HMAC.
 *  tenantId compares to the MINT BODY tenantId (both are the
 *  resolved id), never to the requested slug. */
export function widgetTokenReason(token, { tenantId, origin } = {}) {
  const bad = (why) => `widget token ${why} — not this API's mint, setup is wrong, not a load result`;
  if (typeof token !== 'string' || !token.trim()) return bad('is missing/not a string');
  const parts = token.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[0-9a-f]{64}$/.test(parts[1])) {
    return bad('is not JWT-shaped (base64url payload + hex64 signature)');
  }
  // Non-canonical base64url (pad bits flipped in the final char)
  // decoded to the same payload and PASSed; the real mint emits
  // canonical encoding (team3 0632 mock).
  if (Buffer.from(parts[0], 'base64url').toString('base64url') !== parts[0]) {
    return bad('payload segment is not canonical base64url');
  }
  let payload;
  const payloadText = Buffer.from(parts[0], 'base64url').toString('utf8');
  // Duplicate payload keys ({"tenantId":"other","type":"admin",
  // "tenantId":"t1","type":"widget",...}) PASSed last-wins; the
  // real mint signs JSON.stringify output, never duplicates
  // (team3 1832 mock).
  if (hasDuplicateKeys(payloadText)) return bad('payload carries duplicate JSON keys');
  try { payload = JSON.parse(payloadText); } catch { return bad('payload segment is not base64url JSON'); }
  // Extra payload keys (admin:true) PASSed; the real mint signs
  // exactly {tenantId,type,aud,iat,exp} (team3 1232 mock).
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || Object.keys(payload).some((k) => !['tenantId', 'type', 'aud', 'iat', 'exp'].includes(k))) {
    return bad('payload carries keys beyond tenantId/type/aud/iat/exp — not this API\'s mint');
  }
  if (payload.type !== 'widget') {
    return bad(`payload type=${JSON.stringify(payload?.type ?? null)} is not 'widget'`);
  }
  if (typeof payload.tenantId !== 'string' || !TENANT_ID_RE.test(payload.tenantId) || payload.tenantId.includes('..')) {
    return bad(`payload tenantId=${JSON.stringify(payload.tenantId ?? null)} is not a tenant id/slug`);
  }
  if (tenantId !== undefined && payload.tenantId !== tenantId) {
    return bad(`payload tenantId=${JSON.stringify(payload.tenantId)} != mint tenantId=${JSON.stringify(tenantId)} — token bound to a different tenant than the mint claims`);
  }
  if (origin !== undefined && payload.aud !== origin) {
    return bad(`payload aud=${JSON.stringify(payload.aud ?? null)} != origin ${JSON.stringify(origin)} — token bound to a different origin`);
  }
  const now = Math.floor(Date.now() / 1000);
  // Real mint TTL is exactly 1800s; an 86400s token beside
  // expiresIn:1800 PASSed (team3 0832 mock). 2100 allows clock
  // rounding, nothing like a day-long replayable token.
  if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)
      || payload.exp - payload.iat < 60 || payload.exp - payload.iat > 2_100) {
    return bad(`payload iat/exp (${JSON.stringify(payload.iat ?? null)}/${JSON.stringify(payload.exp ?? null)}) is not a sane TTL — real mint is 1800s`);
  }
  if (payload.iat > now + 300) return bad('payload iat is in the future — clock or mint is wrong');
  if (payload.exp - now < 60) return bad('is already expired (or dies within 60s) — stage would 401 mid-run, not a load result');
  // Reordered keys / spaced JSON decoded to the same payload and
  // PASSed; the real mint signs JSON.stringify({tenantId,type,
  // aud,iat,exp}) exactly (aud dropped when no origin) (0832).
  const canonicalPayload = { tenantId: payload.tenantId, type: payload.type,
    ...(payload.aud !== undefined ? { aud: payload.aud } : {}), iat: payload.iat, exp: payload.exp };
  if (payloadText !== JSON.stringify(canonicalPayload)) {
    return bad('payload JSON is not the canonical mint serialization');
  }
  return null;
}

export function mintReason(mint, origin) {
  // Cache-served mint (HIT/Age) PASSed: a replayed token response
  // is not the live mint answering (team3 0832 mock).
  if (isCacheServedHeaders(mint?.headers)) {
    return 'public-token mint was cache-served (cache HIT/STALE/Age header) — replayed response, not the live mint, setup is wrong, not a load result';
  }
  if (mint?.duplicateKeys) {
    return 'public-token mint body carries duplicate JSON keys — not this API\'s mint (res.json never duplicates), setup is wrong, not a load result';
  }
  if (!mint || mint.status !== 200) {
    return `public-token mint returned ${mint?.status ?? 'no response'} — tenant/origin setup is wrong, not a load result`;
  }
  // contentType null = header absent on a real response (res.json
  // always sets it); only undefined (unit fixture) is unjudged.
  // A headerless mint/health/chat PASSed (team3 1432 mock).
  if (mint.contentType === null || (mint.contentType != null && !isJsonContentType(mint.contentType))) {
    return `public-token mint returned content-type ${JSON.stringify(mint.contentType)} — not the JSON API, tenant/origin setup is wrong, not a load result`;
  }
  if (typeof mint.body?.token !== 'string' || !mint.body.token.trim()) {
    return 'public-token mint returned 200 without a non-empty string token — tenant/origin setup is wrong, not a load result';
  }
  if (typeof mint.body?.tenantId !== 'string' || !mint.body.tenantId.trim()) {
    return 'public-token mint returned 200 without a tenantId — token is not bound to a tenant, setup is wrong, not a load result';
  }
  if (mint.body.tenantId.length > 128 || !TENANT_ID_RE.test(mint.body.tenantId) || mint.body.tenantId.includes('..')) {
    return `public-token mint tenantId=${JSON.stringify(mint.body.tenantId)} is not a tenant id/slug — token bound to garbage, setup is wrong, not a load result`;
  }
  // error/success keys beside a token PASSed; real mint body is
  // exactly {token, tenantId, expiresIn} (team3 0832 mock).
  if (mint.body && ('error' in mint.body || 'code' in mint.body
      || ('success' in mint.body && mint.body.success !== true))) {
    return 'public-token mint 200 carries error/code/success-false keys — not this API\'s mint, setup is wrong, not a load result';
  }
  // degraded:true/note beside a token PASSed; real mint body is
  // exactly {token, tenantId, expiresIn} (team3 1032 mock).
  if (mint.body && Object.keys(mint.body).some((k) => !['token', 'tenantId', 'expiresIn'].includes(k))) {
    return 'public-token mint 200 carries keys beyond token/tenantId/expiresIn — not this API\'s mint, setup is wrong, not a load result';
  }
  if (!Number.isInteger(mint.body?.expiresIn) || mint.body.expiresIn < 60 || mint.body.expiresIn > 2_100) {
    return `public-token mint expiresIn=${JSON.stringify(mint.body?.expiresIn ?? null)} — real mint is 1800s; a dead, fractional, or effectively-never-expiring token is not this API's mint, setup is wrong, not a load result`;
  }
  // "not a jwt!!" (0432) and well-formed-but-wrong tokens (expired /
  // other tenant / other origin, 0632) both PASSed on charset alone.
  // Wrong/absent Access-Control-Allow-Origin PASSed: Node fetch
  // ignores CORS, but the browser widget cannot read a mint (or
  // chat) response whose ACAO is not its origin. Real publicCors
  // (index.ts origin:true) reflects the request origin exactly.
  // acao undefined = unit fixture, unjudged; null = real absent.
  if (origin !== undefined && mint.acao !== undefined && mint.acao !== origin) {
    return `public-token mint access-control-allow-origin=${JSON.stringify(mint.acao)} != origin ${JSON.stringify(origin)} — browser widget cannot read this mint, setup is wrong, not a load result`;
  }
  const tokenBad = widgetTokenReason(mint.body.token, { tenantId: mint.body.tenantId, origin });
  if (tokenBad) return `public-token mint ${tokenBad}`;
  // expiresIn must describe THIS token: expiresIn:1800 beside a
  // token whose exp-iat was 86400 PASSed (team3 0832 mock).
  try {
    const payload = JSON.parse(Buffer.from(mint.body.token.split('.')[0], 'base64url').toString('utf8'));
    // A replayed mint (iat 1700s ago, exp in 100s, expiresIn
    // 1800) PASSed: TTL math was self-consistent, the mint
    // simply was not fresh (team3 0432 mock). A fresh mint's
    // iat is now; 300s allows clock skew. Supplied tokens are
    // judged by suppliedTokenLifetimeReason, not here.
    if (Math.floor(Date.now() / 1000) - payload.iat > 300) {
      return `public-token mint token iat is ${Math.floor(Date.now() / 1000) - payload.iat}s old — a replayed/stale mint, not the live mint answering, setup is wrong, not a load result`;
    }
    if (payload.exp - payload.iat !== mint.body.expiresIn) {
      return `public-token mint expiresIn=${mint.body.expiresIn} != token TTL ${payload.exp - payload.iat}s — mint body does not describe this token, setup is wrong, not a load result`;
    }
  } catch { return 'public-token mint token payload unreadable — setup is wrong, not a load result'; }
  return null;
}

/** Origin shape, or an error string. --origin was only protocol-
 *  checked: credentials in it printed verbatim into the run log
 *  (same leak --base was fixed for) and a path origin is not an
 *  Origin header value at all (team3 0232 dry-run). */
export function originUrlError(origin) {
  let url;
  try { url = new URL(origin); } catch { return '--origin is not a valid URL (value not echoed: it may carry credentials)'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `--origin protocol ${url.protocol} is not http/https`;
  if (url.username || url.password) return '--origin must not carry credentials (they would print into the run log)';
  if (url.pathname !== '/' && url.pathname !== '') return `--origin path ${JSON.stringify(url.pathname)} — an Origin is scheme://host[:port] only`;
  if (url.search || url.hash) return '--origin must not carry a query string or fragment';
  if (url.port === '0') return '--origin port 0 — not a connectable origin, plan could never run';
  return null;
}

/** Tenant slug shape, or an error string. The tenant prints raw in
 *  the header and in the bound verdict line: a newline tenant
 *  forged a bare "ALL STAGES PASS (base=fake ...)" line into the
 *  log before any request was sent (team3 0232 dry-run). Real
 *  tenant ids/slugs are [A-Za-z0-9._-]. */
export const TENANT_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
export function tenantError(tenant) {
  if (!tenant) return null; // unset is refused separately, after dry-run
  // 'tenant-' / 'a..b' PASSed the charset check (team3 2232
  // dry-run); a slug ends alphanumeric and never doubles a dot.
  if (tenant.length > 128 || !TENANT_ID_RE.test(tenant) || tenant.includes('..')) {
    return `--tenant ${JSON.stringify(tenant)} is not a tenant id/slug ([A-Za-z0-9._-], max 128) — refusing to print it into the run log`;
  }
  return null;
}

/** Settle seconds, or null. Number('Infinity') passed the
 *  non-localhost `settle < 65` check (Infinity is not < 65) and
 *  setTimeout(Infinity) collapses to 1ms with a TimeoutOverflow
 *  warning — stage 10 would start inside the 20/min/IP limiter
 *  window while the log printed "waiting Infinitys" (team3 0032
 *  mock: full 5,10 run finished in 4.2s). Same for any settle
 *  whose ms overflow a signed 32-bit timer (>~24.8 days). */
export function parseSettleSeconds(raw) {
  // '0x41' Number()-parsed to the 65s gate settle (2232 dry-run).
  if (!/^\d+(\.\d+)?$/.test(String(raw).trim())) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_SETTLE_SECONDS) return null;
  return n;
}

/** Visitor-question shape, or an error string. A 5000-char
 *  --question PASSed a full stage: that measures a payload-size
 *  path, not the visitor pricing turn the gate describes, and
 *  control chars forge log lines (team3 0832 mock). */
export function questionError(question) {
  if (typeof question !== 'string' || !question.trim()) return '--question is blank — a verdict must describe a real visitor question';
  // '???' PASSed a dry-run plan (2232); punctuation is not a
  // visitor question a verdict can describe.
  if (!/[\p{L}\p{N}]/u.test(question)) return '--question carries no letter or digit — a verdict must describe a real visitor question';
  if (question.length > 2_000) return `--question is ${question.length} chars (max 2000) — the gate measures a visitor turn, not a payload flood`;
  if (/[\u0000-\u001f\u007f\u00ad\u034f\u180e\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(question) || /[A-Za-z0-9]\ufe0f/.test(question) || /[A-Za-z0-9][\u200c\u200d]/.test(question) || /[\u200c\u200d][A-Za-z0-9]/.test(question)) return '--question carries control/bidi-override characters — refusing to print/send it';
  return null;
}

/** Non-localhost gate binding, or an error string. A prod dry-run
 *  plan with --origin https://evil.example --question hi printed
 *  clean: the verdict line bound base/commit/tenant/stages but
 *  not the origin the token was bound to or the question asked,
 *  so a cheap greeting from a foreign origin could be recorded
 *  as the homepage pricing gate (team3 1032). The gate is the
 *  homepage tenant on the base origin answering the exact
 *  2026-12-20 failing question. Localhost smoke is unbound. */
export function gateBindingReason({ base, origin, question }) {
  if (isLocalhost(base)) return null;
  let baseOrigin;
  try { baseOrigin = new URL(base).origin; } catch { return '--base is not a valid URL'; }
  if (origin !== baseOrigin) {
    return `--origin ${JSON.stringify(origin)} != base origin ${JSON.stringify(baseOrigin)} — a non-localhost gate run must describe the homepage widget on the base origin, not a foreign embed`;
  }
  if (question !== DEFAULT_QUESTION) {
    return `--question ${JSON.stringify(question)} is not the gate question ${JSON.stringify(DEFAULT_QUESTION)} — a non-localhost verdict must describe the exact failing pricing turn, not a cheaper one`;
  }
  return null;
}

/** Mint tenant continuity across stages, or an error string.
 *  Stage-10 re-mint resolving to a different tenant PASSed: half
 *  the verdict described another tenant's pipeline (1032 mock). */
export function mintTenantReason(prevTenantId, nextTenantId) {
  if (prevTenantId && nextTenantId && prevTenantId !== nextTenantId) {
    return `public-token mint tenantId changed ${JSON.stringify(prevTenantId)} -> ${JSON.stringify(nextTenantId)} between stages — verdict would describe two tenants, setup is wrong, not a load result`;
  }
  return null;
}

/** Supplied-token lifetime vs the run, or an error string. A
 *  supplied token with 70s left passed the >=60s check, then
 *  expired inside stage 10 after the 65s settle — a 401 setup
 *  abort recorded as a load result (team3 1032). Minted tokens
 *  re-mint per stage; a supplied one cannot. */
export function suppliedTokenLifetimeReason(token, settleSeconds) {
  let payload;
  try { payload = JSON.parse(Buffer.from(String(token).split('.')[0], 'base64url').toString('utf8')); }
  catch { return 'supplied BURFLOW_LOAD_TOKEN payload unreadable — setup is wrong, not a load result'; }
  const remaining = payload.exp - Math.floor(Date.now() / 1000);
  const needed = settleSeconds + 180;
  if (!Number.isInteger(payload.exp) || remaining < needed) {
    return `supplied BURFLOW_LOAD_TOKEN expires in ${remaining}s but settle+stages need >=${needed}s — it would die mid-run; mint a fresh token or drop BURFLOW_LOAD_TOKEN so the harness mints per stage`;
  }
  return null;
}

/** TRUST_PROXY proven state, or an error string. Detailed health
 *  exposes checks.ops.trustProxyTwoHops (ship-stack ops batch),
 *  but the harness never captured/judged it: a prod run could
 *  PASS 5->10 while TRUST_PROXY!=2, because each stage alone is
 *  under the shared 20/min/IP limiter — the visitor limiter
 *  would still be broken (team3 1032 mock, trustproxy-false
 *  PASSed). Non-localhost verdicts require it proven true;
 *  localhost dev legitimately runs fewer hops. */
export function trustProxyReason(sample) {
  if (sample?.detailedChecks?.trustProxyTwoHops !== true) {
    return `health detailed checks.ops.trustProxyTwoHops=${JSON.stringify(sample?.detailedChecks?.trustProxyTwoHops ?? null)} — TRUST_PROXY=2 is not proven live on this instance (Vercel rewrite + Render edge); a stage PASS under a shared per-IP limiter is not the load gate. Set TRUST_PROXY=2 on the Render service, let the restart settle, rerun`;
  }
  return null;
}

const VALUE_FLAGS = ['--base', '--stages', '--question', '--tenant', '--origin', '--settle-seconds', '--expect-commit'];
const BOOL_FLAGS = ['--i-have-approval', '--dry-run', '--allow-cold'];

/** Strict CLI parse: { values, flags, error }. The old indexOf
 *  parse silently ignored unknown flags (--dryrun typo RAN the
 *  stage, 15 chats), ignored --flag=value entirely (--stages=1
 *  ran the default 5,10), took the first of duplicate flags
 *  (--stages 5 --stages 1 ran 5), and swallowed the next flag as
 *  a value (--tenant --stages 1 minted for tenant "--stages")
 *  — team3 0032 mock, all exit 0. */
export function parseCliArgs(args) {
  const values = {};
  const flags = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf('=');
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (BOOL_FLAGS.includes(name)) {
      if (eq > 0) return { error: `${name} takes no value` };
      if (flags.has(name)) return { error: `duplicate flag ${name}` };
      flags.add(name);
    } else if (VALUE_FLAGS.includes(name)) {
      if (name in values) return { error: `duplicate flag ${name}` };
      let value;
      if (eq > 0) {
        value = arg.slice(eq + 1);
      } else {
        value = args[i + 1];
        if (value === undefined || value.startsWith('--')) {
          return { error: `${name} needs a value (got ${value === undefined ? 'end of args' : value})` };
        }
        i++;
      }
      values[name] = value;
    } else {
      return { error: `unknown argument ${JSON.stringify(arg)} — refusing to guess (a typo must never run a load stage)` };
    }
  }
  return { values, flags, error: null };
}

/** Base URL shape, or an error string. Credentials in the base
 *  were printed verbatim into the run log (team3 0032 dry-run:
 *  base=http://user:secretpass123@...), and a path/query/fragment
 *  base silently produced /api paths under the wrong prefix. */
export function baseUrlError(base) {
  let url;
  try { url = new URL(base); } catch { return '--base is not a valid URL (value not echoed: it may carry credentials)'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `--base protocol ${url.protocol} is not http/https`;
  if (url.username || url.password) return '--base must not carry credentials (they would print into the run log)';
  if (url.pathname !== '/' && url.pathname !== '') return `--base path ${JSON.stringify(url.pathname)} — the API mounts at /api on the origin root`;
  if (url.search || url.hash) return '--base must not carry a query string or fragment';
  if (url.port === '0') return '--base port 0 — not a connectable base, plan could never run (team3 0032 dry-run)';
  return null;
}

/** Per-turn identity. Session AND idempotency key must be unique
 *  per stage: stage 10 reused stage 5's sessions with the same
 *  turnIndex keys, so 10 (session, key) pairs repeated — against
 *  the real DB unique index on messages(conversation_id,
 *  idempotency_key) those user-message inserts throw, the turn
 *  answers persistence-degraded, and the harness still PASSed
 *  (team3 0032 mock: dupSessionKeyPairs=10 of 33). Fresh sessions
 *  per stage also keep stage 10 visitors, not returning stage-5
 *  conversations with grown history. */
export function turnIdentity(runId, stage, workerId, turnIndex) {
  return {
    sessionId: `loadtest-${runId}-s${stage}-${workerId}`,
    idempotencyKey: `loadtest-${runId}-s${stage}-${turnIndex}`,
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

// Unavailable-bubble phrasing (mirrors turn-signals UNAVAILABLE_PATTERNS).
// A 200 carrying this text WITHOUT isFallback counted as grounded and
// PASSed a stage where every visitor got the unavailable bubble
// (team3 2032 mock).
export const UNAVAILABLE_PATTERNS = [
  /temporarily unavailable/i,
  /service is (currently )?unavailable/i,
  // 'Service unavailable right now. Please try again.' PASSed:
  // no 'is', and try-again without a time qualifier (2032).
  /\bservice unavailable\b/i,
  /\b(currently|temporarily) unavailable\b/i,
  /\bunavailable right now\b/i,
  /\bplease try again\b/i,
  /\btry again later\b/i,
  /please try again (in a (moment|few minutes)|shortly|later)/i,
  /abhi (service|system) (dastiyab|available) nahi/i,
  // 'Our service is down right now. We are experiencing
  // technical difficulties.' PASSed (2232 mock).
  /\b(service|system|chat|assistant) is (currently |temporarily )?(down|offline)\b/i,
  /technical difficulties/i,
  /experiencing (technical )?(difficulties|issues|problems)/i,
  /something went wrong/i,
  /\ban error occurred\b/i,
  /\bretry (later|in a (moment|few minutes))\b/i,
  // Maintenance/high-demand/overload wording PASSed (0032 mock).
  /\bunder maintenance\b/i,
  /\bmaintenance (mode|window)\b/i,
  /experiencing high (demand|traffic|load)/i,
  /\b(system|service|chat|assistant) is (currently )?(overloaded|busy|at capacity)\b/i,
  /\btoo many requests\b/i,
  /\b(be back|back) soon\b/i,
  // Outage/having-trouble/couldn't-process/please-retry PASSed
  // (team3 0232 mock).
  /\b(outage|service interruption)\b/i,
  /having trouble (right now|processing|connecting|loading|reaching)/i,
  /\b(couldn'?t|could not|unable to) process\b/i,
  /\bplease retry\b/i,
  /\b(temporarily|currently) (down|offline)\b/i,
  /\brunning into (issues|problems|trouble)\b/i,
  /\bgateway timeout\b/i,
  /\brequest (failed|timed out)\b/i,
  // Snag/broken-on-our-end/unable-to-respond/generation-failed
  // PASSed (team3 0432 mock).
  /\bhit a snag\b/i,
  /\b(broken|not working) on our end\b/i,
  /\bunable to respond\b/i,
  /\b(response )?generation failed\b/i,
  // Glitch/taking-a-break/not-right-on-our-side/wires-crossed
  // PASSed (team3 0632 mock).
  /\bran into a glitch\b/i,
  /\b(chat|assistant|service) is taking a break\b/i,
  /\bnot right on our (side|end)\b/i,
  /\bwires got crossed\b/i,
  // Not-working-right-now / servers-having-a-moment / team-
  // notified / check-back PASSed (team3 0832 mock).
  /\bnot working right now\b/i,
  /\bservers? (are|is) having a moment\b/i,
  /\bteam has been notified\b/i,
  /\bcheck back in a (little while|bit)\b/i,
  // Hang-tight / having-a-hiccup / bear-with-us / give-it-
  // another-go PASSed (team3 1032 mock).
  /\bhang tight\b/i,
  /\bhaving a hiccup\b/i,
  /\bbear with us\b/i,
  /\bgive it another go\b/i,
  // Didn't-go-through / swamped / reconnecting / please-resend
  // PASSed (team3 2026-12-23 1232 mock).
  /\bdidn'?t go through\b/i,
  /\b(a bit |really |so )?swamped\b/i,
  /\breconnecting\b/i,
  /\bplease resend\b/i,
  // Temporarily-closed / come-back-later / try-us-again /
  // taking-a-short-break PASSed (team3 2026-12-23 1432 mock).
  /\btemporarily closed\b/i,
  /\bcome back later\b/i,
  /\btry us again\b/i,
  /\btaking a (short )?break\b/i,
  // Paused-while-we-deploy-an-update PASSed (team3
  // 2026-12-23 1632 mock).
  /\bchat is paused\b/i,
  /\bpaused while we (deploy|update|upgrade)\b/i,
  // Offline-for-scheduled-upgrades / back-shortly PASSed
  // (team3 2026-12-23 1832 mock).
  /\boffline for (scheduled )?(upgrades|maintenance)\b/i,
  /\bback shortly\b/i,
  // Service-disruption / please-hold-on PASSed (team3
  // 2026-12-23 2032 mock).
  /\bservice disruption\b/i,
  /\bplease hold on\b/i,
  // Experiencing-a-backlog / all-lines-busy / wait-in-the-queue
  // PASSed (team3 2026-12-24 0232 mock).
  /experiencing a backlog/i,
  /\ball lines are busy\b/i,
  /\bwait in the queue\b/i,
  // Experiencing-delays / all-agents-assisting / at-full-
  // capacity PASSed (team3 2026-12-24 0432 mock).
  /experiencing delays/i,
  /\ball (our )?agents are (currently )?(assisting|busy)\b/i,
  /\bat full capacity\b/i,
  // Wait-times-longer / stretched-thin / leave-a-message PASSed
  // (team3 2026-12-24 0632 mock).
  /\bwait times are longer than usual\b/i,
  /\bstretched thin\b/i,
  /\bleave a message and we'?ll get back\b/i,
];

// Template/serialization leaks in the answer text: a stage of
// 'Starter is {{price}}/month (undefined, NaN) [object Object]'
// counted grounded — visitors got a broken template, not a price
// (team3 1432 mock).
export const TEMPLATE_LEAK_PATTERNS = [
  /\{\{[^}]+\}\}/, /\$\{[^}]+\}/, /\[object Object\]/,
  /\bundefined\b/, /\bNaN\b/, /lorem ipsum/i, /\b(TODO|FIXME)\b/,
  // Single-brace {price}, printf %s, [object Promise], Infinity
  // PASSed beside the double-brace/object-Object checks (2032).
  /\{[A-Za-z_][\w.]*\}/, /%[sdif]\b/, /\[object \w+\]/, /\bInfinity\b/,
  // {0}, %(price)s, %1$s, __PRICE__, [insert price] PASSed (2232).
  /\{\d+\}/, /%\([^)]+\)[sdif]/, /%\d+\$[sdif]/,
  /\b__[A-Z][A-Z0-9_]{2,}__\b/, /\[(insert|enter) [^\]]{1,40}\]/i,
  // Unclosed {{price / ${price and TBD/PRICE_HERE PASSed (0032).
  /\{\{(?![^}]*\}\})/, /\$\{(?![^}]*\})/,
  /\bTBD\b/, /\b[A-Z][A-Z0-9]*_HERE\b/,
  // EJS <%= price %>, null literal, [[price]] and <price>
  // placeholders PASSed (team3 0232 mock).
  /<%/, /\[\[[^\]]+\]\]/, /\bnull\b/, /<(price|amount)>/i,
  // $PRICE / %PRICE% / [PRICE] / @@PRICE@@ PASSed beside the
  // {{price}}/<price> checks (team3 0432 mock). Token-specific
  // so a real "$29" / currency code never trips it.
  /\$(PRICE|AMOUNT|COST|TOTAL)\b/, /%[A-Z][A-Z0-9_]{2,}%/,
  /\[(PRICE|AMOUNT|COST|TOTAL)\]/, /@@[A-Z][A-Z0-9_]{2,}@@/,
  // #PRICE# / ~PRICE~ / PRICE_PLACEHOLDER / **PRICE** PASSed
  // (team3 0632 mock). Token-specific, real amounts never trip.
  /#(PRICE|AMOUNT|COST|TOTAL)#/, /~(PRICE|AMOUNT|COST|TOTAL)~/,
  /\b[A-Z][A-Z0-9]*_PLACEHOLDER\b/, /\*\*(PRICE|AMOUNT|COST|TOTAL)\*\*/,
  // :price (Laravel), _PRICE_, USD_PRICE and {price:usd} PASSed
  // (team3 0832 mock). Token-specific, real amounts never trip.
  /:(price|amount|cost|total)\b/i, /\b_(PRICE|AMOUNT|COST|TOTAL)_\b/,
  /\b(USD|EUR|GBP|AUD|CAD|NZD|PKR|INR|AED)_(PRICE|AMOUNT|COST|TOTAL)\b/,
  /\{(price|amount|cost|total):[a-z]+\}/i,
  // << PRICE >> / |PRICE| / __price__ / price_placeholder /
  // { price } PASSed (team3 1032 mock). Token-specific.
  /<<\s*(price|amount|cost|total)\s*>>/i,
  /\|(PRICE|AMOUNT|COST|TOTAL)\|/,
  /\b__(price|amount|cost|total)__\b/i,
  /\b(price|amount|cost|total)_placeholder\b/i,
  /\{\s*(price|amount|cost|total)\s*\}/i,
  // \u00abPRICE\u00bb / \u2039price\u203a / \u00a4PRICE\u00a4 /
  // %%price%% / &lt;price&gt; PASSed (team3 2026-12-23 1232
  // mock). Token-specific, real amounts never trip.
  /\u00ab\s*(price|amount|cost|total)\s*\u00bb/i,
  /\u2039\s*(price|amount|cost|total)\s*\u203a/i,
  /\u00a4(PRICE|AMOUNT|COST|TOTAL)\u00a4/,
  /%%(price|amount|cost|total)%%/i,
  /&lt;\s*(price|amount|cost|total)\s*&gt;/i,
  // Make $(PRICE)/$(price), ICU {price,number} and Go %[1]s
  // PASSed (team3 2026-12-23 1432 mock). Token-specific.
  /\$\((price|amount|cost|total)\)/i,
  /\{(price|amount|cost|total)\s*,[^}]*\}/i,
  /%\[\d+\][sdif]/,
  // $price$ / |price| / ~price~ lowercase, ^PRICE^ and
  // single-asterisk *PRICE* PASSed (team3 2026-12-23 1632
  // mock). Uppercase-only for ^/* so italic *price* prose
  // stays grounded.
  /\$(price|amount|cost|total)\$/i,
  /\|(price|amount|cost|total)\|/i,
  /~(price|amount|cost|total)~/i,
  /\^(PRICE|AMOUNT|COST|TOTAL)\^/,
  /\*(PRICE|AMOUNT|COST|TOTAL)\*/,
  // \u00a3PRICE\u00a3 / \u00a5PRICE\u00a5 / \u20b9PRICE\u20b9 /
  // \u00a2PRICE\u00a2 and lowercase \u00a4price\u00a4 PASSed
  // (team3 2026-12-23 1832 mock). Real \u00a329 amounts fine.
  /[\u00a3\u00a5\u20b9\u00a2](PRICE|AMOUNT|COST|TOTAL)[\u00a3\u00a5\u20b9\u00a2]/,
  /\u00a4(price|amount|cost|total)\u00a4/i,
  // Smarty {$price}, Template-Toolkit [% price %], +PRICE+ and
  // \u00a7PRICE\u00a7 PASSed (team3 2026-12-23 2032 mock).
  /\{\$(price|amount|cost|total)\}/i,
  /\[%\s*(price|amount|cost|total)\s*%\]/i,
  /\+(PRICE|AMOUNT|COST|TOTAL)\+/,
  /\u00a7(price|amount|cost|total)\u00a7/i,
  // Razor @Model.Price/@price, Velocity $price and printf
  // %(price).2f PASSed (team3 2026-12-24 0232 mock).
  // Token-specific; '@pricing' and a real '$29' never trip it.
  /@(?:model\.)?(price|amount|cost|total)\b/i,
  /\$(price|amount|cost|total)\b/i,
  /%\([^)]+\)[#0\- +]*\d*(\.\d+)?[sdif]/,
  // printf %.2f/%5.2f, Python/Rust {price:.2f} and Go %v/%q
  // PASSed: %[sdif] needed the letter immediately after %
  // and {price:...} only allowed letter format specs
  // (team3 2026-12-24 0432 mock).
  /%(?:\.\d+|\d+(?:\.\d+)?)?[feEgG]\b/,
  /%[#0\- +]*\d+(\.\d+)?[sdif]/,
  /\{(price|amount|cost|total):[^}]*\}/i,
  /%[vqxXbt]\b/,
  // C# {0:C} / {0,number}, Jinja {% price %} and Rust {:>10.2}
  // PASSed beside the {0}/{price} checks (2026-12-24 0632 mock).
  /\{\d+:[^}]*\}/, /\{\d+,[a-z]+[^}]*\}/, /\{%/,
  /\{:[^}]*\d[^}]*\}/,
];

// Refusal phrasing with no price/amount anywhere: "I don't know.
// I can't help with pricing questions." strategy=answer counted
// grounded — a stage of refusals PASSed the pricing gate (1632
// mock). A refusal beside an actual amount ("I don't know your
// usage, Starter is $29") and KB-gap clarifiers (no refusal
// phrasing) stay grounded, per the 1232 clarify decision.
export const REFUSAL_PATTERNS = [
  /\bi (don'?t|do not) know\b/i,
  /\bi (can'?t|cannot|can not) (help|answer|assist|provide)\b/i,
  /\bunable to (answer|help|assist)\b/i,
  /\bi don'?t have (that|the|any) information\b/i,
  // Deflection with no amount PASSed the pricing gate: "I'm not
  // sure about pricing. Please contact our sales team..." and
  // "Sorry, pricing information is not available right now."
  // strategy=answer (team3 1832 mock). Amount guard below keeps
  // "not sure of your usage, Starter is $29" grounded.
  /\bi'?m not sure\b/i,
  /\b(contact|reach out to|talk to) (our |the )?(sales|support) team\b/i,
  /\bpricing (information )?(is )?(not available|unavailable)\b/i,
  // 'Pricing details are unavailable. I cannot share pricing
  // details; please check our website for pricing.' PASSed
  // (2032). Amount guard below keeps priced answers grounded.
  /\bpricing (details|info|information)? ?(are|is)? ?(not available|unavailable)\b/i,
  /\bi (can'?t|cannot|can not) (share|disclose|give|tell)\b/i,
  /\bunable to (share|provide|disclose)\b/i,
  /\b(check|visit|see) (our|the) website for pricing\b/i,
  /\bno pricing (information|details)\b/i,
  /\bsorry,? (but )?i\b/i,
  // 'Pricing is not disclosed. Prices are available on request
  // — ask our team for a quote.' PASSed (2232 mock).
  /\bpricing (is )?(not disclosed|not published|undisclosed)\b/i,
  /\b(we|i) (don'?t|do not) (publish|disclose|share) (our )?pricing\b/i,
  /\b(prices|pricing) (are|is) available on request\b/i,
  /\b(ask|contact|request) (our|the) team for a quote\b/i,
  /\brequest a quote\b/i,
  /information (isn'?t|is not) available to me/i,
  /\bno information (is )?available\b/i,
  // Confidential/contact-us/upon-request deflection PASSed (0032).
  /\bpricing is confidential\b/i,
  /\b(contact|email|message) us for (pricing|a quote|prices)\b/i,
  /\b(prices|pricing) (are|is) available upon request\b/i,
  /\b(we|i) (don'?t|do not) (list|show|display) (our )?(prices|pricing)\b/i,
  /\b(speak|talk) to (our |the )?sales\b/i,
  /information is (internal|confidential)\b/i,
  /\bpricing (depends|varies)\b/i,
  // It-depends/customized/find-pricing-on-website/contact-sales
  // deflection PASSed (team3 0232 mock). Amount guard below
  // keeps priced answers grounded.
  /\bit depends\b/i,
  /\bpricing is (customized|customised|custom|tailored|quote-based)\b/i,
  /\b(custom|tailored|quote-based) pricing\b/i,
  /\b(find|see|view) (our |the )?pricing on (our|the) website\b/i,
  /\bpricing (is )?on (our|the) website\b/i,
  /\bcontact sales\b/i,
  /\breach out for (a quote|pricing)\b/i,
  /\bi don'?t have (pricing|price) information\b/i,
  /\bfor pricing,? (please )?(visit|see|check)\b/i,
  // Gated pricing PASSed: "Pricing isn't public — sign up to
  // see pricing, or book a demo to see our prices. We keep
  // pricing private" (team3 0432 mock). Amount guard below
  // keeps priced answers grounded.
  /\bpricing (isn'?t|is not) public\b/i,
  /\b(sign up|create an account|register) to (see|view) (our )?(pricing|prices)\b/i,
  /\bbook a demo to see (our )?(pricing|prices)\b/i,
  /\b(keep|keeping) (our )?pricing private\b/i,
  /\bpricing is (private|shared during a demo)\b/i,
  /\b(pricing|prices) (are|is) available after (sign ?up|registration)\b/i,
  // Qualified-leads/discovery-call/brochure gating PASSed
  // (team3 0632 mock). Amount guard below keeps priced
  // answers grounded.
  /\bonly shared with qualified\b/i,
  /\bshare (our )?pricing (during|on|after)\b/i,
  /\bpricing (during|on) a (discovery )?call\b/i,
  /\b(pricing|prices) in (our|the) brochure\b/i,
  // Scoped-per-project / walk-you-through-pricing / after-a-
  // consultation / prepare-a-proposal gating PASSed (0832 mock).
  // Amount guard below keeps priced answers grounded.
  /\bcosts? (are|is) scoped\b/i,
  /\bwalk you through (our )?pricing\b/i,
  /\bpricing after a consultation\b/i,
  /\bprepare a proposal\b/i,
  // Rates-vary / speak-with-an-advisor / tailored-quote /
  // can't-give-a-ballpark gating PASSed (1032 mock). Amount
  // guard below keeps priced answers grounded.
  /\brates vary\b/i,
  /\bspeak with an advisor\b/i,
  /\btailored quote\b/i,
  /\bballpark\b/i,
  // Fees-determined / scoping-call / formal-quotation gating
  // PASSed (team3 2026-12-23 1232 mock). Amount guard below
  // keeps priced answers grounded.
  /\bfees are determined\b/i,
  /\bscoping call\b/i,
  /\bformal quotation\b/i,
  // Bespoke-quote / price-on-application / get-in-touch /
  // price-list gating PASSed (team3 2026-12-23 1432 mock).
  // Amount guard below keeps priced answers grounded.
  /\b(bespoke|price on application|pricing on application)\b/i,
  /\bget in touch for (pricing|prices|a quote)\b/i,
  /\b(contact|email|message) us for a price list\b/i,
  // Quoted-individually / come-back-with-numbers gating
  // PASSed (team3 2026-12-23 1632 mock). Amount guard below
  // keeps priced answers grounded.
  /\b(rates|prices|pricing) are quoted individually\b/i,
  /\bcome back with (numbers|pricing|prices|a quote)\b/i,
  // Pricing-shared-once-we-understand / priced-after-a-
  // discovery-session gating PASSed (team3 2026-12-23 1832
  // mock). Amount guard below keeps priced answers grounded.
  /\bpricing is shared (once|when|after)\b/i,
  /\bpriced after a (discovery|scoping) (session|call)\b/i,
  // Investment-discussed-privately / talk-numbers gating PASSed
  // (team3 2026-12-23 2032 mock). Amount guard keeps priced
  // answers grounded.
  /\binvestment is discussed\b/i,
  /\b(talk|discuss) numbers\b/i,
  // Quoted-per-engagement / commercial-terms-agreed gating
  // PASSed (team3 2026-12-24 0232 mock). Amount guard keeps
  // priced answers grounded.
  /\bquoted per engagement\b/i,
  /\bcommercial terms are agreed\b/i,
  // Priced-individually / fees-depend-on-scope / rates-after-
  // assessment gating PASSed (team3 2026-12-24 0432 mock).
  // Amount guard keeps priced answers grounded.
  /\bpriced individually\b/i,
  /\bfees depend on\b/i,
  /\brates are provided after\b/i,
  // Costed-case-by-case / share-figures-once-scoped gating
  // PASSed (team3 2026-12-24 0632 mock). Amount guard keeps
  // priced answers grounded.
  /\b(costed|priced|quoted) case[ -]by[ -]case\b/i,
  /\bshare figures\b/i,
  /\bonce we'?ve scoped\b/i,
];
export function isRefusalAnswer(response) {
  return typeof response === 'string'
    && REFUSAL_PATTERNS.some((re) => re.test(response))
    && !/\$\s?\d/.test(response) && !/\b\d+\s*(usd|dollars?)\b/i.test(response);
}

// Dangerous markup/links inside the answer text: markdown
// [x](javascript:...) / [x](//evil.example), <script>/<iframe>,
// onerror= handlers PASSed beside a clean price — cta/citation/
// card links were judged, the response body was not (1632 mock).
export const DANGEROUS_RESPONSE_PATTERNS = [
  /\]\(\s*(javascript|data|vbscript|file|blob):/i,
  /\]\(\s*\/\/[^\s)]+\)/,
  // Angle-bracket destination [x](<javascript:...>) and
  // reference definitions [m]: //evil.example PASSed (1832).
  /\]\(\s*<\s*(javascript|data|vbscript|file|blob):/i,
  /\]\(\s*<\s*\/\/[^\s>]+>/,
  /^\s*\[[^\]]+\]:\s*<?\s*(javascript|data|vbscript|file|blob):/im,
  /^\s*\[[^\]]+\]:\s*\/\/[^\s]+/m,
  /<\s*(script|iframe|object|embed|form|applet|frame|frameset|bgsound|keygen|isindex|layer)\b/i,
  // Unquoted handlers/href (<svg onload=alert(1)>,
  // <a href=javascript:...>) PASSed — quotes were required.
  /\bon\w+\s*=/i,
  /href\s*=\s*["']?\s*(javascript|data|vbscript|file|blob):/i,
  // Entity-encoded href="&#106;avascript:...", tab-split
  // href="java<TAB>script:..." (browsers strip the tab), and
  // formaction/src/action javascript: PASSed (2032).
  /(href|src|action|formaction|xlink:href)\s*=\s*["']?\s*(&#\d+;?|&#x[0-9a-f]+;?)/i,
  /(href|src|action|formaction)\s*=\s*["']?\s*(javascript|data|vbscript|file|blob):/i,
  /\b(java|vb)[\t\n\r]script\s*:/i,
  /<\s*(javascript|vbscript):/i,
  // Entity mid-value href="java&#115;cript:...", meta refresh,
  // <base href>, and srcset javascript: PASSed (2232 mock).
  /(href|src|action|formaction|srcset|xlink:href)\s*=\s*["']?[^\s"'>]*&#(x[0-9a-f]+|\d+);?/i,
  /\]\([^)]*&#(x[0-9a-f]+|\d+);?[^)]*\)/i,
  /<\s*meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh/i,
  /<\s*base\b/i,
  /(srcset|poster|background|ping)\s*=\s*["']?\s*(javascript|data|vbscript|file|blob):/i,
  // style="background:url(javascript:...)" PASSed — style
  // attributes were never judged (team3 0232 mock).
  /\bstyle\s*=\s*["'][^"']*url\s*\(/i,
  // <link>/<style>@import and named-entity hrefs (java&Tab;script:,
  // javascript&colon;) PASSed — only numeric entities were judged
  // (team3 0032 mock).
  /<\s*(link|style|title|textarea|xmp|plaintext|noembed|noscript)\b/i,
  /(href|src|action|formaction|srcset|xlink:href)\s*=\s*["']?[^\s"'>]*&[A-Za-z][A-Za-z0-9]+;/i,
  /\]\([^)]*&[A-Za-z][A-Za-z0-9]+;[^)]*\)/i,
  // Tracking ping=, formaction to an external submit target,
  // and raw form controls (<button>/<input>/<select>) PASSed
  // beside a clean price (team3 0432 mock). A real answer
  // carries none of these; booking CTAs are structured fields.
  /\b(ping|formaction)\s*=/i,
  /<\s*(button|input|select|option)\b/i,
  // Dialog/details/label/fieldset/output/animate markup PASSed
  // beside a clean price (team3 0632 mock).
  /<\s*(dialog|details|summary|label|fieldset|legend|output|datalist|progress|meter|animate|set)\b/i,
  // Autoplaying audio/video, source/track and image-map
  // area/map markup PASSed beside a clean price (0832 mock).
  /<\s*(audio|video|source|track|map|area)\b/i,
  // Tracking <img> pixel, <picture>, <canvas> and inline <svg>
  // PASSed beside a clean price (team3 1032 mock). Product
  // imagery is structured productCards, never answer HTML.
  /<\s*(img|picture|canvas|svg)\b/i,
  // MathML + structural HTML (article/header/nav/section/
  // figure/aside/footer/address) PASSed beside a clean price
  // (team3 2026-12-23 1232 mock). Answers are markdown prose;
  // page structure is the widget's, never the answer's.
  /<\s*(math|article|section|header|footer|nav|aside|figure|figcaption|address)\b/i,
  // Markdown tracking image, private/credentialed markdown link
  // destinations, and raw heading/table/list/anchor HTML PASSed
  // beside a clean price (team3 2026-12-23 1432 mock). Product
  // imagery is structured productCards; links are markdown to
  // public tenant pages, never loopback/metadata/credentialed.
  /!\[[^\]]*\][([]/,
  /\]\(\s*<?\s*https?:\/\/(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0)\b/i,
  /\]\(\s*<?\s*https?:\/\/[^\s/@)]+@/i,
  /^\s*\[[^\]]+\]:\s*<?\s*https?:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/im,
  /<\s*(h[1-6]|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|blockquote|pre|hr|a)\b/i,
  /<[^>]*\bautoplay\b/i,
  // Raw div/span/p/strong/br/code layout HTML and a private
  // autolink <https://127.0.0.1/admin> PASSed beside a clean
  // price (team3 2026-12-23 1632 mock). Answers are markdown
  // prose; layout is the widget's, never the answer's.
  /<\s*(div|span|p|br|strong|em|b|i|u|small|sub|sup|code|main)\b/i,
  /<\s*https?:\/\/(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)\b/i,
  /<\s*https?:\/\/[^\s/@>]+@/i,
  // Raw mark/abbr/cite/q/time/kbd/del/ins inline HTML and a
  // dash-form wildcard-DNS markdown destination
  // [x](https://10-0-0-5.sslip.io/...) PASSed beside a clean
  // price (team3 2026-12-23 1832 mock).
  /<\s*(mark|abbr|cite|q|time|kbd|samp|var|del|ins|wbr|bdi|bdo|ruby|rt|rp|dfn|data|s|tt|strike|acronym|big|center|font)\b/i,
  /\]\(\s*<?\s*https?:\/\/[^/\s)]*\.(nip\.io|sslip\.io|xip\.io|lvh\.me|localtest\.me|local\.gd|vcap\.me|fuf\.me)\b/i,
  /<\s*https?:\/\/[^/\s>]*\.(nip\.io|sslip\.io|xip\.io|lvh\.me|localtest\.me|local\.gd|vcap\.me|fuf\.me)\b/i,
  // Raw marquee/blink/dl/template/slot/search/menu/hgroup/
  // listing/nobr markup and a dev-tunnel markdown destination
  // PASSed beside a clean price (team3 2026-12-23 2032 mock).
  /<\s*(marquee|blink|dl|dt|dd|template|slot|search|menu|hgroup|listing|nobr|spacer|multicol|nextid|rb|rtc|annotation-xml|foreignobject)\b/i,
  /\]\(\s*<?\s*https?:\/\/[^/\s)]*\.(ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|serveo\.net|localhost\.run)\b/i,
  /<\s*https?:\/\/[^/\s>]*\.(ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|serveo\.net|localhost\.run)\b/i,
  // Raw basefont/dir/noframes/ilayer/portal/fencedframe markup
  // and ftp/intent/market markdown destinations PASSed beside a
  // clean price (team3 2026-12-24 0232 mock).
  /<\s*(basefont|dir|noframes|ilayer|nolayer|portal|fencedframe)\b/i,
  /\]\(\s*<?\s*(ftp|intent|market):/i,
  // Raw html/head/body/meta/comment/image markup and magnet/
  // view-source markdown destinations PASSed beside a clean
  // price (team3 2026-12-24 0432 mock). Answers are markdown
  // prose; document structure is the widget's, never the
  // answer's, and a magnet/view-source link is never a
  // tenant source a visitor should tap.
  /<\s*(html|head|body|meta|comment|image)\b/i,
  /\]\(\s*<?\s*(magnet|view-source|chrome|ssh|ws|wss):/i,
  // Raw menuitem/command/shadow markup and sms/telnet/gopher
  // markdown destinations PASSed beside a clean price
  // (team3 2026-12-24 0632 mock). The widget only opens
  // http/https/mailto/tel, so those links are dead too.
  /<\s*(menuitem|command|shadow|content|element)\b/i,
  /\]\(\s*<?\s*(sms|telnet|gopher|geo|bitcoin|about|feed|news|nntp|dict|ldap):/i,
];

// Intercept strategies that answer WITHOUT the brain pipeline
// (chat.ts crisis/opt-out/emergency/diagnosis/store-booking-block/
// takeover paths carry no isFallback flag): a stage of cheap
// intercepts PASSed as grounded load although the pipeline/DB/LLM
// path under test never ran (team3 0032 mock: 15/15
// emergency_redirect, stage PASS). Any *_fallback / *_redirect
// strategy is likewise not a grounded answer.
export const NON_ANSWER_STRATEGIES = new Set([
  'crisis_redirect', 'emergency_redirect', 'diagnosis_redirect',
  'opt_out', 'booking_not_available', 'human_takeover', 'human_handoff',
  'error_fallback', 'deadline_fallback',
]);

export function isNonAnswerStrategy(strategy) {
  return typeof strategy === 'string'
    && (NON_ANSWER_STRATEGIES.has(strategy) || /_(fallback|redirect)$/.test(strategy));
}

// Every strategy a grounded turn can carry: orchestrator Strategy
// union (types.ts) minus human_handoff, plus chat.ts booking/db
// paths. An unknown snake_case strategy ('banana') PASSed as
// grounded — snake_case shape is not evidence the brain pipeline
// ran (team3 0632 mock).
export const GROUNDED_STRATEGIES = new Set([
  'answer', 'educate', 'clarify',
  'retrieve_knowledge', 'qualify', 'trust_building',
  'objection_handling', 'buying_discussion', 'booking',
  'action_execution', 'cta',
  'booking_request', 'db_record',
]);
// greeting / repair_confusion / close_conversation were grounded:
// a stage of "Hi, how can I help?" — and the brain-threw repair
// reply, whose isFallback flag chat.ts never puts in the payload —
// PASSed the pricing gate without answering it (team3 1232 mock).

// ConversationMood union (types.ts); stage = ConversationStage
// union + chat.ts intercept stages + brain funnelStage values.
export const KNOWN_MOODS = new Set([
  'positive', 'neutral', 'confused', 'frustrated', 'skeptical',
  'angry', 'hesitant', 'humorous', 'appreciative',
]);
export const KNOWN_STAGES = new Set([
  'greeting', 'rapport', 'discovery', 'education', 'evaluation',
  'qualification', 'buying_discussion', 'objection_handling',
  'closing', 'booking', 'action_execution',
  'store', 'interest', 'purchase_intent',
]);
// Intercept/finished stages (crisis/opt_out/emergency/safety/
// handoff/human_handoff/finished) beside a grounded strategy
// PASSed — those stages only accompany non-answer paths (1232).

/** A grounded turn: string answer, no fallback/takeover/unavailable.
 *  response:{...} / response:123 stringified to "[object Object]" /
 *  "123" and counted grounded before (team3 2032 mock). A 200 that
 *  also carries error/code (e.g. spend-cap shape at 200) counted
 *  grounded too — the real grounded payload has neither (team3 2232).
 *  Every real chat payload also echoes sessionId + conversationId
 *  (chat.ts, all paths); a 200 echoing someone else's session with
 *  no conversationId (cached/replayed/wrong-service body) counted
 *  grounded before (team3 0032 mock). */
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Core payload shape every real grounded/intercept path carries
 *  (chat.ts main, booking_request, db_record, emergency, blocked,
 *  opt_out): mood/stage strings, finite trustScore/latencyMs,
 *  composition/policy objects, quickReplies array. A stripped
 *  {response,sessionId,conversationId,strategy} body — no latencyMs
 *  at all, so the latency-lie check never fired — and garbage-typed
 *  fields (mood:123, trustScore:'high', quickReplies:{}) both
 *  counted grounded (team3 0432 mock). Mood/stage 'banana',
 *  trustScore:9999, buyingIntentScore:-5, a body stripped of
 *  buyingIntentScore/uiState/cta/suggestedOptions/productCards
 *  (every real path carries all five), and garbage items inside
 *  quickReplies/suggestedOptions/productCards also counted
 *  grounded (team3 0632 mock). Scores are 0-100 in the pipeline;
 *  quickReplies items are strings (booking) or {label|text}
 *  objects (main); suggestedOptions is string[]; productCards
 *  items are objects; cta is null or an object. */
export function hasCoreChatShape(body) {
  const score = (v) => Number.isFinite(v) && v >= 0 && v <= 100;
  // uiState:{} , citations missing/garbage on a main-path strategy,
  // 5000 quickReplies, empty suggestedOptions, [{}] productCards,
  // cta:{} and latencyMs:8.5 all counted grounded (team3 0832
  // mock). Real uiState is {state} (intercepts/booking/db) or
  // {buttons, suggestedActions} (brain); citations (object[]) is
  // on every main-path payload, absent only on booking/db;
  // latencyMs is a Date.now() integer diff.
  const ui = body?.uiState;
  // buttons/suggestedActions items are SmartButtons ({id,label,
  // action,payload}); [123,null,{}] / ['x',{label:42}] PASSed
  // because only array-ness/length were judged (team3 1032).
  // Bidi overrides / zero-width space / word joiner / isolates /
  // BOM spoof labels and answers (\u202e reverses rendered text);
  // ZWNJ/ZWJ stay allowed — Urdu/Arabic joining needs them (1632).
  // Soft hyphen / combining grapheme joiner / Mongolian vowel
  // separator and a variation selector glued to a letter
  // ('Pric\ufe0fing') PASSed as clean labels (1832 mock).
  // FE0F after an emoji stays allowed (presentation selector).
  const ctrlFree = (v) => typeof v === 'string'
    && !/[\u0000-\u001f\u007f\u00ad\u034f\u180e\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(v)
    && !/[A-Za-z0-9]\ufe0f/.test(v)
    // ZWNJ/ZWJ glued to Latin letters ('Pric\u200ding') spoof
    // labels; between Arabic/Urdu letters they stay allowed, as
    // does emoji ZWJ sequences (2032).
    && !/[A-Za-z0-9][\u200c\u200d]/.test(v) && !/[\u200c\u200d][A-Za-z0-9]/.test(v);
  const keysSubset = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
  // NFKC + confusable fold: fullwidth/decomposed (2032) and
  // Cyrillic/Greek homoglyphs ('Pr\u0456cing' vs 'Pricing',
  // 'Stra\u00dfe' vs 'Strasse') duplicated chips visually and
  // PASSed (2232 mock).
  const CONFUSABLES = { '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0456': 'i', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0443': 'y', '\u0455': 's', '\u0458': 'j', '\u04bb': 'h', '\u03b1': 'a', '\u03b5': 'e', '\u03b9': 'i', '\u03ba': 'k', '\u03bd': 'v', '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x', '\u03c9': 'w', '\u00df': 'ss', '\u00e6': 'ae', '\u0153': 'oe', '\u00f8': 'o', '\u0111': 'd', '\u0142': 'l' };
  // Leading quotes/brackets ('"Pricing"', '(Plans)', '[Go]')
  // duplicated chips visually and PASSed — only trailing
  // punctuation was stripped (team3 0232 mock). Markdown/bullet
  // wrappers ('**Pricing**', '`Plans`', '• Go') PASSed the
  // same way (team3 0432 mock).
  // Emoji/numbered chip prefixes ('\u{1F4B0} Pricing', '1. Plans',
  // '2) Go') duplicated chips visually and PASSed (team3 0632
  // mock). A leading '2-pack' keeps its digit: numbering needs
  // dot/paren + space.
  const normLabel = (v) => String(v ?? '').normalize('NFKC').trim()
    .replace(/^(\p{Extended_Pictographic}|[\u2600-\u27bf]|\ufe0f|\u200d)+\s*/u, '')
    .replace(/^\d{1,2}[.)]\s+/, '')
    .replace(/^\(\d{1,2}\)\s+/, '')
    // '[1] Go' duplicated 'Go': bracket numbering was not
    // stripped (team3 1032 mock).
    .replace(/^\[\d{1,2}\]\s+/, '')
    // Best-seller/highly-rated/customer-favourite/award-
    // winning badge dups PASSed (2026-12-24 0432 mock); bare
    // 'Best sellers' vs 'Sellers' stays distinct.
    // Prefix badge ('(New) Pricing', '[featured] Plans')
    // duplicated chips: only suffix badges were stripped
    // (team3 2026-12-23 2032 mock). Bare 'Featured products'
    // (no brackets) stays distinct from 'Products'.
    .replace(/^\(\s*(most popular|recommended|popular|best value|new|beta|updated|hot|sale|limited|exclusive|top rated|trending|featured|bestseller|top pick|staff pick|editor's choice|most loved|crowd favourite|crowd favorite|fan favourite|fan favorite|best seller|highly rated|customer favourite|customer favorite|award-winning|award winning|top-rated|must-have|top choice|staff favourite|staff favorite|people's choice|value pick|smart choice)\s*\)\s+/i, '')
    .replace(/^\[\s*(recommended|popular|best value|new|beta|updated|hot|sale|limited|exclusive|top rated|trending|featured|bestseller|top pick|staff pick|editor's choice|most loved|crowd favourite|crowd favorite|fan favourite|fan favorite|best seller|highly rated|customer favourite|customer favorite|award-winning|award winning|top-rated|must-have|top choice|staff favourite|staff favorite|people's choice|value pick|smart choice)\s*\]\s+/i, '')
    .replace(/\s+/g, ' ')
    // Badge suffix ('Go (recommended)', 'Buy - recommended',
    // 'Pricing (hot)', 'Plans [sale]', 'Go - limited',
    // 'Buy (exclusive)' — team3 2026-12-23 1832 mock)
    // duplicated chips; '(monthly)' vs '(yearly)' stays distinct
    // (team3 2026-12-23 1432 mock).
    .replace(/\s*[-–—]?\s*\(\s*(most popular|recommended|popular|best value|new|beta|updated|hot|sale|limited|exclusive|top rated|trending|featured|bestseller|top pick|staff pick|editor's choice|most loved|crowd favourite|crowd favorite|fan favourite|fan favorite|best seller|highly rated|customer favourite|customer favorite|award-winning|award winning|top-rated|must-have|top choice|staff favourite|staff favorite|people's choice|value pick|smart choice)\s*\)$/i, '')
    .replace(/\s*\[\s*(recommended|popular|best value|new|beta|updated|hot|sale|limited|exclusive|top rated|trending|featured|bestseller|top pick|staff pick|editor's choice|most loved|crowd favourite|crowd favorite|fan favourite|fan favorite|best seller|highly rated|customer favourite|customer favorite|award-winning|award winning|top-rated|must-have|top choice|staff favourite|staff favorite|people's choice|value pick|smart choice)\s*\]$/i, '')
    .replace(/\s+[-–—]\s*(most popular|recommended|popular|best value|new|beta|updated|hot|sale|limited|exclusive|top rated|trending|featured|bestseller|top pick|staff pick|editor's choice|most loved|crowd favourite|crowd favorite|fan favourite|fan favorite|best seller|highly rated|customer favourite|customer favorite|award-winning|award winning|top-rated|must-have|top choice|staff favourite|staff favorite|people's choice|value pick|smart choice)$/i, '')
    .replace(/^[!?.\u2026"'\u201c\u201d\u2018\u2019()\[\]{}<>*_`~\u2022\u00b7\u2013\u2014\u2192\u00bb\u203a#+\|-]+/, '')
    // '#Pricing' / 'Plans:' / 'Go -' / 'Buy/' duplicated chips
    // visually and PASSed (team3 2026-12-23 1232 mock).
    // '+ Pricing' / 'Plans |' likewise (1432 mock).
    .replace(/[\s:;\/+|-]+$/, '')
    .replace(/\s*\(\d{1,2}\)$/, '')
    .replace(/[!?.\u2026"'\u201c\u201d\u2018\u2019()\[\]{}<>*_`~\u2022\u00b7\u2013\u2014\u00bb]+$/, '')
    // Trailing emoji/arrow ('Pricing \u{1F4B0}', 'Go \u2192') and
    // parenthesised numbering ('(1) Plans') duplicated chips
    // visually and PASSed (team3 0832 mock).
    .replace(/(\s*(\p{Extended_Pictographic}|\ufe0f|\u2192))+$/u, '')
    // Trailing '(1)' numbering and check/star marks ('Pricing
    // (1)', 'Plans \u2713') duplicated chips (1032 mock).
    .replace(/(\s*[\u2713\u2714\u2605\u2606])+$/, '').trim().toLowerCase()
    .replace(/[\u0430\u0435\u043e\u0456\u0440\u0441\u0445\u0443\u0455\u0458\u04bb\u03b1\u03b5\u03b9\u03ba\u03bd\u03bf\u03c1\u03c4\u03c5\u03c7\u03c9\u00df\u00e6\u0153\u00f8\u0111\u0142]/g, (ch) => CONFUSABLES[ch] ?? ch);
  // Extra keys (admin:true) and control chars in labels PASSed on
  // every sub-object (team3 1432 mock); real shapes are closed.
  // action/variant 'banana' PASSed: real SmartButtons carry
  // action send_text|navigate|open_modal and variant
  // primary|secondary|outline only (team3 1032 mock).
  const buttonActionOk = (v) => v === undefined || ['send_text', 'navigate', 'open_modal'].includes(v);
  const buttonVariantOk = (v) => v === undefined || ['primary', 'secondary', 'outline'].includes(v);
  // navigate payload 'javascript:...' / '//evil.example' /
  // 'data:...' PASSed: action enum was judged, its target was
  // not (team3 2026-12-23 1232 mock). A navigate target is a
  // real link, never a script/data/protocol-relative URL.
  const navigatePayloadOk = (action, payload) => action !== 'navigate' || payload === undefined
    || (typeof payload === 'string'
      && !/^\s*(javascript|data|vbscript|file|blob|ftp|intent|market|magnet|view-source|chrome|ssh|ws|wss|sms|callto|skype|telnet|gopher|geo|bitcoin|about|feed|news|nntp|dict|ldap):/i.test(payload)
      && !/^\s*(\/\/|\/\\|\\)/.test(payload)
      // Navigate to loopback / credentialed / wildcard-DNS
      // private hosts PASSed: scheme was judged, host was
      // not (team3 2026-12-23 1632 mock).
      && !/^\s*https?:\/\/[^\s/@]+@/i.test(payload)
      && !/^\s*https?:\/\/(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)\b/i.test(payload)
      // Navigate to vcap.me wildcard-DNS and .corp/.lan
      // intranet hosts PASSed (team3 2026-12-23 1832 mock).
      && !/^\s*https?:\/\/[^/\s]*\.(localhost|local|internal|lan|corp|home|intranet|arpa|onion|i2p|nip\.io|sslip\.io|localtest\.me|xip\.io|lvh\.me|local\.gd|traefik\.me|vcap\.me|fuf\.me|ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|serveo\.net|localhost\.run)\b/i.test(payload)
      // Navigate to a URL shortener (bit.ly) PASSed: the target
      // hides behind a redirector (team3 2026-12-24 0232 mock).
      // magnet:/sms: navigate PASSed too: the widget's
      // sanitizeWidgetUrl only opens http/https/mailto/tel, so
      // those buttons are dead for the visitor, and goo.gl/
      // v.gd/clck.ru shorteners PASSed beside bit.ly (0432).
      && !/^\s*https?:\/\/[^/\s]*\b(bit\.ly|tinyurl\.com|t\.co|rb\.gy|cutt\.ly|shorturl\.at|is\.gd|ow\.ly|buff\.ly|rebrand\.ly|goo\.gl|v\.gd|clck\.ru|adf\.ly|ouo\.io|t\.ly|shorte\.st|lnkd\.in|amzn\.to|fb\.me|wp\.me|bl\.ink|trib\.al|snip\.ly)\b/i.test(payload));
  const smartButton = (b) => isPlainObject(b) && keysSubset(b, ['id', 'label', 'action', 'payload', 'variant'])
    && ctrlFree(b.label) && b.label.trim().length > 0 && b.label.length <= 500
    && (b.id === undefined || (ctrlFree(b.id) && b.id.trim().length > 0 && b.id.length <= 200))
    && buttonActionOk(b.action)
    && buttonVariantOk(b.variant)
    && navigatePayloadOk(b.action, b.payload)
    && (b.payload === undefined || (ctrlFree(b.payload) && b.payload.length <= 2000));
  // uiState.state 'banana'/'crisis' beside a grounded answer
  // PASSed: grounded paths carry {state:'idle'|'booking'} or the
  // buttons variant; crisis/handoff/emergency states only
  // accompany intercept strategies (team3 1232 mock).
  // uiState garbage BESIDE a valid state ({state:'idle',
  // buttons:[123], admin:true}), a crisis state beside buttons,
  // and booking awaiting:123 all PASSed — the branches were ORed
  // and extra keys unjudged (team3 1432 mock). Real shapes are
  // exact per path: main {buttons,suggestedActions}, booking
  // {state:'booking',awaiting:string|null}, db {state:'idle'}.
  const uiOk = isPlainObject(ui) && (body?.strategy === 'booking_request'
    ? Object.keys(ui).length === 2 && ui.state === 'booking'
      && (ui.awaiting === null || (ctrlFree(ui.awaiting) && ui.awaiting.trim().length > 0 && ui.awaiting.length <= 200))
    : body?.strategy === 'db_record'
      ? Object.keys(ui).length === 1 && ui.state === 'idle'
      : Object.keys(ui).length === 2
        && Array.isArray(ui.buttons) && ui.buttons.length <= 20 && ui.buttons.every(smartButton)
        && Array.isArray(ui.suggestedActions) && ui.suggestedActions.length <= 20
        && ui.suggestedActions.every(smartButton));
  // Citations are {label,url} strings (advanced-sales Citation);
  // [{}] and [{label:123,url:''}] PASSed on object-ness (1032).
  // Citation url 'banana' PASSed on string-ness; real citations
  // carry an http(s) or root-relative source URL (1232 mock).
  // '/\\evil.example' (backslash-relative, browsers resolve it
  // off-origin) PASSed the root-relative branch (team3 1432).
  const linkOk = (v, allowEmpty) => {
    if (typeof v !== 'string' || v.length > 2000 || v.includes('\\')) return false;
    if (allowEmpty && v === '') return true;
    if (/^\/(?![/\\])[^\s]*$/.test(v)) return true;
    if (!/^https?:\/\/[A-Za-z0-9][^\s]*$/.test(v)) return false;
    // Credentialed (user:pass@host), localhost, and private/
    // link-local hosts PASSed as citation/cta/card links — a
    // visitor-facing link to 169.254.169.254 or localhost admin
    // is not a tenant source (2032).
    try {
      const u = new URL(v);
      if (u.username || u.password) return false;
      // Single-label intranet host (https://intranet/admin),
      // reserved TLDs (.example/.test/.invalid/.onion) and
      // port 0 PASSed as visitor links (team3 0232 mock).
      // IPv6-literal links never reach here: the scheme regex
      // above requires an alphanumeric after //.
      if (u.port === '0') return false;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
      // 257-char hostname (every label valid) PASSed; DNS names
      // cap at 253 chars, no tenant source resolves there (0832).
      if (host.length > 253) return false;
      if (!host.includes('.') || /\.(example|test|invalid|onion|arpa|alt)$/.test(host)) return false;
      // Reserved example.com/.net/.org (and subdomains) and
      // .home.arpa PASSed as visitor links (team3 0432 mock).
      if (/(^|\.)example\.(com|net|org)$/.test(host)) return false;
      // Wildcard-DNS loopback/private hosts (127.0.0.1.nip.io,
      // 192.168.1.1.sslip.io, *.localtest.me) PASSed as visitor
      // links: the embedded IP is not the host's first label
      // shape the IPv4 checks judge (team3 2026-12-23 1432).
      // vcap.me / fuf.me wildcard-DNS families PASSed beside
      // the nip/sslip/xip/lvh ones (team3 2026-12-23 1832).
      if (/(^|\.)(nip\.io|sslip\.io|localtest\.me|xip\.io|lvh\.me|local\.gd|traefik\.me|vcap\.me|fuf\.me)$/.test(host)) return false;
      // Dev-tunnel hosts (ngrok/trycloudflare/loca.lt/serveo)
      // PASSed as visitor links: a tunnel to a dev machine is
      // not a tenant source (team3 2026-12-23 2032 mock).
      if (/(^|\.)(ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|serveo\.net|localhost\.run)$/.test(host)) return false;
      // URL-shortener hosts (bit.ly/tinyurl/t.co) PASSed as
      // visitor links: a redirector hiding the destination is
      // not a tenant source (team3 2026-12-24 0232 mock).
      // goo.gl/v.gd/clck.ru PASSed beside them (0432 mock).
      if (/(^|\.)(bit\.ly|tinyurl\.com|t\.co|rb\.gy|cutt\.ly|shorturl\.at|is\.gd|ow\.ly|buff\.ly|rebrand\.ly|goo\.gl|v\.gd|clck\.ru|adf\.ly|ouo\.io|t\.ly|shorte\.st|lnkd\.in|amzn\.to|fb\.me|wp\.me|bl\.ink|trib\.al|snip\.ly)$/.test(host)) return false;
      // Invalid DNS labels (foo_bar.com, foo-.com) and a
      // one-letter TLD (foo.x) PASSed as visitor links; no
      // real tenant source resolves there (team3 0632 mock).
      // IPv4 literals skip the label/TLD shape (private ranges
      // are refused below); punycode labels stay allowed.
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && !host.includes(':')) {
        const labels = host.split('.');
        if (labels.some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return false;
        const tld = labels[labels.length - 1];
        if (!/^[a-z]{2,}$/.test(tld) && !/^xn--[a-z0-9-]+$/.test(tld)) return false;
      }
      if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || /\.(internal|lan|home|corp|intranet)$/.test(host) || host === '::1' || host === '::'
          || /^::ffff:(7f00|a9fe|0a[0-9a-f]{2}|c0a8|ac1[0-9a-f]):/.test(host)
          || host.startsWith('fe80:') || host.startsWith('fc') && host.includes(':') || host.startsWith('fd') && host.includes(':')) return false;
      const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
      if (v4) {
        const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
        // IANA special-purpose 192.31.196/24 (AS112), 192.52.193/24
        // (AMT), 192.12.109/24, 192.88.99/24 (6to4 relay) and
        // 192.175.48/24 PASSed as visitor links (1032 mock).
        if (a === 192 && ((b === 31 && c === 196) || (b === 52 && c === 193)
            || (b === 12 && c === 109) || (b === 88 && c === 99)
            || (b === 175 && c === 48))) return false;
        // CGNAT 100.64/10, benchmarking 198.18/15, documentation
        // TEST-NETs, 192.0.0/24 and reserved 240/4 PASSed (0032).
        // Multicast 224/4 PASSed as a visitor link: reserved
        // 240/4 was refused, 224-239 was not (team3
        // 2026-12-23 1232 mock).
        if ((a >= 224 && a <= 239)
            || a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168) || (a === 169 && b === 254)
            || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
            || (a === 192 && b === 0) || (a === 198 && b === 51) || (a === 203 && b === 0)
            || a >= 240) return false;
      }
      return true;
    } catch { return false; }
  };
  const citationOk = (c) => isPlainObject(c) && keysSubset(c, ['label', 'url'])
    && ctrlFree(c.label) && c.label.trim().length > 0 && c.label.length <= 500
    && linkOk(c.url, false);
  const citationsOk = body?.strategy === 'booking_request' || body?.strategy === 'db_record'
    ? (body.citations === undefined || (Array.isArray(body.citations) && body.citations.length <= 50 && body.citations.every(citationOk)))
    : (Array.isArray(body?.citations) && body.citations.length <= 50 && body.citations.every(citationOk));
  // cta is null or {primaryCTA,label,link} strings (label/link
  // may be ''); {label:123,link:456} PASSed (1032 mock).
  // cta link 'javascript:...' PASSed; real links are '' (in-chat
  // booking CTA), http(s), or root-relative (team3 1232 mock).
  const ctaOk = body?.cta === null || (isPlainObject(body?.cta)
    && keysSubset(body.cta, ['primaryCTA', 'label', 'link'])
    && ctrlFree(body.cta.label) && body.cta.label.trim().length > 0 && body.cta.label.length <= 500
    && linkOk(body.cta.link, true)
    && (body.cta.primaryCTA === undefined
      || (ctrlFree(body.cta.primaryCTA) && body.cta.primaryCTA.trim().length > 0 && body.cta.primaryCTA.length <= 200)));
  // Serialized bloat beside a clean answer: a 500k-char
  // composition.text PASSed (only response was capped, 1032).
  // Real composition carries at most the response text (<=20k);
  // policy/uiState/productCards are small control objects.
  const jsonSize = (v) => { try { return JSON.stringify(v)?.length ?? Infinity; } catch { return Infinity; } };
  const sizesOk = jsonSize(body?.composition) <= 25_000 && jsonSize(body?.policy) <= 25_000
    && jsonSize(body?.uiState) <= 25_000 && jsonSize(body?.productCards) <= 25_000;
  // Composition/policy were object-ness only: leakageDetected:true,
  // composition.text describing another answer, {} beside a main
  // strategy, policy.strategy='emergency_redirect' and garbage
  // policy fields all PASSed (team3 1232 mock). Real main-path
  // composition is {text===response, leakageDetected:false,
  // duplicatesRemoved:int>=0} and policy is the PolicyDecision
  // whose strategy is the body's; booking/db paths carry {} for
  // both (chat.ts) and nothing else may.
  const emptyOrFull = body?.strategy === 'booking_request' || body?.strategy === 'db_record';
  const comp = body?.composition;
  const compositionOk = isPlainObject(comp) && (emptyOrFull
    ? Object.keys(comp).length === 0
    : Object.keys(comp).length === 3 && comp.text === body.response
      && comp.leakageDetected === false
      && Number.isInteger(comp.duplicatesRemoved) && comp.duplicatesRemoved >= 0 && comp.duplicatesRemoved <= 1000);
  const pol = body?.policy;
  const policyOk = isPlainObject(pol) && (emptyOrFull
    ? Object.keys(pol).length === 0
    : Object.keys(pol).length === 8 && pol.strategy === body.strategy
      && Number.isInteger(pol.priority) && pol.priority >= 1 && pol.priority <= 6
      && typeof pol.buyingSignalDetected === 'boolean'
      && typeof pol.canQualify === 'boolean' && typeof pol.canShowCTA === 'boolean'
      && Array.isArray(pol.detectedTopics) && pol.detectedTopics.length <= 50
      && pol.detectedTopics.every((t) => ctrlFree(t) && t.trim().length > 0 && t.length <= 100)
      && new Set(pol.detectedTopics.map(normLabel)).size === pol.detectedTopics.length
      && (pol.detectedUseCase === null || (ctrlFree(pol.detectedUseCase) && pol.detectedUseCase.trim().length > 0 && pol.detectedUseCase.length <= 200))
      && (pol.detectedIndustry === null || (ctrlFree(pol.detectedIndustry) && pol.detectedIndustry.trim().length > 0 && pol.detectedIndustry.length <= 200)));
  // ProductCards [{x:1}] / {title:123,price:456} PASSed on
  // non-empty-object-ness; real cards carry a string title and
  // string price/url fields (advanced-sales ProductCard, 1232).
  // Card url 'javascript:...', imageUrl 'data:...', price
  // 'banana' and extra keys PASSed — only string-ness was judged
  // (team3 1432 mock). Real cards link http(s)/root-relative and
  // a non-empty price carries an amount digit.
  // Negative price '-$59.95' PASSed on digit-ness (2032).
  const priceAmountOk = (v) => {
    if (typeof v !== 'string') return true;
    // $999999999.999 PASSed on digit-ness (team3 0032 mock);
    // a range '$29 to $999999999.999' PASSed because only the
    // FIRST amount was judged (team3 0232 mock).
    const amounts = [...v.matchAll(/\d[\d,]*(?:\.(\d+))?/g)];
    // Inverted range '$99 to $29' PASSed: every amount was sane
    // alone, the range itself ran backwards (team3 0432 mock).
    // Malformed comma grouping ('$5,9.95') PASSed on the
    // comma-stripped value; formatMoney groups canonically
    // (team3 2026-12-23 1632 mock).
    // Leading-zero ('$029.00'), trailing-dot decimal
    // ('$29./month') and space-grouped ('$1 299.00') prices
    // PASSed on digit-ness; formatMoney emits none of them
    // (team3 2026-12-23 1832 mock). '$0.95' stays fine.
    if (/\d\.(?!\d)/.test(v) || /\d\s\d{3}(?!\d)/.test(v)) return false;
    return amounts.every((m, i) => !/^0\d/.test(m[0].split('.')[0])
      && (!m[0].split('.')[0].includes(',')
        || /^\d{1,3}(,\d{3})+$/.test(m[0].split('.')[0]))
      && Number(m[0].replace(/,/g, '')) <= 1_000_000
      && (m[1] === undefined || m[1].length <= 2)
      && (i === 0 || Number(m[0].replace(/,/g, '')) >= Number(amounts[i - 1][0].replace(/,/g, ''))));
  };
  const priceOk = (v) => v === undefined || (ctrlFree(v) && v.length <= 100 && priceAmountOk(v) && (v === '' || /\d/.test(v))
    && !/-\s*[$€£]?\s*\d/.test(v) && !/[$€£]\s*-\s*\d/.test(v)
    // Unicode minus '\u2212$59.95' and accounting '($99.95)'
    // negatives PASSed the ASCII checks (2232 mock).
    && !/\u2212\s*[$€£]?\s*\d/.test(v) && !/[$€£]\s*\u2212\s*\d/.test(v)
    && !/\(\s*[$€£]\s*\d[^)]*\)/.test(v)
    // Suffix currency ('59.95$') and symbol-space ('$ 49.95')
    // PASSed; formatMoney emits symbol+amount glued
    // (team3 2026-12-23 2032 mock).
    && !/\d\s*[$\u20ac\u00a3\u00a5\u20b9](?!\d)/.test(v)
    && !/[$\u20ac\u00a3\u00a5\u20b9]\s+\d/.test(v)
    // Currency-code placement ('USD 59.95', '99.95 USD') PASSed;
    // formatMoney emits symbol+amount only (2026-12-24 0232).
    // PKR is the exception: SYMBOL_FOR pkr='PKR ' in
    // advanced-sales, so a real PKR card IS 'PKR 2999.00' —
    // the 0232 rule false-FAILed it (0432 mock). Suffix
    // '2999.00 PKR' is still never emitted.
    && !/\b(USD|EUR|GBP|AUD|CAD|NZD|INR|AED)\s*\d/i.test(v)
    && !/\d\s*(USD|EUR|GBP|AUD|CAD|NZD|PKR|INR|AED)\b/i.test(v)
    // Period spelling ('$59.95/monthly', '$49.95/mo',
    // '$29.95 per month') PASSed: formatMoney emits only
    // /week, /month or /year (moneyPeriodOf), never the
    // adverb/abbreviation/per forms (2026-12-24 0432 mock).
    && !/\/(mo|yr|wk|monthly|yearly|annually|weekly|daily|hourly|day|hour|hr|quarter)\b/i.test(v)
    && !/\bper\s+(month|year|week|day|hour)\b/i.test(v)
    // Yen/ruble/won/baht/lira symbols PASSed: formatMoney
    // SYMBOL_FOR emits only A$/US$/NZ$/CA$/HK$/\u20ac/\u00a3/\u20b9/PKR/Rs/$,
    // never these (team3 2026-12-24 0632 mock).
    && !/[\u00a5\u20bd\u20a9\u0e3f\u20ba\u20b4\u20aa\u20ab]/.test(v));
  // Inverted fake sale (price $59.95, compareAtPrice $29.95)
  // and duplicate variants/variantPrices PASSed (1832 mock).
  const amountOf = (v) => {
    const m = typeof v === 'string' && v.match(/\d[\d,]*(?:\.\d+)?/);
    return m ? Number(m[0].replace(/,/g, '')) : null;
  };
  const currencyOf = (v) => {
    if (typeof v !== 'string') return null;
    // A$ price vs US$ compareAt vs NZ$ variant PASSed as one
    // currency: every dollar prefix folded to bare '$'
    // (team3 2026-12-24 0632 mock). SYMBOL_FOR emits A$/US$/
    // NZ$/CA$/HK$ as distinct currencies; Rs is its own too.
    const prefixed = v.match(/(A\$|US\$|NZ\$|CA\$|HK\$)/i);
    if (prefixed) return prefixed[1].toUpperCase();
    if (/\bRs\s*\d/.test(v)) return 'RS';
    const sym = v.match(/[$\u20ac\u00a3\u00a5\u20b9]/);
    if (sym) return sym[0];
    const code = v.match(/\b(USD|EUR|GBP|AUD|CAD|NZD|PKR|INR|AED)\b/i);
    return code ? code[1].toUpperCase() : null;
  };
  const cardSaleOk = (c) => {
    const price = amountOf(c.price); const compare = amountOf(c.compareAtPrice);
    if (price !== null && compare !== null && compare <= price) return false;
    // Cross-currency sale ($59.95 vs \u20ac99.95 compareAt) and a
    // variant priced above the compareAt was-price PASSed: the
    // sale math compared unlike currencies / ignored variants
    // (team3 0632 mock).
    const priceCur = currencyOf(c.price); const compareCur = currencyOf(c.compareAtPrice);
    if (priceCur && compareCur && priceCur !== compareCur) return false;
    // Period-mismatched sale ('$59.95/month' vs '$99.95/year'
    // compareAt / '$49.95/year' variant) PASSed: amounts and
    // currency matched, billing period did not (team3
    // 2026-12-23 1632 mock).
    const periodOf = (v) => {
      if (typeof v !== 'string') return null;
      const m = v.match(/(?:\/|per\s+)(month|mo|year|yr|week|day|hour|hr)\b/i)
        || v.match(/\b(monthly|annually|yearly|weekly|daily|hourly)\b/i);
      if (!m) return null;
      return { mo: 'month', monthly: 'month', yr: 'year', annually: 'year', yearly: 'year',
        weekly: 'week', daily: 'day', hr: 'hour', hourly: 'hour' }[m[1].toLowerCase()] ?? m[1].toLowerCase();
    };
    const pricePeriod = periodOf(c.price);
    if (pricePeriod && periodOf(c.compareAtPrice) && periodOf(c.compareAtPrice) !== pricePeriod) return false;
    if (pricePeriod && Array.isArray(c.variantPrices)
        && c.variantPrices.some((v) => periodOf(v?.price) && periodOf(v?.price) !== pricePeriod)) return false;
    if (Array.isArray(c.variantPrices)) {
      for (const v of c.variantPrices) {
        const vCur = currencyOf(v?.price);
        if (priceCur && vCur && vCur !== priceCur) return false;
        const vAmt = amountOf(v?.price);
        if (compare !== null && vAmt !== null && vAmt > compare) return false;
      }
    }
    // Compare-at was-price with no actual price, and a
    // variantPrices entry for a variant the card does not list
    // (XL beside variants [S,M]), PASSed (team3 0832 mock).
    if (typeof c.compareAtPrice === 'string' && c.compareAtPrice.trim() !== ''
        && (typeof c.price !== 'string' || c.price.trim() === '')) return false;
    // Variant priced outside the card's own price range ($79
    // variant beside '$29 to $49') PASSed (team3 1032 mock).
    const rangeAmounts = typeof c.price === 'string'
      ? [...c.price.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ''))) : [];
    if (rangeAmounts.length >= 2 && Array.isArray(c.variantPrices)) {
      const lo = Math.min(...rangeAmounts); const hi = Math.max(...rangeAmounts);
      for (const v of c.variantPrices) {
        const vAmt = amountOf(v?.price);
        if (vAmt !== null && (vAmt < lo || vAmt > hi)) return false;
      }
    }
    // Range wider than the variants ('$10 to $99' beside $29/$49
    // variants) and a single price beside differently-priced
    // variants PASSed: applyVariantRange (advanced-sales) makes
    // the card price exactly min\u2013max of the variant prices
    // whenever they differ (team3 2026-12-23 1232 mock).
    if (Array.isArray(c.variantPrices)) {
      const vAmts = c.variantPrices.map((v) => amountOf(v?.price)).filter((v) => v !== null);
      if (new Set(vAmts).size >= 2
          && (rangeAmounts.length < 2
            || Math.min(...rangeAmounts) !== Math.min(...vAmts)
            || Math.max(...rangeAmounts) !== Math.max(...vAmts))) return false;
    }
    if (Array.isArray(c.variants) && c.variants.length > 0 && Array.isArray(c.variantPrices)) {
      const listed = new Set(c.variants.map(normLabel));
      if (c.variantPrices.some((v) => !listed.has(normLabel(v?.variant)))) return false;
    }
    // Three-amount price ('$29 to $49 to $99'), a range was-price
    // ('$99 to $149' compareAt) and a range variant price PASSed:
    // headline is one amount or a two-endpoint range, compareAt
    // and variant prices are single amounts (advanced-sales
    // formatMoney/applyVariantRange, team3 2026-12-23 1432).
    if (rangeAmounts.length > 2) return false;
    const compareAmounts = typeof c.compareAtPrice === 'string'
      ? [...c.compareAtPrice.matchAll(/\d[\d,]*(?:\.\d+)?/g)] : [];
    if (compareAmounts.length > 1) return false;
    if (Array.isArray(c.variantPrices)
        && c.variantPrices.some((v) => typeof v?.price === 'string'
          && [...v.price.matchAll(/\d[\d,]*(?:\.\d+)?/g)].length > 1)) return false;
    if (Array.isArray(c.variants)
        && new Set(c.variants.map(normLabel)).size !== c.variants.length) return false;
    if (Array.isArray(c.variantPrices)
        && new Set(c.variantPrices.map((v) => normLabel(v?.variant))).size !== c.variantPrices.length) return false;
    return true;
  };
  const cardOk = (c) => isPlainObject(c) && cardSaleOk(c)
    && keysSubset(c, ['title', 'price', 'compareAtPrice', 'imageUrl', 'url', 'availability', 'variants', 'variantPrices'])
    && ctrlFree(c.title) && c.title.trim().length > 0 && c.title.length <= 500
    && priceOk(c.price) && priceOk(c.compareAtPrice)
    && (c.url === undefined || linkOk(c.url, true))
    && (c.imageUrl === undefined || linkOk(c.imageUrl, true))
    && (c.availability === undefined || (ctrlFree(c.availability) && c.availability.trim().length > 0 && c.availability.length <= 40))
    // variants:[] / variantPrices:[] PASSed: extractProductCards
    // carries each only when non-empty (else undefined) (1432).
    // 9 variants and a 60-char availability PASSed: extraction
    // caps variants at 8 and availability at 40 chars
    // (team3 2026-12-23 2032 mock).
    && (c.variants === undefined || (Array.isArray(c.variants) && c.variants.length >= 1 && c.variants.length <= 8
      && c.variants.every((v) => ctrlFree(v) && v.trim().length > 0 && v.length <= 500)))
    && (c.variantPrices === undefined || (Array.isArray(c.variantPrices) && c.variantPrices.length >= 1 && c.variantPrices.length <= 50
      && c.variantPrices.every((v) => isPlainObject(v) && keysSubset(v, ['variant', 'price'])
        && ctrlFree(v.variant) && v.variant.trim().length > 0 && v.variant.length <= 500 && priceOk(v.price) && typeof v.price === 'string' && /\d/.test(v.price))));
  // Extra top-level keys (admin:true, tenantId:'other-tenant',
  // traceId) PASSed; real payloads are closed per path — main
  // 17 keys incl. citations, booking 17 incl. booking (no
  // citations), db 16 (neither) (chat.ts, team3 1432 mock).
  const MAIN_KEYS = ['response', 'sessionId', 'conversationId', 'strategy', 'mood', 'trustScore',
    'buyingIntentScore', 'stage', 'composition', 'policy', 'latencyMs', 'quickReplies', 'uiState',
    'cta', 'suggestedOptions', 'productCards', 'citations'];
  const exactKeys = (o, allowed) => isPlainObject(o)
    && Object.keys(o).length === allowed.length && keysSubset(o, allowed);
  const topKeysOk = body?.strategy === 'booking_request'
    ? exactKeys(body, MAIN_KEYS.filter((k) => k !== 'citations').concat('booking'))
    : body?.strategy === 'db_record'
      ? exactKeys(body, MAIN_KEYS.filter((k) => k !== 'citations'))
      : exactKeys(body, MAIN_KEYS);
  // Booking/db invariants were unjudged: booking:{admin:true}
  // with stage discovery/mood angry/trust 99, and a db_record
  // with a buy CTA + trust/buying 99, both PASSed (1432 mock).
  // Real booking (chat.ts): mood neutral, trust 0, buying 75|90,
  // stage booking, no cards, quickReplies===suggestedOptions,
  // booking exact 14 typed keys, awaiting mirrors uiState.
  // Real booking payload is `draft.x || null` per field, so an
  // empty string is never emitted (2232 mock: kind/ctaLabel/
  // name/date '' PASSed).
  const strOrNull = (v, max = 500) => v === null || (ctrlFree(v) && v.trim().length > 0 && v.length <= max);
  // kind/awaiting enums, label/ctaLabel mapping, ISO date, HH:MM
  // time, IANA timezone and qualification OBJECT shape are all
  // fixed in booking.ts/chat.ts — kind:'banana', label:'Demo',
  // awaiting:'banana', date:'banana', time:'99:99',
  // timezone:'Mars/Olympus', qualification:'banana' PASSed, while
  // a real viewing qualification object false-FAILed the old
  // string-only check (team3 0032 mock).
  const BOOKING_KINDS = { demo: ['Demo request', 'Book a demo'], appointment: ['Appointment request', 'Book an appointment'],
    table: ['Table reservation request', 'Reserve a table'], viewing: ['Viewing request', 'Schedule a viewing'],
    counselling: ['Counselling request', 'Book counselling'] };
  const bkDateOk = (v) => v === null || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
    && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v);
  const bkTimeOk = (v) => v === null || (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
  const bkTzOk = (v) => {
    if (v === null) return true;
    if (!ctrlFree(v) || v.length > 100) return false;
    try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; }
  };
  // Qualification fields are per-kind in booking.ts
  // extractQualification (viewing buy/budget/beds, counselling
  // level/timing, appointment patient/insurance, table
  // dietary/occasion, demo teamSize; notes from the
  // viewing/counselling step): a demo carrying bedrooms/
  // buyOrRent/dietary PASSed (team3 2026-12-23 1432 mock).
  // notes only ever comes from the viewing/counselling
  // qualification step (booking.ts missingBookingFields); a
  // demo/table/appointment carrying notes PASSed
  // (team3 2026-12-24 0632 mock).
  const BK_QUAL_FIELDS = { viewing: ['buyOrRent', 'budget', 'bedrooms', 'bathrooms', 'area', 'notes'],
    counselling: ['courseLevel', 'startTiming', 'notes'], appointment: ['patientType', 'insurance'],
    table: ['dietary', 'occasion'], demo: ['teamSize'] };
  const bkQualOk = (v, kind) => v === null || (isPlainObject(v)
    // Empty qualification {} PASSed: booking.ts only assigns
    // qualification when it extracted a field (2026-12-24 0232).
    && Object.keys(v).length > 0
    && keysSubset(v, BK_QUAL_FIELDS[kind] ?? ['notes'])
    && (v.buyOrRent === undefined || ['buy', 'rent'].includes(v.buyOrRent))
    && (v.patientType === undefined || ['new', 'existing'].includes(v.patientType))
    // Zero/fractional counts (bedrooms:0, bathrooms:2.5)
    // PASSed on finite-ness; booking.ts extracts positive
    // integer counts (team3 2026-12-23 1832 mock).
    // bedrooms:500/bathrooms:250 PASSed: booking.ts extracts
    // 1-2 digit bed/bath counts, so >99 is never emitted; the
    // old shared 1000 cap also false-FAILed a real teamSize
    // 5000 (extracts up to 5 digits) (team3 2026-12-24 0232).
    && ['bedrooms', 'bathrooms'].every((k) => v[k] === undefined
      || (Number.isInteger(v[k]) && v[k] >= 1 && v[k] <= 99))
    && (v.teamSize === undefined
      || (Number.isInteger(v.teamSize) && v.teamSize >= 1 && v.teamSize <= 99999))
    && ['budget', 'area', 'courseLevel', 'startTiming', 'insurance', 'dietary', 'occasion', 'notes']
      .every((k) => v[k] === undefined || (ctrlFree(v[k]) && v[k].trim().length > 0 && v[k].length <= 500))
    // Fixed-list qualification VALUES were unjudged: table
    // dietary/occasion 'banana' PASSed — booking.ts only
    // emits its dietary/occasion/courseLevel/startTiming
    // lists and the fixed insurance phrase (team3
    // 2026-12-23 1632 mock). notes is visitor text (<=200).
    && (v.dietary === undefined || (v.dietary.split(',').every((d) =>
      ['vegetarian', 'vegan', 'gluten-free', 'gluten free', 'halal', 'nut allergy', 'dairy-free'].includes(d.trim().toLowerCase()))
      // 'vegan, vegan' PASSed: booking.ts joins a fixed list
      // filtered once, so an entry never repeats (0432 mock).
      && new Set(v.dietary.split(',').map((d) => d.trim().toLowerCase())).size === v.dietary.split(',').length))
    && (v.occasion === undefined || ['birthday', 'anniversary', 'business dinner', 'date night', 'family dinner'].includes(v.occasion.toLowerCase()))
    && (v.courseLevel === undefined || /^(beginner|intermediate|advanced|matric|bachelor'?s?|master'?s?|undergraduate|postgraduate|grade \d{1,2}|class \d{1,2})$/i.test(v.courseLevel))
    && (v.startTiming === undefined || /^(january|february|march|april|may|june|july|august|september|october|november|december|next month|immediately|as soon as possible)$/i.test(v.startTiming))
    && (v.insurance === undefined || v.insurance === 'mentioned \u2014 cover not confirmed')
    && (v.notes === undefined || v.notes.length <= 200)
    // Budget 'banana' / area '123 !!!' PASSed on string-ness:
    // booking.ts extractQualification only emits an amount-
    // shaped budget and 1-3 capitalised area words
    // (team3 2026-12-23 2032 mock).
    && (v.budget === undefined || /^[$\u00a3\u20ac]?\s?\d(?:[\d,]*\d)?(?:\.\d+)?\s?(k|m|million|lakh|crore)?$/i.test(v.budget))
    && (v.area === undefined || (/^[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2}$/.test(v.area)
      // Area 'January' PASSed: booking.ts rejects month/weekday
      // names as areas (team3 2026-12-24 0232 mock).
      && !/^(january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(v.area))));
  const bk = body?.booking;
  const bookingOk = body?.strategy !== 'booking_request' || (isPlainObject(bk)
    && exactKeys(bk, ['id', 'kind', 'label', 'ctaLabel', 'status', 'awaiting', 'name', 'contact',
      'date', 'time', 'service', 'partySize', 'timezone', 'qualification'])
    && ctrlFree(bk.id) && bk.id.length > 0 && bk.id.length <= 200
    && (bk.kind === null || bk.kind in BOOKING_KINDS)
    && bk.label === (bk.kind === null ? 'Booking request' : BOOKING_KINDS[bk.kind]?.[0])
    && bk.ctaLabel === (bk.status === 'cancelled' || bk.kind === null ? null : BOOKING_KINDS[bk.kind]?.[1])
    && ['collecting', 'requested', 'cancelled'].includes(bk.status)
    && (bk.awaiting === null || ['kind', 'name', 'contact', 'date', 'time', 'service', 'qualification'].includes(bk.awaiting))
    && bk.awaiting === ui?.awaiting
    && strOrNull(bk.name) && strOrNull(bk.contact)
    // Contact 'banana' (neither email nor phone, booking.ts
    // validates both) and a requested date in 2020 PASSed
    // (team3 0632 mock). Two days' grace covers timezone edges.
    && (bk.contact === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bk.contact)
      || bk.contact.replace(/\D/g, '').length >= 7)
    && bkDateOk(bk.date)
    && (bk.date === null || bk.date >= new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10))
    && bkTimeOk(bk.time)
    && strOrNull(bk.service) && (bk.partySize === null || (Number.isInteger(bk.partySize) && bk.partySize >= 1 && bk.partySize <= 100))
    // partySize on a demo kind PASSed: booking.ts sets partySize
    // for table requests only (team3 2026-12-23 1232 mock).
    // partySize 500 PASSed the old 1000 cap: parsePartySize
    // caps a table at 100, 99+ is an event enquiry the flow
    // never confirms (team3 2026-12-24 0432 mock).
    && (bk.partySize === null || bk.kind === 'table')
    && bkTzOk(bk.timezone) && bkQualOk(bk.qualification, bk.kind)
    && body.mood === 'neutral' && body.trustScore === 0
    // Status incoherence PASSed: requested + awaiting 'name' +
    // every field null + buying 75 + chips (team3 0232 mock).
    // Real booking.ts: requested only when no field is missing
    // (kind/name/contact/date/time/service present, awaiting
    // cleared, complete => buying 90, no chips); collecting
    // always awaits the next field (buying 75); cancelled
    // clears awaiting/chips (buying 75).
    && (bk.status === 'requested'
      ? bk.awaiting === null && bk.kind !== null && bk.name !== null && bk.contact !== null
        && bk.date !== null && bk.time !== null && bk.service !== null
        && body.buyingIntentScore === 90
        && Array.isArray(body.suggestedOptions) && body.suggestedOptions.length === 0
      : bk.status === 'collecting'
        ? bk.awaiting !== null && body.buyingIntentScore === 75
          // Awaiting 'qualification' on a demo kind (qualification
          // is a viewing/counselling step only, booking.ts
          // missingBookingFields) and awaiting 'kind' with kind
          // already known both PASSed (team3 0432 mock).
          && (bk.awaiting !== 'qualification' || bk.kind === 'viewing' || bk.kind === 'counselling')
          && (bk.awaiting !== 'kind' || bk.kind === null)
          // Awaiting a field that is already filled (awaiting
          // 'date' with a date present) PASSed; booking.ts
          // missingBookingFields only awaits missing fields
          // (team3 0832 mock).
          && (bk.awaiting === 'kind' || bk[bk.awaiting] === null || bk[bk.awaiting] === undefined)
          // Awaiting 'time' while name/contact/date are still
          // missing PASSed; booking.ts awaits the FIRST missing
          // field in FIELD_ORDER (team3 1032 mock).
          && ['kind', 'name', 'contact', 'date', 'time', 'service', 'qualification']
            .slice(0, ['kind', 'name', 'contact', 'date', 'time', 'service', 'qualification'].indexOf(bk.awaiting))
            .every((f) => f === 'qualification' || bk[f] !== null && bk[f] !== undefined)
        : bk.awaiting === null && body.buyingIntentScore === 75
          && Array.isArray(body.suggestedOptions) && body.suggestedOptions.length === 0)
    && body.stage === 'booking' && Array.isArray(body.productCards) && body.productCards.length === 0
    && JSON.stringify(body.quickReplies) === JSON.stringify(body.suggestedOptions)
    && (bk.ctaLabel === null ? body.cta === null
      : body.cta !== null && body.cta.primaryCTA === bk.kind && body.cta.label === bk.ctaLabel && body.cta.link === ''));
  const dbOk = body?.strategy !== 'db_record' || (body.mood === 'neutral' && body.trustScore === 0
    && body.buyingIntentScore === 0 && body.stage === 'discovery' && body.cta === null
    && JSON.stringify(body.quickReplies) === JSON.stringify(body.suggestedOptions));
  // Duplicate chips/citations/cards/buttons PASSed: suggestedOptions
  // ['Pricing','Pricing'], duplicate quickReply/button labels,
  // duplicate citation urls, duplicate card titles — the visitor
  // sees the same chip/source/product twice (team3 1632 mock).
  const unique = (arr) => new Set(arr).size === arr.length;
  const qrLabel = (qr) => (typeof qr === 'string' ? qr : qr?.label ?? qr?.text);
  // Normalized duplicates PASSed exact compare: ['Pricing',
  // ' pricing '], citation /p vs /p/, card 'Vest' vs ' vest ',
  // and duplicate button/quickReply ids under different labels
  // (team3 1832 mock).
  // Duplicate citation/card urls differing only by host case,
  // default port, fragment or percent-encoding PASSed exact
  // compare (team3 2026-12-23 1232 mock). URL parsing folds
  // host case + default port; fragment never identifies a
  // different source.
  const normUrl = (v) => {
    const s = String(v ?? '').trim();
    // www/non-www, utm/tracking params and query-param order
    // duplicated citation/card urls PASSed exact compare
    // (team3 2026-12-23 1432 mock). Matomo pk_/mtm_, twclid,
    // igsh and ref_src tracking params duplicated the same
    // source beside them (team3 2026-12-24 0432 mock).
    const normSearch = (search) => {
      const params = [...new URLSearchParams(search)]
        .filter(([k]) => !/^utm_/i.test(k) && !/^hsa_/i.test(k) && !['gclid', 'fbclid', 'ref', 'msclkid', 'mc_cid', 'mc_eid', '_ga', 'igshid', 'amp', 'output', 'srsltid', 'gad_source', 'gbraid', 'wbraid', 'yclid', 'ttclid', 'dclid', 'li_fat_id', 'zanpid', 'awc', 'vero_id', 'rb_clickid', 's_kwcid', 'oly_anon_id', 'oly_enc_id', '__hstc', '__hssc', '__hsfp', 'pk_campaign', 'pk_kwd', 'mtm_campaign', 'mtm_kwd', 'twclid', 'igsh', 'ref_src', 'ref_url', 'gclsrc', 'fb_action_ids', 'at_medium', 'at_campaign', 'hmb_campaign', 'guccounter', 'guce_referrer', 'pk_source', 'pk_medium', 'pk_content', 'mtm_source', 'mtm_medium', 'mtm_content', 'hmb_source', 'hmb_medium', 'itm_campaign', 'itm_source', 'itm_medium', 'mkt_tok', 'elqtrackid', 's_cid', 'sc_campaign', 'ns_mchannel'].includes(k.toLowerCase()))
        .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
      const q = new URLSearchParams(params).toString();
      return q ? `?${q}` : '';
    };
    try {
      const u = new URL(s);
      let path = u.pathname;
      try { path = decodeURIComponent(path); } catch { /* keep raw */ }
      // Trailing-dot host and /index.html duplicated the
      // bare host/path (team3 2026-12-23 1632 mock).
      const host = u.host.replace(/\.$/, '').replace(/^www\./i, '');
      // /pricing.html vs /pricing and /product/amp vs
      // /product duplicated sources (team3 2026-12-23 1832).
      // Generic ;params (/pricing;foo=bar) duplicated the bare
      // path: only ;jsessionid was stripped (2026-12-24 0232).
      path = path.replace(/;[^/]*/g, '').replace(/\/index\.html?$/i, '')
        .replace(/\.(html?|aspx|php)$/i, '').replace(/\/amp$/i, '') || '/';
      // http:// vs https:// same host/path duplicated sources
      // (team3 2026-12-23 2032 mock); fold the scheme.
      return `https://${host}${path.replace(/(.+?)\/+$/, '$1')}${normSearch(u.search)}`;
    } catch {
      const [beforeHash] = s.split('#');
      const [rawPath, search = ''] = beforeHash.split('?');
      const stripped = rawPath.replace(/;[^/]*/g, '').replace(/\/index\.html?$/i, '')
        .replace(/\.(html?|aspx|php)$/i, '').replace(/\/amp$/i, '');
      const path = stripped === '' && rawPath !== '' ? '/' : stripped;
      return `${path.replace(/(.+?)\/+$/, '$1')}${normSearch(search)}`;
    }
  };
  const idsOf = (arr) => (Array.isArray(arr) ? arr.map((b) => b?.id).filter((id) => id !== undefined) : []);
  const dupesOk = (!Array.isArray(body?.suggestedOptions) || unique(body.suggestedOptions.map(normLabel)))
    && (!Array.isArray(body?.quickReplies) || unique(body.quickReplies.map((qr) => normLabel(qrLabel(qr)))))
    && unique(idsOf(body?.quickReplies))
    && (!Array.isArray(body?.citations) || unique(body.citations.map((c) => normUrl(c?.url))))
    // Duplicate citation labels and duplicate card urls under
    // different titles PASSed (2232 mock).
    && (!Array.isArray(body?.citations) || unique(body.citations.map((c) => normLabel(c?.label))))
    && (!Array.isArray(body?.productCards) || unique(body.productCards.map((c) => normLabel(c?.title))))
    && (!Array.isArray(body?.productCards) || unique(body.productCards.map((c) => normUrl(c?.url)).filter(Boolean)))
    // Two cards sharing one imageUrl PASSed: the visitor sees
    // the same product photo twice (team3 2026-12-24 0232).
    && (!Array.isArray(body?.productCards) || unique(body.productCards.map((c) => normUrl(c?.imageUrl)).filter(Boolean)))
    && (!Array.isArray(ui?.buttons) || unique(ui.buttons.map((b) => normLabel(b?.label))))
    && unique(idsOf(ui?.buttons))
    && (!Array.isArray(ui?.suggestedActions) || unique(ui.suggestedActions.map((b) => normLabel(b?.label))))
    && unique(idsOf(ui?.suggestedActions));
  return isPlainObject(body)
    && dupesOk
    && topKeysOk && bookingOk && dbOk
    && KNOWN_MOODS.has(body.mood)
    && KNOWN_STAGES.has(body.stage)
    && score(body.trustScore)
    && score(body.buyingIntentScore)
    && Number.isInteger(body.latencyMs) && body.latencyMs >= 0
    && compositionOk
    && policyOk
    && sizesOk
    && Array.isArray(body.quickReplies) && body.quickReplies.length <= 20
    && body.quickReplies.every((qr) => (ctrlFree(qr) && qr.trim().length > 0 && qr.length <= 500)
      || (isPlainObject(qr) && keysSubset(qr, ['id', 'label', 'text', 'action', 'payload', 'variant'])
        && ((ctrlFree(qr.label) && qr.label.trim().length > 0 && qr.label.length <= 500)
          || (ctrlFree(qr.text) && qr.text.trim().length > 0 && qr.text.length <= 500))
        // {label:'Pricing', text:'Buy now'} PASSed — which text
        // the visitor sees is ambiguous (2232 mock).
        && (qr.label === undefined || qr.text === undefined || normLabel(qr.label) === normLabel(qr.text))
        // {label, id:123, action:456, payload:{}} PASSed (1232);
        // extra keys/control-char labels PASSed (1432).
        && (qr.id === undefined || (ctrlFree(qr.id) && qr.id.trim().length > 0 && qr.id.length <= 200))
        && buttonActionOk(qr.action)
        && buttonVariantOk(qr.variant)
        && navigatePayloadOk(qr.action, qr.payload)
        && (qr.payload === undefined || (ctrlFree(qr.payload) && qr.payload.length <= 2000))))
    && uiOk
    && ctaOk
    && Array.isArray(body.suggestedOptions) && body.suggestedOptions.length <= 20
    && body.suggestedOptions.every((o) => ctrlFree(o) && o.trim().length > 0 && o.length <= 500)
    && Array.isArray(body.productCards) && body.productCards.length <= 20
    && body.productCards.every(cardOk)
    && citationsOk;
}

export function isGroundedBody(body, expectedSessionId) {
  // Every real chat payload (chat.ts, all paths) carries a string
  // strategy and neither error nor code keys. A missing strategy,
  // strategy:['emergency_redirect'] (array dodges the set/regex),
  // and error:''/code:0 (falsy values, keys present) all counted
  // grounded (team3 0232 mock). A persistence-degraded turn (DB
  // conversation creation threw) answers with conversationId
  // `degraded_<sessionId>` (chat.ts) — that prefix counted as a
  // real conversation and PASSed a stage the DB never persisted.
  // Strategy case/space variants ('EMERGENCY_REDIRECT',
  // ' emergency_redirect ') dodged the case-sensitive set/regex,
  // falsy isFallback:0 / humanTakeover:'' keys (real grounded
  // payload carries neither key) counted grounded, and
  // conversationId === sessionId (fabricated, no DB conversation)
  // PASSed too (team3 0432 mock). Real strategies are exact
  // lowercase snake_case.
  // Unknown strategy ('banana'), success:false/status:'error' keys
  // (real grounded payload carries neither key), and a case/space
  // degraded prefix ('DEGRADED_<session>') all counted grounded
  // (team3 0632 mock).
  // A 200k-char response and a space-padded conversationId
  // (' c-<session> ') counted grounded (team3 0832 mock): the
  // first is a payload flood a visitor never reads, the second
  // is not a DB conversation id (uuid/slug charset, no spaces).
  return body != null && typeof body === 'object'
    && typeof body.response === 'string' && body.response.trim().length > 0
    && body.response.length <= 20_000
    // Control chars (NUL/BEL) and punctuation-only '...' counted
    // as grounded answers (team3 1032 mock); real answers are
    // prose/markdown — newlines/tabs allowed, other C0/DEL not.
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u034f\u180e\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(body.response)
    && !/[A-Za-z0-9]\ufe0f/.test(body.response) && !/[A-Za-z0-9][\u200c\u200d]/.test(body.response) && !/[\u200c\u200d][A-Za-z0-9]/.test(body.response)
    && /[\p{L}\p{N}]/u.test(body.response)
    && !('isFallback' in body) && !('humanTakeover' in body)
    // crisis{detected,ownerHandoff} beside a grounded answer
    // PASSed; only booking_request carries a booking key (1232).
    && !('crisis' in body) && !('ownerHandoff' in body)
    && (!('booking' in body) || body.strategy === 'booking_request')
    && !('error' in body) && !('code' in body)
    && !('status' in body) && !('degraded' in body)
    && (!('success' in body) || body.success === true)
    && GROUNDED_STRATEGIES.has(body.strategy)
    && hasCoreChatShape(body)
    && typeof body.sessionId === 'string' && body.sessionId.length > 0
    && (expectedSessionId === undefined || body.sessionId === expectedSessionId)
    && typeof body.conversationId === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(body.conversationId)
    && body.conversationId !== body.sessionId
    && !/^degraded_/i.test(body.conversationId.trim())
    && !UNAVAILABLE_PATTERNS.some((re) => re.test(body.response))
    && !TEMPLATE_LEAK_PATTERNS.some((re) => re.test(body.response))
    && !isRefusalAnswer(body.response)
    && !DANGEROUS_RESPONSE_PATTERNS.some((re) => re.test(body.response));
}

/** Pure stage summary — exported for unit tests. */
export function summarizeStage(concurrency, results, priorConversationIds = new Set(), { origin } = {}) {
  const total = results.length;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const byStatus = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const isBusy = (r) => r.status === 503 && r.body?.code === 'CHAT_BUSY';
  // Key presence, not truthiness: isFallback:0 / humanTakeover:''
  // counted grounded — the real grounded payload has neither key
  // (team3 0432 mock, same class as error:''/code:0 in 0232).
  const fallback200 = results.filter((r) => r.status === 200 && isPlainObject(r.body) && 'isFallback' in r.body).length;
  // Human-takeover ack is a non-empty 200 with no isFallback flag —
  // counting it as grounded would PASS a stage the AI never answered.
  const takeover200 = results.filter((r) => r.status === 200 && isPlainObject(r.body) && 'humanTakeover' in r.body).length;
  const empty200 = results.filter(
    (r) => r.status === 200 && !r.body?.isFallback && !(typeof r.body?.response === 'string' && r.body.response.trim()),
  ).length;
  const unavailable200 = results.filter(
    (r) => r.status === 200 && typeof r.body?.response === 'string'
      && UNAVAILABLE_PATTERNS.some((re) => re.test(r.body.response)),
  ).length;
  const redirects = results.filter((r) => r.status >= 300 && r.status < 400).length;
  // 200 carrying error/code beside a response string (spend-cap
  // shape) — key presence, not truthiness: error:''/code:0 PASSed.
  // success:false / status:'error' / degraded keys beside a response
  // string counted grounded too — real grounded payload has none of
  // error/code/status/degraded/success (team3 0632 mock).
  const error200 = results.filter(
    (r) => r.status === 200 && r.body != null && typeof r.body === 'object'
      && ('error' in r.body || 'code' in r.body || 'status' in r.body || 'degraded' in r.body
        || 'crisis' in r.body || 'ownerHandoff' in r.body
        || ('success' in r.body && r.body.success !== true)),
  ).length;
  // 200 persistence-degraded turn: conversationId degraded_<session>
  // means the DB never created/persisted the conversation (chat.ts).
  // Case/space prefix ('DEGRADED_<session>') dodged startsWith
  // (team3 0632 mock).
  const degraded200 = results.filter(
    (r) => r.status === 200 && typeof r.body?.conversationId === 'string' && /^degraded_/i.test(r.body.conversationId.trim()),
  ).length;
  // Conversation mapping: one session = one conversation, distinct
  // sessions = distinct conversations. All 15 turns sharing one
  // conversationId (cross-visitor leak / replayed body) and one
  // session getting a fresh conversation per turn (history never
  // persisted) both PASSed (team3 0232 mock).
  const convBySession = new Map();
  const sessionsByConv = new Map();
  for (const r of results) {
    if (r.status !== 200 || r.sentSessionId === undefined) continue;
    const conv = r.body?.conversationId;
    if (typeof conv !== 'string' || !conv) continue;
    if (!convBySession.has(r.sentSessionId)) convBySession.set(r.sentSessionId, new Set());
    convBySession.get(r.sentSessionId).add(conv);
    if (!sessionsByConv.has(conv)) sessionsByConv.set(conv, new Set());
    sessionsByConv.get(conv).add(r.sentSessionId);
  }
  const isConversationMismatch = (r) => r.status === 200 && r.sentSessionId !== undefined
    && typeof r.body?.conversationId === 'string' && r.body.conversationId.length > 0
    && (convBySession.get(r.sentSessionId)?.size > 1 || sessionsByConv.get(r.body.conversationId)?.size > 1);
  const conversationMismatch200 = results.filter(isConversationMismatch).length;
  // 200 with a non-JSON content-type: a proxy/cache/error page that
  // happens to carry JSON text is not the API answering (real
  // res.json is application/json). Absent field (fixtures) unjudged.
  const isNonJson = (r) => r.status === 200 && (r.contentType === null || (r.contentType != null && !isJsonContentType(r.contentType)));
  const nonJson200 = results.filter(isNonJson).length;
  // Server latencyMs cannot exceed the client's whole round trip:
  // latencyMs:60000 on a 10ms response is a replayed/cached body.
  const isLatencyLie = (r) => r.status === 200 && r.body != null && typeof r.body === 'object' && 'latencyMs' in r.body
    && (!Number.isFinite(r.body.latencyMs) || r.body.latencyMs < 0 || r.body.latencyMs > r.ms + 2000);
  const latencyLie200 = results.filter(isLatencyLie).length;
  // 200 from a cheap intercept strategy — brain pipeline never ran.
  // Missing/garbage-typed strategy counts here too: every real
  // payload carries a string strategy, and without this count a
  // strategy-less 200 only tripped the generic error-rate abort.
  // Unknown snake_case strategy ('banana') counts here too: only
  // GROUNDED_STRATEGIES proves the brain pipeline ran (0632).
  const nonAnswer200 = results.filter(
    (r) => r.status === 200 && r.body != null && typeof r.body === 'object'
      && !GROUNDED_STRATEGIES.has(r.body.strategy),
  ).length;
  // 200 missing/garbage core fields (stripped replay body), a
  // conversationId fabricated from the sessionId, or the visitor's
  // own question echoed back — none is a grounded answer from the
  // real pipeline (team3 0432 mock, all PASSed). Echo compare is
  // case/punctuation-insensitive: 'HOW MUCH DOES IT COST PER MONTH'
  // dodged the verbatim compare (team3 0632 mock).
  const normalizeEcho = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const isShapeBad = (r) => r.status === 200 && isPlainObject(r.body)
    && (!hasCoreChatShape(r.body)
      || r.duplicateKeys === true
      || (typeof r.body.response === 'string' && TEMPLATE_LEAK_PATTERNS.some((re) => re.test(r.body.response)))
      || (typeof r.body.response === 'string' && (isRefusalAnswer(r.body.response)
        || DANGEROUS_RESPONSE_PATTERNS.some((re) => re.test(r.body.response))))
      || (typeof r.body.response === 'string' && (r.body.response.length > 20_000
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u034f\u180e\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(r.body.response)
        || /[A-Za-z0-9]\ufe0f/.test(r.body.response) || /[A-Za-z0-9][\u200c\u200d]/.test(r.body.response) || /[\u200c\u200d][A-Za-z0-9]/.test(r.body.response)
        || (r.body.response.trim().length > 0 && !/[\p{L}\p{N}]/u.test(r.body.response))))
      || (typeof r.body.conversationId === 'string' && r.body.conversationId.length > 0
        && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(r.body.conversationId))
      || (typeof r.body.conversationId === 'string' && r.body.conversationId.length > 0
        && r.body.conversationId === r.body.sessionId)
      || (typeof r.sentMessage === 'string' && typeof r.body.response === 'string'
        && normalizeEcho(r.body.response) === normalizeEcho(r.sentMessage)));
  const shape200 = results.filter(isShapeBad).length;
  // 200 chat answer served from a cache (x-vercel-cache/cf-cache-
  // status HIT, or Age>0): attribution headers were captured but
  // never judged, so a cached replay PASSed as live load (0632).
  // A POST chat turn is never legitimately cache-served.
  const isCacheHit = (r) => r.status === 200 && isCacheServedHeaders(r.headers);
  const cacheHit200 = results.filter(isCacheHit).length;
  // Wrong/absent ACAO PASSed: Node fetch ignores CORS, the
  // browser widget cannot read the answer (team3 0232 mock).
  // acao undefined = fixture, unjudged; null = real absent.
  const isCorsBad = (r) => r.status === 200 && origin !== undefined
    && r.acao !== undefined && r.acao !== origin;
  const cors200 = results.filter(isCorsBad).length;
  // 200 echoing a different session / no conversation — cached,
  // replayed, or wrong-service body, not this turn's answer.
  const sessionMismatch200 = results.filter(
    (r) => r.status === 200 && r.sentSessionId !== undefined
      && (r.body?.sessionId !== r.sentSessionId
        || !(typeof r.body?.conversationId === 'string' && r.body.conversationId.length > 0)),
  ).length;
  // 200 whose body exceeded the read cap — never judged grounded.
  const oversized200 = results.filter((r) => r.status === 200 && r.bodyTooLarge).length;
  // Failures: anything that is not a grounded 200. CHAT_BUSY is
  // counted separately (cap working) but abortReason still rejects
  // it at these stages — see header.
  // Cross-stage conversation reuse: stage 10 returning stage-5
  // visitors' conversationIds for fresh sessions PASSed — the
  // mapping check was within-stage only (team3 1232 mock).
  const isCrossStageConv = (r) => r.status === 200
    && typeof r.body?.conversationId === 'string'
    && priorConversationIds.has(r.body.conversationId);
  const crossStageConversation200 = results.filter(isCrossStageConv).length;
  const failures = results.filter(
    (r) => !isBusy(r) && (r.status !== 200 || !isGroundedBody(r.body, r.sentSessionId)
      || isConversationMismatch(r) || isCrossStageConv(r) || isNonJson(r) || isLatencyLie(r) || isShapeBad(r) || isCacheHit(r) || isCorsBad(r)),
  ).length;
  return {
    stage: concurrency,
    total,
    byStatus,
    failures,
    errorRate: total ? failures / total : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: latencies[latencies.length - 1] ?? 0,
    chatBusy: results.filter(isBusy).length,
    badGateway: results.filter((r) => r.status === 502).length,
    rateLimited: results.filter((r) => r.status === 429).length,
    authFailures: results.filter((r) => r.status === 401 || r.status === 403).length,
    fallback200,
    takeover200,
    empty200,
    unavailable200,
    redirects,
    error200,
    degraded200,
    conversationMismatch200,
    nonJson200,
    latencyLie200,
    nonAnswer200,
    shape200,
    sessionMismatch200,
    oversized200,
    cacheHit200,
    cors200,
    crossStageConversation200,
    conversationIds: [...new Set(results
      .filter((r) => r.status === 200 && typeof r.body?.conversationId === 'string')
      .map((r) => r.body.conversationId))],
  };
}

/**
 * Why a health sample cannot support a verdict, or null. /api/health
 * stays 200 while degraded (database disconnected — health.ts), and a
 * 200 with missing fields (wrong service / old build) used to skip
 * every check: both PASSed a clean-looking stage (team3 2026-12-21
 * 16:32 mock). Fields absent entirely (unit-test fixtures) are not
 * judged; a real sample always carries status/database/uptime/rss.
 */
export function healthSampleReason(sample, prefix = 'health') {
  if (!sample) return null;
  // Cache-served health/detailed (HIT/Age) PASSed: headers were
  // never captured for health, so a replayed sample could bind
  // the verdict to a dead instance (team3 0832 mock).
  if (sample.cacheHit) return `${prefix} was cache-served (cache HIT/Age header) — replayed sample, verdict invalid`;
  if (sample.detailedCacheHit) return `${prefix} detailed was cache-served (cache HIT/Age header) — replayed sample, verdict invalid`;
  if (sample.status != null && sample.status !== 200) {
    return `${prefix} returned ${sample.status} — origin/proxy unhealthy, stage verdict invalid`;
  }
  if (sample.detailedStatus != null && sample.detailedStatus !== 200) {
    return `${prefix} detailed returned ${sample.detailedStatus} — dependency unhealthy, stage verdict invalid`;
  }
  if (sample.database != null && sample.database !== 'connected') {
    return `${prefix} database=${sample.database} — /api/health stays 200 while degraded, stage verdict invalid`;
  }
  // Body-level status was never captured (sample.status is the HTTP
  // code): health 200 {status:'degraded'} and detailed 200
  // {status:'degraded', checks.database.status:'unavailable'} both
  // PASSed (team3 2232 mock). Real bodies say 'ok' / 'healthy'.
  if (sample.bodyStatus != null && sample.bodyStatus !== 'ok') {
    return `${prefix} body status=${JSON.stringify(sample.bodyStatus)} — origin reports degraded, stage verdict invalid`;
  }
  if (sample.detailedBodyStatus != null && sample.detailedBodyStatus !== 'ok') {
    return `${prefix} detailed body status=${JSON.stringify(sample.detailedBodyStatus)} — dependency degraded, stage verdict invalid`;
  }
  if (sample.detailedDatabaseStatus != null && sample.detailedDatabaseStatus !== 'healthy') {
    return `${prefix} detailed database status=${JSON.stringify(sample.detailedDatabaseStatus)} — dependency degraded, stage verdict invalid`;
  }
  // Detailed 200 {} (wrong service / stripped payload) skipped every
  // detailed check because commit/uptime were simply absent.
  // Detailed 200 {commit, uptime} only — no body status, no
  // checks.database — still skipped the degraded checks, and a
  // health 200 with no body status / no eventLoopLagP95Ms / a
  // different service name PASSed with the lag freeze signal
  // simply absent (team3 0032 mock). Real payloads (health.ts)
  // always carry status, service='saas-api', lag, and checks.
  if (sample.detailedStatus === 200 && (sample.detailedCommit == null || sample.detailedUptime == null
      || sample.detailedBodyStatus == null || sample.detailedDatabaseStatus == null)) {
    return `${prefix} detailed returned 200 with missing commit/uptime/status/checks — incomplete detailed sample, verdict cannot be bound to a build/instance`;
  }
  // Version missing/garbage-typed on both, detailed startedAt
  // missing, checks.email/dataSourceEncryption stripped, and
  // database latencyMs missing/fractional all PASSed (team3 0832
  // mock). Real health.ts always carries version (string),
  // startedAt, both ops checks (types judged, values are ops
  // gates judged elsewhere), and an integer DB ping latency.
  // Fields undefined = unit fixture, unjudged; null = real
  // sample missing the field, refused.
  const versionOk = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 64 && !/[\s\u0000-\u001f]/.test(v);
  if (sample.status === 200 && sample.version !== undefined && !versionOk(sample.version)) {
    return `${prefix} version=${JSON.stringify(sample.version ?? null)} is missing/not a version string — incomplete sample, verdict cannot be bound to a build`;
  }
  if (sample.detailedStatus === 200 && sample.detailedVersion !== undefined && !versionOk(sample.detailedVersion)) {
    return `${prefix} detailed version=${JSON.stringify(sample.detailedVersion ?? null)} is missing/not a version string — incomplete detailed sample, verdict invalid`;
  }
  if (sample.detailedStatus === 200 && sample.detailedStartedAt !== undefined) {
    const startedMs = typeof sample.detailedStartedAt === 'string' ? Date.parse(sample.detailedStartedAt) : NaN;
    if (!Number.isFinite(startedMs)) {
      return `${prefix} detailed startedAt=${JSON.stringify(sample.detailedStartedAt ?? null)} is missing/not an ISO timestamp — incomplete detailed sample, verdict invalid`;
    }
    if (sample.detailedUptime != null && sample.sampledAtMs != null
        && Math.abs((sample.sampledAtMs - startedMs) / 1000 - sample.detailedUptime) > 300) {
      return `${prefix} detailed startedAt ${sample.detailedStartedAt} + uptime ${sample.detailedUptime}s does not reach sample time — samples describe different/restarted instances, verdict invalid`;
    }
  }
  if (sample.detailedStatus === 200 && sample.detailedChecks !== undefined) {
    const c = sample.detailedChecks;
    if (!c || typeof c.customerDeliverableSender !== 'boolean'
        || typeof c.verificationEnforced !== 'boolean'
        || typeof c.encryptionStatus !== 'string' || !c.encryptionStatus) {
      return `${prefix} detailed checks email/dataSourceEncryption missing or garbage-typed — stripped/old-build detailed sample, verdict invalid`;
    }
    // encryptionStatus 'banana' PASSed on string-ness; real
    // encryptionKeyStatus() is configured|missing|invalid, and
    // checks.ops.trustProxyTwoHops missing/'yes' PASSed because
    // it was never captured (team3 1032 mock). Value false is
    // judged by trustProxyReason on non-localhost runs only.
    if (!['configured', 'missing', 'invalid'].includes(c.encryptionStatus)) {
      return `${prefix} detailed checks dataSourceEncryption status=${JSON.stringify(c.encryptionStatus)} is not configured/missing/invalid — stripped/old-build detailed sample, verdict invalid`;
    }
    if (c.trustProxyTwoHops !== undefined && typeof c.trustProxyTwoHops !== 'boolean') {
      return `${prefix} detailed checks ops.trustProxyTwoHops=${JSON.stringify(c.trustProxyTwoHops ?? null)} is missing/not a boolean — stripped/old-build detailed sample, TRUST_PROXY state unproven, verdict invalid`;
    }
    // ops.validateEnvStrict:'yes' / emailProviderConfigured:1
    // PASSed — never captured (team3 1232 mock). Values are ops
    // gates judged elsewhere; types must be boolean.
    for (const field of ['validateEnvStrict', 'emailProviderConfigured']) {
      if (c[field] !== undefined && typeof c[field] !== 'boolean') {
        return `${prefix} detailed checks ops.${field}=${JSON.stringify(c[field] ?? null)} is missing/not a boolean — stripped/old-build detailed sample, verdict invalid`;
      }
    }
  }
  // error keys beside status ok/healthy PASSed: health
  // {status:'ok',error:'partial'} and checks.database
  // {status:'healthy',error:'partial'} (team3 1032 mock). Real
  // health bodies carry no error/code keys.
  if (sample.bodyHasErrorKey || sample.detailedBodyHasErrorKey || sample.detailedDbHasErrorKey
      || sample.detailedChecksHasErrorKey) {
    return `${prefix} health/detailed body carries error/code/degraded/success keys beside ok/healthy — not this API's health payload, verdict invalid`;
  }
  // Extra keys PASSed: health {admin:true, checks:{database:
  // unavailable}}, detailed {admin, database:'disconnected',
  // checks.extra, checks.email.status:'error', ops.admin}
  // (team3 1432 mock). Real bodies/checks are closed sets.
  if (sample.bodyDuplicateKeys || sample.detailedDuplicateKeys) {
    return `${prefix} health/detailed body carries duplicate JSON keys — not this API's health payload (res.json never duplicates), verdict invalid`;
  }
  if (sample.bodyShapeBad || sample.detailedShapeBad) {
    return `${prefix} health/detailed body carries keys beyond the real health payload shape — not this API's health payload, verdict invalid`;
  }
  if (sample.detailedStatus === 200 && sample.detailedDbLatencyMs !== undefined
      && !Number.isInteger(sample.detailedDbLatencyMs)) {
    return `${prefix} detailed database latencyMs=${JSON.stringify(sample.detailedDbLatencyMs ?? null)} is missing/not an integer — incomplete detailed sample, verdict invalid`;
  }
  if (sample.status === 200 && (sample.uptime == null || sample.rssMb == null || sample.database == null || !sample.commit
      || sample.bodyStatus == null || sample.eventLoopLagP95Ms == null)) {
    return `${prefix} returned 200 with missing commit/uptime/rss/database/status/lag — incomplete sample, verdict cannot be bound to a build`;
  }
  if (sample.status === 200 && sample.service !== 'saas-api') {
    return `${prefix} service=${JSON.stringify(sample.service ?? null)} is not saas-api — sample describes a different service, verdict invalid`;
  }
  if (sample.detailedStatus === 200 && sample.detailedService !== 'saas-api') {
    return `${prefix} detailed service=${JSON.stringify(sample.detailedService ?? null)} is not saas-api — sample describes a different service, verdict invalid`;
  }
  // Garbage-typed fields ("abc" uptime, "lots" rssMb) made every
  // numeric comparison false and PASSed (team3 1832 mock). Detailed
  // rss/lag/heap and lag-max were not captured/judged at all:
  // detailed {rssMb:9999, lag:99999}, heapUsed>heapTotal, and
  // lagMax<p95 all PASSed beside a clean /health (team3 0632).
  // Real health.ts values are Math.round integers.
  for (const field of ['uptime', 'rssMb', 'eventLoopLagP95Ms', 'eventLoopLagMaxMs', 'heapUsedMb', 'heapTotalMb',
    'detailedUptime', 'detailedRssMb', 'detailedLagP95Ms', 'detailedLagMaxMs', 'detailedHeapUsedMb', 'detailedHeapTotalMb',
    'eventLoopLagRecentP95Ms', 'eventLoopLagRecentMaxMs', 'detailedLagRecentP95Ms', 'detailedLagRecentMaxMs',
    'eventLoopLagRecentWindowMs', 'eventLoopLagRecentSamples', 'detailedLagRecentWindowMs', 'detailedLagRecentSamples']) {
    if (sample[field] != null && !Number.isInteger(sample[field])) {
      return `${prefix} ${field}=${JSON.stringify(sample[field])} is not a finite number (integer required) — sample cannot support a verdict`;
    }
  }
  // Finite-but-impossible values (rssMb:-5, lag:-5) PASSed every
  // comparison before (team3 2032 mock).
  for (const field of ['uptime', 'rssMb', 'eventLoopLagP95Ms', 'eventLoopLagMaxMs', 'heapUsedMb', 'heapTotalMb',
    'healthMs', 'detailedMs', 'detailedUptime', 'detailedRssMb', 'detailedLagP95Ms', 'detailedLagMaxMs',
    'detailedHeapUsedMb', 'detailedHeapTotalMb', 'eventLoopLagRecentP95Ms', 'eventLoopLagRecentMaxMs',
    'detailedLagRecentP95Ms', 'detailedLagRecentMaxMs',
    'eventLoopLagRecentWindowMs', 'eventLoopLagRecentSamples', 'detailedLagRecentWindowMs', 'detailedLagRecentSamples']) {
    if (sample[field] != null && Number.isFinite(sample[field]) && sample[field] < 0) {
      return `${prefix} ${field}=${sample[field]} is negative — impossible sample, verdict invalid`;
    }
  }
  // Numeric commit 1234567 stringified into a hex-looking SHA and
  // PASSed; real commit is a string slice (team3 0632 mock).
  if (sample.status === 200 && sample.commit != null
      && (typeof sample.commit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sample.commit) || /^0+$/.test(sample.commit))) {
    return `${prefix} commit=${JSON.stringify(sample.commit)} is not a >=7-char hex SHA — verdict cannot bind to a build`;
  }
  if (sample.detailedCommit != null
      && (typeof sample.detailedCommit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sample.detailedCommit) || /^0+$/.test(sample.detailedCommit))) {
    return `${prefix} detailed commit=${JSON.stringify(sample.detailedCommit)} is not a >=7-char hex SHA — verdict cannot bind to a build`;
  }
  if (sample.version != null && sample.detailedVersion != null && sample.version !== sample.detailedVersion) {
    return `${prefix} detailed version ${JSON.stringify(sample.detailedVersion)} != health version ${JSON.stringify(sample.version)} — samples describe different builds, verdict invalid`;
  }
  // Absurd uptime (999999999s ≈ 31 years) PASSed; no Render instance
  // lives a year (team3 0632 mock).
  for (const field of ['uptime', 'detailedUptime']) {
    if (sample[field] != null && sample[field] > 366 * 86_400) {
      return `${prefix} ${field}=${sample[field]}s is absurd (>1 year) — impossible sample, verdict invalid`;
    }
  }
  for (const [used, total, label] of [['heapUsedMb', 'heapTotalMb', ''], ['detailedHeapUsedMb', 'detailedHeapTotalMb', ' detailed']]) {
    if (sample[used] != null && sample[total] != null && sample[used] > sample[total]) {
      return `${prefix}${label} heapUsedMb=${sample[used]} > heapTotalMb=${sample[total]} — impossible sample, verdict invalid`;
    }
  }
  // heapUsed 300MB inside rss 200MB PASSed: RSS contains the
  // heap, so rss < heapUsed (beyond rounding) is impossible;
  // heap 0 is not a running Node process either (0832 mock).
  for (const [used, total, rss, label] of [['heapUsedMb', 'heapTotalMb', 'rssMb', ''], ['detailedHeapUsedMb', 'detailedHeapTotalMb', 'detailedRssMb', ' detailed']]) {
    if (sample[used] != null && sample[used] < 1) return `${prefix}${label} heapUsedMb=${sample[used]} — impossible sample, verdict invalid`;
    if (sample[total] != null && sample[total] < 1) return `${prefix}${label} heapTotalMb=${sample[total]} — impossible sample, verdict invalid`;
    if (sample[used] != null && sample[rss] != null && sample[rss] + 2 < sample[used]) {
      return `${prefix}${label} rssMb=${sample[rss]} < heapUsedMb=${sample[used]} — impossible sample, verdict invalid`;
    }
  }
  for (const [max, p95, label] of [['eventLoopLagMaxMs', 'eventLoopLagP95Ms', ''], ['detailedLagMaxMs', 'detailedLagP95Ms', ' detailed'],
    ['eventLoopLagRecentMaxMs', 'eventLoopLagRecentP95Ms', ' recent'], ['detailedLagRecentMaxMs', 'detailedLagRecentP95Ms', ' detailed-recent']]) {
    if (sample[max] != null && sample[p95] != null && sample[max] < sample[p95]) {
      return `${prefix}${label} event-loop lag max ${sample[max]}ms < p95 ${sample[p95]}ms — impossible sample, verdict invalid`;
    }
  }
  // Stale/garbage health timestamp was never captured: a cached
  // 2020 health body PASSed within the continuity tolerance
  // (team3 0632 mock). 600s allows real clock skew; absent
  // timestamp (fixtures) is unjudged.
  for (const [field, label] of [['timestamp', ''], ['detailedTimestamp', ' detailed']]) {
    if (sample[field] == null) continue;
    const parsed = typeof sample[field] === 'string' ? Date.parse(sample[field]) : NaN;
    if (!Number.isFinite(parsed)) {
      return `${prefix}${label} timestamp=${JSON.stringify(sample[field])} is not an ISO timestamp — sample cannot support a verdict`;
    }
    if (sample.sampledAtMs != null && Math.abs(sample.sampledAtMs - parsed) > 600_000) {
      return `${prefix}${label} timestamp ${sample[field]} is stale vs sample time — cached health, verdict invalid`;
    }
  }
  // Detailed sample was status-only: an old-build / just-restarted
  // detailed (commit old9999, uptime 5) beside a good /health PASSed,
  // and a stalled detailed probe was never timed (team3 2032 mock).
  if (sample.detailedMs != null && sample.detailedMs > MAX_HEALTH_MS) {
    return `${prefix} detailed took ${sample.detailedMs}ms — cold wake or stall, not a warm origin`;
  }
  if (sample.commit && sample.detailedCommit
      && !String(sample.commit).toLowerCase().startsWith(String(sample.detailedCommit).toLowerCase())
      && !String(sample.detailedCommit).toLowerCase().startsWith(String(sample.commit).toLowerCase())) {
    return `${prefix} detailed commit ${sample.detailedCommit} != health commit ${sample.commit} — samples describe different builds/instances, verdict invalid`;
  }
  if (sample.uptime != null && sample.detailedUptime != null
      && Math.abs(sample.uptime - sample.detailedUptime) > 120) {
    return `${prefix} detailed uptime ${sample.detailedUptime}s vs health uptime ${sample.uptime}s — samples describe different/restarted instances, verdict invalid`;
  }
  if (sample.healthMs != null && sample.healthMs > MAX_HEALTH_MS) {
    return `${prefix} took ${sample.healthMs}ms — cold wake or stall, not a warm origin; wait, confirm health is fast, rerun`;
  }
  if (sample.rssMb != null && sample.rssMb > ABORT.maxRssMb) {
    return `${prefix} RSS ${sample.rssMb}MB > ${ABORT.maxRssMb}MB — OOM climb already present, stage verdict invalid`;
  }
  if (sample.detailedRssMb != null && sample.detailedRssMb > ABORT.maxRssMb) {
    return `${prefix} detailed RSS ${sample.detailedRssMb}MB > ${ABORT.maxRssMb}MB — OOM climb / different instance, stage verdict invalid`;
  }
  if (sample.eventLoopLagP95Ms != null && sample.eventLoopLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `${prefix} event-loop lag p95 ${sample.eventLoopLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze already present`;
  }
  if (sample.detailedLagP95Ms != null && sample.detailedLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `${prefix} detailed event-loop lag p95 ${sample.detailedLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze / different instance, stage verdict invalid`;
  }
  // Health vs detailed divergence: parallel samples of ONE
  // process with rss 200 vs 449 / lag p95 10 vs 999 PASSed
  // because each was under its own ceiling (0832 mock).
  for (const [a, b, limit, label] of [['rssMb', 'detailedRssMb', 150, 'RSS'], ['eventLoopLagP95Ms', 'detailedLagP95Ms', 500, 'event-loop lag p95'], ['heapUsedMb', 'detailedHeapUsedMb', 150, 'heapUsed']]) {
    if (sample[a] != null && sample[b] != null && Math.abs(sample[a] - sample[b]) > limit) {
      return `${prefix} ${label} health=${sample[a]} vs detailed=${sample[b]} diverge — samples describe different instances, verdict invalid`;
    }
  }
  if (sample.timestamp != null && sample.detailedTimestamp != null) {
    const t1 = Date.parse(sample.timestamp); const t2 = Date.parse(sample.detailedTimestamp);
    if (Number.isFinite(t1) && Number.isFinite(t2) && Math.abs(t1 - t2) > 120_000) {
      return `${prefix} health timestamp ${sample.timestamp} vs detailed ${sample.detailedTimestamp} diverge >120s — samples describe different instances or cached health, verdict invalid`;
    }
  }
  // Non-JSON health/detailed 200 (proxy/cache page carrying JSON
  // text) PASSed — real res.json is application/json (team3 0232).
  for (const [field, label] of [['contentType', ''], ['detailedContentType', ' detailed']]) {
    if (sample[field] === null || (sample[field] != null && !isJsonContentType(sample[field]))) {
      return `${prefix}${label} content-type ${JSON.stringify(sample[field])} is not application/json — sample did not come from the API, verdict invalid`;
    }
  }
  // Async pool queue was captured but never judged: detailed
  // asyncPool {total:10, idle:0, waiting:25} beside clean chats
  // PASSed although DB work was queueing for a connection
  // (team3 0232 mock). Absent pool (flag off) is unjudged.
  if (sample.asyncPool != null) {
    const waiting = sample.asyncPool.waiting;
    if (!Number.isInteger(waiting) || waiting < 0) {
      return `${prefix} asyncPool.waiting=${JSON.stringify(waiting ?? null)} is not a finite >=0 integer — sample cannot support a verdict`;
    }
    // Impossible pool shape {total:0, idle:99, waiting:0} PASSed —
    // only waiting was judged (team3 0432 mock). Fractional pool
    // {total:2.5, idle:1.5} PASSed too (team3 0632 mock).
    const { total, idle } = sample.asyncPool;
    // asyncPool {total:999999, idle:0, waiting:0, admin:true}
    // PASSed — extra keys and an absurd pool size unjudged (1632).
    if (!isPlainObject(sample.asyncPool)
        || Object.keys(sample.asyncPool).some((k) => !['total', 'idle', 'waiting'].includes(k))
        || !Number.isInteger(total) || total < 1 || total > 1000 || !Number.isInteger(idle) || idle < 0 || idle > total) {
      return `${prefix} asyncPool total=${JSON.stringify(total ?? null)} idle=${JSON.stringify(idle ?? null)} is an impossible pool shape — sample cannot support a verdict`;
    }
    if (waiting > 0) {
      return `${prefix} asyncPool waiting=${waiting} (total=${sample.asyncPool.total} idle=${sample.asyncPool.idle}) — DB pool saturated, stage verdict invalid`;
    }
  }
  // rssMb:0 is not a running Node process (negative was already
  // refused; zero PASSed every comparison, team3 0432 mock).
  // rssMb:1 PASSed too — a live Node process is tens of MB (0632).
  if (sample.rssMb != null && sample.rssMb < 10) {
    return `${prefix} rssMb=${sample.rssMb} — impossible sample, verdict invalid`;
  }
  if (sample.detailedRssMb != null && sample.detailedRssMb < 10) {
    return `${prefix} detailed rssMb=${sample.detailedRssMb} — impossible sample, verdict invalid`;
  }
  // Detailed DB ping latency was never captured: latencyMs:45000
  // (DB stall) beside clean chats PASSed (team3 0432 mock). A ping
  // slower than the health budget is not a healthy dependency.
  if (sample.detailedDbLatencyMs != null
      && (!Number.isFinite(sample.detailedDbLatencyMs) || sample.detailedDbLatencyMs < 0
        || sample.detailedDbLatencyMs > MAX_HEALTH_MS)) {
    return `${prefix} detailed database latencyMs=${JSON.stringify(sample.detailedDbLatencyMs)} — DB ping stalled/garbage, stage verdict invalid`;
  }
  return null;
}

/**
 * Cold-wake gate for the warmup sample. 2026-12-21 15:53 live probe:
 * first health 30.04s, uptime 18s — the harness recorded neither the
 * latency nor the fresh uptime and would have started stage 5 on a
 * just-woken instance, measuring wake-up as load (or masking it).
 */
/** Cold-uptime only, split from warmupReason: --allow-cold (fresh
 *  local dev server) waived the WHOLE warmup reason, so a degraded
 *  warmup sample (database disconnected) proceeded to mint + stage
 *  + PASS on localhost (team3 0232 mock). Allow-cold may waive
 *  this uptime check and nothing else. */
export function coldUptimeReason(sample) {
  if (sample?.uptime != null && sample.uptime < MIN_WARM_UPTIME_SECONDS) {
    return `uptime ${sample.uptime}s < ${MIN_WARM_UPTIME_SECONDS}s — instance just cold-woke/restarted; wait for a warm instance and rerun, do not record a verdict`;
  }
  return null;
}

export function warmupReason(sample) {
  return healthSampleReason(sample, 'health warmup') || coldUptimeReason(sample);
}

/**
 * Verdict must bind to the shipped build: a green run against an old
 * deploy (pre-keep-alive-fix) PASSed and could be recorded as the
 * gate result (team3 1832 mock). Expected may be short or full SHA.
 */
export function expectCommitReason(sample, expected) {
  if (!expected) return null;
  const actual = String(sample?.commit || '').trim().toLowerCase();
  const exp = String(expected).trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(exp) || /^0+$/.test(exp)) return `expected commit ${JSON.stringify(exp)} is not a >=7-char hex SHA — cannot bind a verdict to it`;
  if (!actual) return `health sample has no commit — cannot verify expected build ${exp}`;
  // Actual "abc" prefix-matched any expected SHA starting abc, and a
  // garbage actual equal to a garbage expected bound to nothing
  // (team3 2032 mock). Real /api/health exposes slice(0,7) hex.
  if (!/^[0-9a-f]{7,40}$/.test(actual) || /^0+$/.test(actual)) return `health commit ${JSON.stringify(actual)} is not a >=7-char hex SHA — cannot verify expected build ${exp}`;
  if (actual.startsWith(exp) || exp.startsWith(actual)) return null;
  return `health commit ${actual} != expected ${exp} — wrong/old build, verdict would not describe the shipped code`;
}

/** Restart/deploy between two samples (e.g. during the 65s settle).
 *  Commit compare is case-insensitive: abc1234 -> ABC1234 aborted a
 *  clean stage as a mid-run deploy (team3 2232 false-FAIL mock).
 *  Uptime must also advance with wall time: +100000s between samples
 *  (older instance behind the LB) PASSed, and a frozen uptime across
 *  the 65s settle means stale/cached health (team3 2232 mock).
 *  Samples carry sampledAtMs; fixtures without it skip the check. */
export function continuityReason(prev, next) {
  if (prev?.commit && next?.commit
      && String(prev.commit).toLowerCase() !== String(next.commit).toLowerCase()) {
    return `commit changed ${prev.commit} -> ${next.commit} between health samples — deploy landed mid-run, results invalid`;
  }
  // Version or startedAt changing mid-run is a deploy/restart
  // even when commit/uptime happen to line up (team3 0832).
  if (prev?.version && next?.version && prev.version !== next.version) {
    return `version changed ${prev.version} -> ${next.version} between health samples — deploy landed mid-run, results invalid`;
  }
  if (prev?.detailedStartedAt && next?.detailedStartedAt && prev.detailedStartedAt !== next.detailedStartedAt) {
    return `detailed startedAt changed ${prev.detailedStartedAt} -> ${next.detailedStartedAt} between health samples — process restarted mid-run, results invalid`;
  }
  if (prev?.uptime != null && next?.uptime != null && next.uptime < prev.uptime) {
    return `uptime reset ${prev.uptime}s -> ${next.uptime}s between health samples — process restarted mid-run`;
  }
  if (prev?.uptime != null && next?.uptime != null
      && prev.sampledAtMs != null && next.sampledAtMs != null) {
    const elapsed = (next.sampledAtMs - prev.sampledAtMs) / 1000;
    const delta = next.uptime - prev.uptime;
    if (elapsed >= 0 && Math.abs(delta - elapsed) > 30) {
      return `uptime advanced ${delta}s over ${Math.round(elapsed)}s wall time between health samples — samples describe different instances or stale/cached health, verdict invalid`;
    }
  }
  return null;
}

/** Pure abort decision — exported for unit tests. Null = pass. */
export function abortReason(summary, before, after) {
  if (!summary.total) return 'stage sent zero turns — no verdict can be recorded from an empty stage';
  // A health sample that itself failed (proxy 502 / unreachable) has
  // null commit/uptime/rss, so every check below would silently skip
  // and a clean-looking stage would PASS while /api/health is down.
  for (const [label, sample] of [['before', before], ['after', after]]) {
    const bad = healthSampleReason(sample, `health ${label} stage`);
    if (bad) return bad;
  }
  if (summary.authFailures > 0) return 'auth failure — tenant/token/origin setup is wrong, not a load result';
  if (summary.badGateway > 0) return `${summary.badGateway} HTTP 502 — proxy/origin failure, the exact 2026-12-20 failure class (see per-turn attribution headers above)`;
  if (summary.rateLimited > 0) return `${summary.rateLimited} HTTP 429 — chat rate-limit window (20/min/IP) hit; run is invalid, wait 65s and rerun, do not record as load pass/fail`;
  if (summary.chatBusy > 0) return `${summary.chatBusy} HTTP 503 CHAT_BUSY at stage ${summary.stage} — cap is 20 in-flight, so external load or a slot leak invalidates this run`;
  if ((summary.redirects ?? 0) > 0) return `${summary.redirects} HTTP 3xx redirect — verdict must describe the named base/origin, not wherever a redirect chain lands (redirects are not followed)`;
  if (summary.fallback200 > 0 || summary.empty200 > 0 || summary.takeover200 > 0 || (summary.unavailable200 ?? 0) > 0 || (summary.error200 ?? 0) > 0 || (summary.degraded200 ?? 0) > 0 || (summary.conversationMismatch200 ?? 0) > 0 || (summary.nonJson200 ?? 0) > 0 || (summary.latencyLie200 ?? 0) > 0 || (summary.nonAnswer200 ?? 0) > 0 || (summary.shape200 ?? 0) > 0 || (summary.sessionMismatch200 ?? 0) > 0 || (summary.oversized200 ?? 0) > 0 || (summary.cacheHit200 ?? 0) > 0 || (summary.cors200 ?? 0) > 0 || (summary.crossStageConversation200 ?? 0) > 0) {
    return `${summary.fallback200} fallback + ${summary.empty200} empty/non-string + ${summary.takeover200 ?? 0} human-takeover + ${summary.unavailable200 ?? 0} unavailable-text + ${summary.error200 ?? 0} error/code 200 + ${summary.degraded200 ?? 0} persistence-degraded + ${summary.conversationMismatch200 ?? 0} conversation-mismatch + ${summary.nonJson200 ?? 0} non-JSON + ${summary.latencyLie200 ?? 0} latency-lie + ${summary.nonAnswer200 ?? 0} non-answer-strategy + ${summary.shape200 ?? 0} stripped/garbage-shape-or-echo + ${summary.sessionMismatch200 ?? 0} session-mismatch + ${summary.oversized200 ?? 0} oversized-body + ${summary.cacheHit200 ?? 0} cache-hit + ${summary.cors200 ?? 0} cors-unreadable + ${summary.crossStageConversation200 ?? 0} cross-stage-conversation-reuse 200 answers — visitors did not get a grounded AI answer`;
  }
  if (summary.total < turnsForStage(summary.stage)) {
    return `incomplete stage: ${summary.total}/${turnsForStage(summary.stage)} turns sent — a partial stage cannot PASS`;
  }
  if (summary.errorRate > ABORT.maxErrorRate) return `error rate ${(summary.errorRate * 100).toFixed(1)}% > ${ABORT.maxErrorRate * 100}%`;
  if (summary.p95Ms > ABORT.maxP95Ms) return `p95 ${summary.p95Ms}ms > ${ABORT.maxP95Ms}ms`;
  const continuity = continuityReason(before, after);
  if (continuity) return continuity;
  if (after?.rssMb != null && after.rssMb > ABORT.maxRssMb) return `RSS ${after.rssMb}MB > ${ABORT.maxRssMb}MB — OOM climb`;
  if (after?.eventLoopLagP95Ms != null && after.eventLoopLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `event-loop lag p95 ${after.eventLoopLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze (sync bridge?)`;
  }
  return null;
}

/** Full per-stage verdict. The after-stage sample was judged by
 *  abortReason only: trustProxyTwoHops flipping false (or the
 *  commit drifting) DURING stage 10 still printed ALL STAGES
 *  PASS, because trust/commit were checked at warmup and
 *  before-stage preflight but never on the final sample
 *  (team3 1232). Non-localhost verdicts re-prove both after
 *  every stage, the last one included. */
export function stageVerdictReason(summary, before, after, { requireTrustProxy = false, expectCommit = '' } = {}) {
  return abortReason(summary, before, after)
    || (requireTrustProxy ? trustProxyReason(after) : null)
    || expectCommitReason(after, expectCommit);
}

/** Headers that attribute a failure to Vercel edge / Render edge / origin. */
export const ATTRIBUTION_HEADERS = [
  'server', 'x-vercel-id', 'x-vercel-cache', 'x-render-origin-server',
  'cf-ray', 'cf-cache-status', 'x-cache', 'x-cache-status', 'x-proxy-cache', 'x-cache-hits',
  'x-nextjs-cache', 'x-drupal-cache', 'x-litespeed-cache', 'x-cache-lookup', 'x-sucuri-cache', 'server-timing', 'last-modified',
  'x-varnish', 'refresh', 'location', 'age', 'x-age', 'x-served-from', 'x-served-by', 'date', 'access-control-allow-origin', 'warning', 'x-request-id', 'retry-after', 'content-type',
];

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`REFUSED: ${parsed.error}.`);
    process.exit(2);
  }
  const has = (flag) => parsed.flags.has(flag);
  const valueOf = (flag, fallback) => (flag in parsed.values ? parsed.values[flag] : fallback);

  const base = valueOf('--base', 'http://127.0.0.1:3000').replace(/\/$/, '');
  const baseBad = baseUrlError(base);
  if (baseBad) {
    console.error(`REFUSED: ${baseBad}.`);
    process.exit(2);
  }
  const stages = parseStages(valueOf('--stages', '5,10'));
  const question = valueOf('--question', DEFAULT_QUESTION);
  const questionBad = questionError(question);
  if (questionBad) {
    console.error(`REFUSED: ${questionBad}.`);
    process.exit(2);
  }
  const tenant = valueOf('--tenant', process.env.BURFLOW_LOAD_TENANT || '').trim();
  const tenantBad = tenantError(tenant);
  if (tenantBad) {
    console.error(`REFUSED: ${tenantBad}.`);
    process.exit(2);
  }
  const suppliedToken = process.env.BURFLOW_LOAD_TOKEN || '';
  const originRaw = valueOf('--origin', new URL(base).origin);
  const originBad = originUrlError(originRaw);
  if (originBad) {
    console.error(`REFUSED: ${originBad}.`);
    process.exit(2);
  }
  const origin = new URL(originRaw).origin;
  const settleSeconds = parseSettleSeconds(valueOf('--settle-seconds', String(DEFAULT_SETTLE_SECONDS)));
  if (settleSeconds === null) {
    console.error(`REFUSED: --settle-seconds must be a finite number 0-${MAX_SETTLE_SECONDS} — Infinity/huge values overflow the timer to 1ms and stage 10 would start inside the rate-limit window.`);
    process.exit(2);
  }
  const expectCommit = valueOf('--expect-commit', process.env.BURFLOW_LOAD_EXPECT_COMMIT || '');

  if (!stages) {
    console.error('REFUSED: --stages must be strictly increasing comma-separated integers 1-20 (e.g. 5,10); an empty/invalid/non-escalating stage list must never print PASS.');
    process.exit(2);
  }
  // Print the NORMALIZED base origin, never the raw --base: a
  // Cyrillic-homograph base printed verbatim in the plan/verdict
  // line while origin printed punycoded (team3 0232 dry-run).
  // Plan line binds the expected build + settle too (ops0432): a
  // dry-run/plan log pasted into a report must prove WHICH shipped
  // commit the verdict binds to — base/tenant/stages alone did not.
  const expectCommitShown = expectCommit.trim()
    ? expectCommit.trim().toLowerCase() : '(unset)';
  console.log(`staged load test: base=${new URL(base).origin} stages=${stages.join(',')} tenant=${tenant || '(unset)'} origin=${origin} expectCommit=${expectCommitShown} settle=${settleSeconds}s question=${JSON.stringify(question)}`);
  console.log(`abort criteria: ${JSON.stringify(ABORT)} + any 502 / 429 / CHAT_BUSY / fallback-200 / restart / commit change / auth failure`);

  if (!isLocalhost(base) && !(has('--i-have-approval') && process.env.BURFLOW_LOAD_APPROVED === '1')) {
    console.error('REFUSED: non-localhost base requires --i-have-approval AND BURFLOW_LOAD_APPROVED=1 (Burhan approval for this run).');
    process.exit(2);
  }
  // --allow-cold on a prod plan, garbage --expect-commit on a
  // localhost dry-run, and a garbage supplied token on a dry-run
  // all printed clean plans (team3 1432): a plan that could
  // never legally run must not read like an approved gate plan.
  if (has('--allow-cold') && !isLocalhost(base)) {
    console.error('REFUSED: --allow-cold is localhost-only — a non-localhost gate run must start on a warm instance.');
    process.exit(2);
  }
  if (expectCommit && (!/^[0-9a-f]{7,40}$/i.test(expectCommit.trim()) || /^0+$/.test(expectCommit.trim()))) {
    console.error('REFUSED: --expect-commit is not a >=7-char hex SHA — cannot bind a verdict to it.');
    process.exit(2);
  }
  if (suppliedToken) {
    const suppliedBad = widgetTokenReason(suppliedToken, { origin })
      || suppliedTokenLifetimeReason(suppliedToken, settleSeconds);
    if (suppliedBad) {
      console.error(`REFUSED: supplied BURFLOW_LOAD_TOKEN ${suppliedBad}`);
      process.exit(2);
    }
  }
  const bindingBad = gateBindingReason({ base, origin, question });
  if (bindingBad) {
    console.error(`REFUSED: ${bindingBad}`);
    process.exit(2);
  }
  // A non-localhost dry-run plan with --stages 1, settle 0, no
  // tenant, or a garbage expect-commit printed clean exit 0 —
  // a plan that could never legally run reads like an approved
  // gate plan in a report (team3 1232). Same binding, dry or not.
  if (!isLocalhost(base)) {
    if (!tenant) {
      console.error('REFUSED: set BURFLOW_LOAD_TENANT or --tenant (homepage tenant slug for the retest).');
      process.exit(2);
    }
    if (!expectCommit || !/^[0-9a-f]{7,40}$/i.test(expectCommit.trim()) || /^0+$/.test(expectCommit.trim())) {
      console.error('REFUSED: non-localhost run requires --expect-commit <shipped SHA> (or BURFLOW_LOAD_EXPECT_COMMIT) so the verdict binds to the shipped build, not whatever is live.');
      process.exit(2);
    }
    if (!isGateStages(stages)) {
      console.error(`REFUSED: non-localhost run must be the gate sequence --stages 5,10 (got ${stages.join(',')}) — a sub-gate run must never produce a verdict that reads like the load gate.`);
      process.exit(2);
    }
    if (settleSeconds < DEFAULT_SETTLE_SECONDS) {
      console.error(`REFUSED: --settle-seconds ${settleSeconds} < ${DEFAULT_SETTLE_SECONDS} on a non-localhost base — the 20/min/IP limiter window would carry into the next stage and 429 it.`);
      process.exit(2);
    }
  }
  if (has('--dry-run')) {
    console.log('dry-run: plan only, no requests sent.');
    for (const s of stages) {
      console.log(`  stage ${s}: ${s} concurrent, ${turnsForStage(s)} turns (cap ${MAX_TURNS_PER_STAGE} under ${CHAT_RATE_LIMIT_PER_MIN}/min/IP limiter), health sampled before/after`);
    }
    console.log(`  settle between stages: ${settleSeconds}s; auth: widget public-token mint + x-tenant-id/x-widget-token/Origin headers`);
    if (!isLocalhost(base)) {
      // Name the refusals the real run will hit before stage 5, so a
      // clean dry-run never reads as "gate will pass" (ops0432).
      console.log(`  preconditions (real run refuses otherwise): warmup /api/health 200 + detailed checks.ops.trustProxyTwoHops=true (TRUST_PROXY=2 live), uptime >= ${MIN_WARM_UPTIME_SECONDS}s (warm instance, not cold-wake), health commit matches expectCommit=${expectCommitShown}`);
    }
    return;
  }
  if (!tenant) {
    console.error('REFUSED: set BURFLOW_LOAD_TENANT or --tenant (homepage tenant slug for the retest).');
    process.exit(2);
  }
  // Supplied-token validation lives before the dry-run return
  // (1432); it must be a live widget token bound to this origin.

  async function fetchJson(path, init = {}) {
    const started = performance.now();
    try {
      // redirect:'manual' — fetch followed 302 chains silently, so a
      // wrong/aliased base PASSed against wherever the chain landed
      // and the widget token was forwarded there (team3 2032 mock:
      // 15/15 chats landed on the redirect target, ALL STAGES PASS).
      const res = await fetch(`${base}${path}`, { ...init, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
      // Bounded read: res.text() buffered a 5MB chat body whole and
      // judged it grounded (team3 0032 mock); a runaway/proxy body
      // could OOM the harness mid-gate. Over-cap = unjudged, never
      // grounded, never a complete health sample.
      let text = '';
      let bodyTooLarge = false;
      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) {
            bodyTooLarge = true;
            await reader.cancel().catch(() => {});
            break;
          }
          text += decoder.decode(value, { stream: true });
        }
        if (!bodyTooLarge) text += decoder.decode();
      }
      let body = null;
      if (!bodyTooLarge) {
        try { body = JSON.parse(text); } catch { /* non-JSON (proxy error page) */ }
      }
      const headers = {};
      for (const h of ATTRIBUTION_HEADERS) {
        const v = res.headers.get(h);
        if (v) headers[h] = v;
      }
      // Capture any other cache-named header too: the named list
      // can never enumerate every CDN (team3 2032).
      res.headers.forEach((v, h) => {
        // x-edge-hit: true was never even captured: no 'cache'
        // in the name (team3 1032 mock). x-served-from-edge /
        // x-cdn-served likewise (2026-12-23 1432 mock): capture
        // any served/cdn/edge-named header for the judge.
        if ((/(cache|served|cdn|edge|source|via|proxy|upstream|backend|node|host|instance|pop|region|datacenter|zone|cluster|machine|worker|replica|shard|facility)/.test(h.toLowerCase()) || h.toLowerCase() === 'x-origin' || /(^|-)(edge-hit|cdn-hit|cached|cached-response)$/.test(h.toLowerCase()) || ['x-age', 'x-served-from', 'x-served-by', 'served-by', 'date', 'server-timing', 'last-modified'].includes(h.toLowerCase())) && !(h in headers)) headers[h] = v;
      });
      return {
        status: res.status, body, headers, bodyTooLarge,
        duplicateKeys: !bodyTooLarge && body != null && typeof body === 'object' && !Array.isArray(body)
          ? hasDuplicateKeys(text) : false,
        contentType: res.headers.get('content-type'),
        acao: res.headers.get('access-control-allow-origin'),
        bodySnippet: body ? undefined : (bodyTooLarge ? `body exceeded ${MAX_RESPONSE_BYTES} bytes` : text.slice(0, 200)),
        ms: Math.round(performance.now() - started),
      };
    } catch (err) {
      return { status: 0, body: null, headers: {}, ms: Math.round(performance.now() - started), error: err.message };
    }
  }

  async function sampleHealth(label) {
    const [health, detailed] = await Promise.all([
      fetchJson('/api/health'),
      fetchJson('/api/health/detailed'),
    ]);
    const h = health.body || {};
    const isCacheHitHeaders = (hdrs) => isCacheServedHeaders(hdrs);
    const sample = {
      label,
      sampledAtMs: Date.now(),
      status: health.status,
      contentType: health.contentType ?? null,
      bodyStatus: h.status ?? null,
      service: h.service ?? null,
      healthMs: health.ms,
      detailedStatus: detailed.status,
      detailedContentType: detailed.contentType ?? null,
      detailedBodyStatus: detailed.body?.status ?? null,
      detailedService: detailed.body?.service ?? null,
      detailedDatabaseStatus: detailed.body?.checks?.database?.status ?? null,
      detailedMs: detailed.ms,
      detailedCommit: detailed.body?.commit ?? null,
      detailedUptime: detailed.body?.uptime ?? null,
      detailedVersion: detailed.body?.version ?? null,
      detailedRssMb: detailed.body?.rssMb ?? null,
      detailedHeapUsedMb: detailed.body?.heapUsedMb ?? null,
      detailedHeapTotalMb: detailed.body?.heapTotalMb ?? null,
      detailedLagP95Ms: detailed.body?.eventLoopLagP95Ms ?? null,
      detailedLagMaxMs: detailed.body?.eventLoopLagMaxMs ?? null,
      detailedLagRecentP95Ms: detailed.body?.eventLoopLagRecentP95Ms ?? null,
      detailedLagRecentMaxMs: detailed.body?.eventLoopLagRecentMaxMs ?? null,
      detailedLagRecentWindowMs: detailed.body?.eventLoopLagRecentWindowMs ?? null,
      detailedLagRecentSamples: detailed.body?.eventLoopLagRecentSamples ?? null,
      detailedTimestamp: detailed.body?.timestamp ?? null,
      commit: h.commit ?? null,
      version: h.version ?? null,
      uptime: h.uptime ?? null,
      rssMb: h.rssMb ?? null,
      heapUsedMb: h.heapUsedMb ?? null,
      heapTotalMb: h.heapTotalMb ?? null,
      eventLoopLagP95Ms: h.eventLoopLagP95Ms ?? null,
      eventLoopLagMaxMs: h.eventLoopLagMaxMs ?? null,
      eventLoopLagRecentP95Ms: h.eventLoopLagRecentP95Ms ?? null,
      eventLoopLagRecentMaxMs: h.eventLoopLagRecentMaxMs ?? null,
      eventLoopLagRecentWindowMs: h.eventLoopLagRecentWindowMs ?? null,
      eventLoopLagRecentSamples: h.eventLoopLagRecentSamples ?? null,
      timestamp: h.timestamp ?? null,
      database: h.database ?? null,
      asyncPool: detailed.body?.checks?.database?.asyncPool ?? null,
      detailedDbLatencyMs: detailed.body?.checks?.database?.latencyMs ?? null,
      detailedStartedAt: detailed.body?.startedAt ?? null,
      detailedChecks: {
        customerDeliverableSender: detailed.body?.checks?.email?.customerDeliverableSender ?? null,
        verificationEnforced: detailed.body?.checks?.email?.verificationEnforced ?? null,
        encryptionStatus: detailed.body?.checks?.dataSourceEncryption?.status ?? null,
        trustProxyTwoHops: detailed.body?.checks?.ops?.trustProxyTwoHops ?? null,
        validateEnvStrict: detailed.body?.checks?.ops?.validateEnvStrict ?? null,
        emailProviderConfigured: detailed.body?.checks?.ops?.emailProviderConfigured ?? null,
        migrationsLatestApplied: detailed.body?.checks?.migrations?.latestApplied ?? null,
        migrationsQualityTurns025Applied: detailed.body?.checks?.migrations?.qualityTurns025Applied ?? null,
      },
      // degraded:true / success:false beside status ok PASSed;
      // real health bodies carry none of these keys (1232 mock).
      bodyHasErrorKey: !!health.body && ('error' in health.body || 'code' in health.body
        || 'degraded' in health.body || 'success' in health.body),
      detailedBodyHasErrorKey: !!detailed.body && ('error' in detailed.body || 'code' in detailed.body
        || 'degraded' in detailed.body || 'success' in detailed.body),
      detailedDbHasErrorKey: !!detailed.body?.checks?.database
        && ('error' in detailed.body.checks.database || 'code' in detailed.body.checks.database),
      // error keys inside checks.email/dataSourceEncryption/ops
      // PASSed — only checks.database was captured (1232 mock).
      detailedChecksHasErrorKey: ['email', 'dataSourceEncryption', 'migrations', 'ops', 'eventLoop', 'backgroundJobs', 'chat'].some((k) => {
        const block = detailed.body?.checks?.[k];
        return !!block && typeof block === 'object' && ('error' in block || 'code' in block);
      }),
      // Closed key sets mirror health.ts exactly (live PR #214):
      // buildAndMemory carries the 60s recent-lag twin beside the
      // cumulative pair, and detailed checks gained the migrations
      // block. The pre-#214 sets (12/13/4) made every run against
      // the current server abort at warmup as "not this API".
      // Ops 0032 added recent-window age + samples (16/17) so a
      // recent-lag reading can be timed inside its reset window.
      // Ops 0232 added checks.eventLoop (checks 5->6): keyword-
      // alertable lag status beside the numeric recent-max field.
      // Ops 0632 added backgroundJobs lastTickAt + staleJobs (2->4):
      // a wedged tick read running/healthy on start state alone.
      // Ops 0553 added checks.backgroundJobs (checks 6->7), migration
      // applied/expected/pending counts (migrations 2->5) and
      // ops.optionalEnvMissingCount (ops 3->4): dead background jobs,
      // half-applied migrations and boot env warnings were invisible.
      // Ops 1553 added checks.chat (checks 7->8): chat-turn outcomes
      // (answered/fallback/error-fallback, slow, first-turn) were
      // invisible while visitor turns fell back.
      // Ops 1653: backgroundJobs 6->8 (cleanupLastSuccessAt +
      // cleanupFailingJobs); the length pin below was stale at 4
      // since backlogs/backloggedJobs (1232/1432) made it 6, so
      // every staged run aborted at warmup as "not this API".
      bodyShapeBad: !!health.body && typeof health.body === 'object' && !(
        Object.keys(health.body).length === 16
        && ['status', 'service', 'version', 'database', 'commit', 'rssMb', 'heapUsedMb', 'heapTotalMb',
          'eventLoopLagP95Ms', 'eventLoopLagMaxMs', 'eventLoopLagRecentP95Ms', 'eventLoopLagRecentMaxMs',
          'eventLoopLagRecentWindowMs', 'eventLoopLagRecentSamples',
          'uptime', 'timestamp'].every((k) => k in health.body)),
      detailedShapeBad: !!detailed.body && typeof detailed.body === 'object' && !(
        Object.keys(detailed.body).length === 17
        && ['status', 'service', 'version', 'commit', 'rssMb', 'heapUsedMb', 'heapTotalMb',
          'eventLoopLagP95Ms', 'eventLoopLagMaxMs', 'eventLoopLagRecentP95Ms', 'eventLoopLagRecentMaxMs',
          'eventLoopLagRecentWindowMs', 'eventLoopLagRecentSamples',
          'uptime', 'checks', 'startedAt', 'timestamp']
          .every((k) => k in detailed.body)
        && !!detailed.body.checks && typeof detailed.body.checks === 'object'
        && Object.keys(detailed.body.checks).length === 9
        && ['database', 'email', 'dataSourceEncryption', 'migrations', 'ops', 'eventLoop', 'backgroundJobs', 'bootKnowledge', 'chat', 'walCheckpoint'].every((k) => k in detailed.body.checks)
        && Object.keys(detailed.body.checks.database || {}).every((k) => ['status', 'latencyMs', 'asyncPool'].includes(k))
        && Object.keys(detailed.body.checks.email || {}).length === 2
        && Object.keys(detailed.body.checks.dataSourceEncryption || {}).length === 1
        && Object.keys(detailed.body.checks.migrations || {}).length === 5
        && ['latestApplied', 'qualityTurns025Applied', 'appliedCount', 'expectedCount', 'pendingCount'].every((k) => k in (detailed.body.checks.migrations || {}))
        && ['appliedCount', 'expectedCount', 'pendingCount'].every((k) => detailed.body.checks.migrations[k] === null || Number.isInteger(detailed.body.checks.migrations[k]))
        && (detailed.body.checks.migrations.latestApplied === null
          || typeof detailed.body.checks.migrations.latestApplied === 'string')
        && (detailed.body.checks.migrations.qualityTurns025Applied === null
          || typeof detailed.body.checks.migrations.qualityTurns025Applied === 'boolean')
        && Object.keys(detailed.body.checks.ops || {}).length === 4
        && Number.isInteger(detailed.body.checks.ops?.optionalEnvMissingCount)
        && Object.keys(detailed.body.checks.eventLoop || {}).length === 3
        && Object.keys(detailed.body.checks.backgroundJobs || {}).length === 8
        && ['healthy', 'degraded'].includes(detailed.body.checks.backgroundJobs?.status)
        && ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex'].every((k) =>
          ['running', 'disabled', 'failed_to_start', 'not_started', 'stopped']
            .includes(detailed.body.checks.backgroundJobs?.jobs?.[k]))
        && ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex'].every((k) =>
          detailed.body.checks.backgroundJobs?.lastTickAt?.[k] === null
          || typeof detailed.body.checks.backgroundJobs?.lastTickAt?.[k] === 'string')
        && Array.isArray(detailed.body.checks.backgroundJobs?.cleanupFailingJobs)
        && Array.isArray(detailed.body.checks.backgroundJobs?.staleJobs)
        && detailed.body.checks.backgroundJobs.staleJobs.every((k) =>
          ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex'].includes(k))
        && ['healthy', 'degraded'].includes(detailed.body.checks.eventLoop?.status)
        && Number.isInteger(detailed.body.checks.eventLoop?.recentMaxMs)
        && Number.isInteger(detailed.body.checks.eventLoop?.thresholdMs)),
      cacheHit: isCacheHitHeaders(health.headers),
      detailedCacheHit: isCacheHitHeaders(detailed.headers),
      bodyDuplicateKeys: health.duplicateKeys === true,
      detailedDuplicateKeys: detailed.duplicateKeys === true,
    };
    console.log(`[health:${label}]`, JSON.stringify(sample));
    return sample;
  }

  // Warm-up: Render cold-wake is 24-30s; never measure it as load and
  // never let it hide inside a PASS. --allow-cold exists for a fresh
  // local dev server only; it can never bypass a non-localhost run.
  const warm = await sampleHealth('warmup');
  const commitBad = expectCommitReason(warm, expectCommit);
  if (commitBad) { // --allow-cold must never bypass a wrong-build verdict
    console.error(`REFUSED: ${commitBad}`);
    process.exit(1);
  }
  // --allow-cold waives ONLY the cold-uptime check (fresh local dev
  // server); a degraded/incomplete/wrong-service warmup sample
  // refuses regardless (team3 0232: it waived the whole reason).
  const warmBad = healthSampleReason(warm, 'health warmup');
  if (warmBad) {
    console.error(`REFUSED: ${warmBad}`);
    process.exit(1);
  }
  if (!isLocalhost(base)) {
    const trustBad = trustProxyReason(warm);
    if (trustBad) {
      console.error(`REFUSED: ${trustBad}`);
      process.exit(1);
    }
  }
  const coldBad = coldUptimeReason(warm);
  if (coldBad) {
    if (isLocalhost(base) && has('--allow-cold')) {
      console.log(`WARNING (--allow-cold, localhost only): ${coldBad}`);
    } else {
      console.error(`REFUSED: ${coldBad}`);
      process.exit(1);
    }
  }

  // Widget-shaped auth: mint a public token bound to this origin,
  // exactly like stream-client.ts refreshToken(). A mint failure is a
  // setup error and burns zero chat turns. Re-minted before every
  // stage: the token lives 1800s and a long settle must not turn
  // stage 10 into a 401 setup abort (widget refreshes likewise).
  let token = suppliedToken;
  let mintedTenantId = null;
  async function mintToken() {
    if (suppliedToken) return;
    const mint = await fetchJson(`/api/widget/public-token?tenantId=${encodeURIComponent(tenant)}`, {
      headers: { origin },
    });
    const mintBad = mintReason(mint, origin);
    if (mintBad) {
      console.error(`REFUSED: ${mintBad} ${JSON.stringify(mint.body?.error || mint.bodySnippet || '')}`);
      process.exit(1);
    }
    const tenantSwitch = mintTenantReason(mintedTenantId, mint.body.tenantId);
    if (tenantSwitch) {
      console.error(`REFUSED: ${tenantSwitch}`);
      process.exit(1);
    }
    mintedTenantId = mint.body.tenantId;
    token = mint.body.token;
    console.log('[auth] public widget token minted for tenant (value not printed)');
  }
  await mintToken();

  // Random suffix: two runs started in the same millisecond would
  // otherwise reuse session/idempotency identities across runs.
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  async function runStage(concurrency, priorConversationIds) {
    const total = turnsForStage(concurrency);
    const results = [];
    let next = 0;
    let stopped = false;
    async function worker(id) {
      while (!stopped && next < total) {
        const turnIndex = next++;
        const identity = turnIdentity(runId, concurrency, id, turnIndex);
        const r = await fetchJson('/api/chat', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            origin,
            'x-tenant-id': tenant,
            'x-widget-token': token,
          },
          body: JSON.stringify({
            message: question,
            sessionId: identity.sessionId,
            idempotencyKey: identity.idempotencyKey,
          }),
        });
        r.sentSessionId = identity.sessionId;
        r.sentMessage = question;
        results.push(r);
        const normalizeEcho = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const grounded = r.status === 200 && !r.duplicateKeys && isGroundedBody(r.body, identity.sessionId)
          && normalizeEcho(r.body.response) !== normalizeEcho(question)
          && !priorConversationIds.has(r.body.conversationId)
          && !isCacheServedHeaders(r.headers)
          && r.acao === origin
          && (r.contentType === undefined || isJsonContentType(r.contentType))
          && !('latencyMs' in (r.body || {}) && (!Number.isFinite(r.body.latencyMs) || r.body.latencyMs < 0 || r.body.latencyMs > r.ms + 2000));
        console.log(`  turn ${results.length}/${total} status=${r.status} ${r.ms}ms${grounded ? '' : ' NOT-GROUNDED'}${r.error ? ` error=${r.error}` : ''}`);
        if (!grounded) {
          console.log(`    attribution: ${JSON.stringify({ headers: r.headers, code: r.body?.code ?? null, bodySnippet: r.bodySnippet ?? null })}`);
        }
        // First hard failure stops new turns: do not keep hammering a
        // failing origin, and do not dilute the failure count.
        if (r.status === 502 || r.status === 401 || r.status === 403 || r.status === 429 || (r.status >= 300 && r.status < 400) || (r.status === 503 && r.body?.code === 'CHAT_BUSY')) stopped = true;
        if (!stopped && next < total) await new Promise((res) => setTimeout(res, 1_000));
      }
    }
    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const summary = summarizeStage(concurrency, results, priorConversationIds, { origin });
    console.log(`[stage ${concurrency}]`, JSON.stringify(summary));
    return summary;
  }

  let prevSample = warm;
  const priorConversationIds = new Set();
  for (let stageIndex = 0; stageIndex < stages.length; stageIndex++) {
    const stage = stages[stageIndex];
    const before = await sampleHealth(`stage-${stage}-before`);
    // Never send turns into an unhealthy/restarted origin and judge
    // afterwards: a restart or deploy during the settle used to be
    // invisible because only within-stage before/after was compared.
    const preflight = healthSampleReason(before, `health stage-${stage}-before`) || continuityReason(prevSample, before) || expectCommitReason(before, expectCommit)
      || (isLocalhost(base) ? null : trustProxyReason(before));
    if (preflight) {
      console.error(`ABORT before stage ${stage}: ${preflight}`);
      process.exit(1);
    }
    await mintToken(); // fresh token per stage (1800s TTL vs long settle)
    const summary = await runStage(stage, priorConversationIds);
    const after = await sampleHealth(`stage-${stage}-after`);
    prevSample = after;
    for (const id of summary.conversationIds ?? []) priorConversationIds.add(id);
    const reason = stageVerdictReason(summary, before, after, {
      requireTrustProxy: !isLocalhost(base), expectCommit,
    });
    if (reason) {
      console.error(`ABORT after stage ${stage}: ${reason}`);
      console.error('Do not proceed to the next stage. Record health samples + status counts + attribution headers in the run report.');
      process.exit(1);
    }
    console.log(`stage ${stage} PASS`);
    if (stageIndex !== stages.length - 1) { // index, not value: duplicate stages (5,5) still need the settle
      console.log(`waiting ${settleSeconds}s before next stage (rate-limit window + pool/keep-alive settle)`);
      await new Promise((r) => setTimeout(r, settleSeconds * 1000));
    }
  }
  if (isGateStages(stages)) {
    // Bind the verdict line itself to base/commit/tenant: a
    // localhost (or staging) 5,10 run printed the identical bare
    // "ALL STAGES PASS" as the production gate (team3 0032 mock).
    console.log(`ALL STAGES PASS (base=${new URL(base).origin} commit=${prevSample.commit} tenant=${tenant} origin=${origin} stages=5,10)${isLocalhost(base) ? ' — localhost run, NOT a production load-gate verdict' : ''}`);
  } else {
    console.log(`NON-GATE STAGES COMPLETE (${stages.join(',')}) — localhost smoke only, NOT a load-gate verdict; the gate is --stages 5,10`);
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error('load test crashed:', err);
    process.exit(1);
  });
}
