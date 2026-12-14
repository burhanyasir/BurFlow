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
// Set SCANNER_ALLOW_PRIVATE_HOSTS=true only for deliberate local-demo scans
// of your own machine; it is off by default.
//
// Residual risk: callers using global fetch cannot pin the validated IP, so
// a DNS-rebinding race between this check and the fetch remains possible.
// The agency scanner pins via a custom lookup (see lib/agency/website-scanner.js).

const dns = require("dns");
const net = require("net");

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
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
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

function isPrivateIpv6(ip) {
  let addr = ip.toLowerCase().split("%")[0];
  // IPv4-mapped / compatible forms: judge by the embedded IPv4 address.
  const mapped = /::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped) return isPrivateIpv4(mapped[1]);
  if (addr === "::" || addr === "::1") return true;
  const head = addr.split(":").filter(Boolean)[0] || "";
  const first = parseInt(head, 16);
  if (Number.isNaN(first)) return true;
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (addr.startsWith("2001:db8:") || addr === "2001:db8::") return true; // documentation
  if (addr.startsWith("64:ff9b:")) return true; // NAT64 well-known prefix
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
  if (!allowPrivate && (hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal"))) {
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
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error("Page too large");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Page too large");
  return text;
}

module.exports = { assertPublicUrl, isPrivateIp, readBodyWithCap };
