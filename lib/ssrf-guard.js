"use strict";
// SSRF guard for the legacy website scanners.
//
// A scan target is user-supplied, so before any request we require:
//   - http/https only, no embedded credentials
//   - no localhost / .local / .internal hostnames
//   - DNS resolution (all records) with every address public: loopback,
//     private, link-local (incl. cloud metadata 169.254.169.254), CGNAT,
//     documentation/benchmark, multicast and reserved ranges are blocked
//   - IP-literal targets checked directly (no DNS needed)
//   - standard port only (80/http, 443/https) so a public host cannot be
//     used to probe admin/service ports
// Set SCANNER_ALLOW_PRIVATE_HOSTS=true only for deliberate local-demo scans
// of your own machine; it is off by default.
//
// DNS rebinding: fetchPinned below resolves through this guard and pins
// the connection to the validated address set (custom lookup), so a
// TTL-0 rebinding answer cannot swap in a private address between the
// check and the connect. Callers must use it instead of global fetch.

const dns = require("dns");
const net = require("net");
const http = require("http");
const https = require("https");
const zlib = require("zlib");
const { Readable } = require("stream");

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

const IPV4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.12.109.0", 24], ["192.31.196.0", 24],
  ["192.52.193.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

function isPrivateIpv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return true; // unparseable: fail closed
  return IPV4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (base & mask);
  });
}

// Mirror of the saas-core guard classification (ssrf-guard.ts): expand
// to hextets so hex-mapped (::ffff:7f00:1), NAT64 (64:ff9b::/96),
// Teredo, 6to4-embedded, site-local and multicast forms are all judged
// correctly instead of by prefix regex.
function expandIpv6(ip) {
  let addr = ip.toLowerCase().split("%")[0];
  const v4Tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (v4Tail) {
    const n = ipv4ToInt(v4Tail[1]);
    if (n === null) return null;
    addr = addr.slice(0, addr.length - v4Tail[1].length)
      + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const out = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const head = parseSide(halves[0]);
  const tail = halves.length === 2 ? parseSide(halves[1]) : [];
  if (head === null || tail === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isPrivateIpv6(ip) {
  const h = expandIpv6(ip);
  if (!h) return true; // unparseable: fail closed
  const embedded = ((h[6] << 16) | h[7]) >>> 0;
  const embeddedPrivate = () => IPV4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (embedded & mask) === (base & mask);
  });
  if (h.every((x) => x === 0)) return true;
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true;
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return embeddedPrivate();
  if (h.slice(0, 6).every((x) => x === 0)) return embeddedPrivate();
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) return embeddedPrivate();
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // NAT64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8
    || (h[1] >= 0x0010 && h[1] <= 0x002f))) return true; // Teredo/bench/doc/ORCHID
  if (h[0] === 0x2002) { // 6to4 embedded IPv4
    const v4 = ((h[1] << 16) | h[2]) >>> 0;
    return IPV4_BLOCKED.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (v4 & mask) === (base & mask);
    });
  }
  if (h[0] === 0x5f00) return true; // SRv6 SIDs
  if ((h[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function isPrivateIp(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return isPrivateIpv4(ip);
  if (kind === 6) return isPrivateIpv6(ip);
  return true;
}

function allowPrivateFromEnv() {
  return process.env.SCANNER_ALLOW_PRIVATE_HOSTS === "true";
}

// Validate a scan target. Returns { url, addresses: [{address, family}] }.
// Throws with a user-facing message when the target is not public.
async function assertPublicUrl(input, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(input));
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http/https URLs can be scanned");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials cannot be scanned");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!hostname) throw new Error("Invalid URL");
  const allowPrivate = options.allowPrivate !== undefined ? options.allowPrivate : allowPrivateFromEnv();
  if (!allowPrivate && options.allowedPorts !== "any") {
    const standard = parsed.protocol === "https:" ? 443 : 80;
    const port = parsed.port ? Number(parsed.port) : standard;
    const allowed = Array.isArray(options.allowedPorts) ? options.allowedPorts : [standard];
    if (!allowed.includes(port)) throw new Error("Scanning non-standard ports is not allowed");
  }
  // security158: bare home.arpa apex too (mirror of the API guard).
  if (!allowPrivate && (hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal") ||
      hostname.endsWith(".intranet") || hostname === "home.arpa" ||
      hostname.endsWith(".home.arpa"))) {
    throw new Error("Scanning local/internal hosts is not allowed");
  }
  if (net.isIP(hostname)) {
    if (!allowPrivate && isPrivateIp(hostname)) {
      throw new Error("Scanning private/reserved IP addresses is not allowed");
    }
    return { url: parsed, addresses: [{ address: hostname, family: net.isIP(hostname) }] };
  }
  const lookup = options.lookup || ((host) => dns.promises.lookup(host, { all: true, verbatim: true }));
  let addresses;
  try {
    addresses = await lookup(hostname);
  } catch {
    throw new Error("Could not resolve host: " + hostname);
  }
  if (!addresses || addresses.length === 0) {
    throw new Error("Could not resolve host: " + hostname);
  }
  if (!allowPrivate && addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error("Host resolves to a private/reserved address; scanning it is not allowed");
  }
  return { url: parsed, addresses };
}

// Read a fetch Response body with a hard byte cap enforced while streaming
// (Content-Length alone is attacker-controlled / often absent). Falls back
// to text() for response-like objects without a readable stream.
async function readBodyWithCap(response, maxBytes) {
  const body = response && response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - total;
      if (value.byteLength > room) chunks.push(Buffer.from(value.subarray(0, room)));
      else chunks.push(Buffer.from(value));
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error("Page too large");
      }
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Page too large");
  return text;
}

// Fetch with the connection pinned to the guard-validated addresses.
// Manual redirects only; the caller's AbortSignal governs headers and
// body (aborting destroys the socket mid-body, so slow-drip responses
// cannot outlive the caller's deadline).
async function fetchPinned(input, init = {}, options = {}) {
  if (init.redirect && init.redirect !== "manual") {
    throw new Error("fetchPinned: redirect must be manual");
  }
  const { url, addresses } = await assertPublicUrl(input, options);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const isHttps = url.protocol === "https:";
  const headers = {};
  const rawHeaders = init.headers || {};
  if (typeof rawHeaders.forEach === "function") rawHeaders.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  else for (const [k, v] of Object.entries(rawHeaders)) if (v !== undefined) headers[k.toLowerCase()] = String(v);
  delete headers.host;
  delete headers["content-length"];
  delete headers.connection;
  headers["accept-encoding"] = "gzip, deflate, br";
  let payload = null;
  if (init.body !== undefined && init.body !== null) {
    payload = Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body), "utf8");
    headers["content-length"] = String(payload.length);
  }
  const signal = init.signal || undefined;
  if (signal && signal.aborted) {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    throw err;
  }
  return new Promise((resolve, reject) => {
    const mod = isHttps ? https : http;
    const req = mod.request({
      hostname,
      port: url.port ? Number(url.port) : (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method: (init.method || "GET").toUpperCase(),
      headers,
      // lookup is an Agent option; at request level it is silently
      // ignored and the connection re-resolves (rebinding window).
      agent: new mod.Agent({
        lookup: (host, lookupOptions, callback) => {
          if (lookupOptions && lookupOptions.all) return callback(null, addresses);
          return callback(null, addresses[0].address, addresses[0].family);
        },
        autoSelectFamily: true,
      }),
      ...(isHttps && !net.isIP(hostname) ? { servername: hostname } : {}),
    }, (res) => {
      const status = res.statusCode || 0;
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      if (status === 101 || status === 204 || status === 205 || status === 304) {
        res.resume();
        resolve(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      let stream = res;
      const encoding = String(res.headers["content-encoding"] || "").toLowerCase().trim();
      if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip());
      else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
      else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress());
      if (stream !== res) {
        responseHeaders.delete("content-encoding");
        responseHeaders.delete("content-length");
        res.on("error", (err) => stream.destroy(err));
      }
      resolve(new Response(Readable.toWeb(stream), { status, headers: responseHeaders }));
    });
    const onAbort = () => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      req.destroy(err);
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      req.on("close", () => signal.removeEventListener("abort", onAbort));
    }
    req.on("error", reject);
    req.on("close", () => { try { req.agent && req.agent.destroy(); } catch { /* already gone */ } });
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = { assertPublicUrl, isPrivateIp, readBodyWithCap, fetchPinned };
