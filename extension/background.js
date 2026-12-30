// ── BurFlow Lead Generator — Background Service Worker ────────────────
// Opens real browser tabs for each lead website, injects a script to read
// emails from the fully rendered DOM (not raw HTML fetch). This handles
// JavaScript-rendered pages, Cloudflare, and CORS transparently.

const CONTACT_PATHS = ['/contact', '/contact-us', '/about', '/about-us', '/support', '/help'];
const TAB_LOAD_TIMEOUT_MS = 15000;

// ── Public-website guard (security150) ────────────────────────────────
// The website field is scraped from Google listings (attacker-influenced:
// a listing's website is whatever its owner set) and this worker opens
// it in a real tab in the operator's browser and reads the rendered page
// back. Without a guard, a listing pointing at http://192.168.1.1/ or
// http://localhost:<port>/... made the operator's browser issue that
// GET from inside their own network and exfiltrated whatever the
// intranet page rendered into the lead export. Mirror the literal rules
// of the server ssrf-guard (engine/packages/saas-core/src/services/
// ssrf-guard.ts — keep the ranges in sync): http/https only, no embedded
// credentials, standard port only, no private/loopback/link-local/
// reserved IP literal, no localhost/.local/.internal-style names.
// Residual: a public hostname resolving to a private address via DNS
// still navigates (no DNS/pinning API here); the final-URL re-check in
// extractEmailsFromUrl at least stops redirect-to-LAN content reads.
const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 29],
  ['192.0.2.0', 24], ['192.12.109.0', 24], ['192.31.196.0', 24],
  ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function ipv4ToInt(ip) {
  const parts = ip.split('.');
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

function isPrivateIpv4Int(n) {
  return BLOCKED_V4.some(([base, prefix]) => {
    const baseInt = ipv4ToInt(base);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (n & mask) === (baseInt & mask);
  });
}

function expandIpv6(ip) {
  let addr = ip.toLowerCase().split('%')[0];
  const v4Tail = addr.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    const n = ipv4ToInt(v4Tail[1]);
    if (n === null) return null;
    addr = addr.slice(0, addr.length - v4Tail[1].length)
      + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const out = [];
    for (const part of side.split(':')) {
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
  if (!h) return true; // unparseable — fail closed
  const embeddedV4 = ((h[6] << 16) | h[7]) >>> 0;
  if (h.every((x) => x === 0)) return true; // :: unspecified
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  // IPv4-mapped / compatible / translated: judge the embedded address.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPrivateIpv4Int(embeddedV4);
  if (h.slice(0, 6).every((x) => x === 0)) return isPrivateIpv4Int(embeddedV4);
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) {
    return isPrivateIpv4Int(embeddedV4);
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // NAT64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8
    || (h[1] >= 0x0010 && h[1] <= 0x002f))) return true; // Teredo/bench/doc/ORCHID
  if (h[0] === 0x2002) return isPrivateIpv4Int(((h[1] << 16) | h[2]) >>> 0); // 6to4
  if (h[0] === 0x5f00) return true; // SRv6 segment IDs
  if ((h[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function isPublicWebsiteUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const standardPort = url.protocol === 'https:' ? 443 : 80;
  if (url.port && Number(url.port) !== standardPort) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  // security158: bare home.arpa apex too (mirror of the API guard).
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.internal') || host.endsWith('.intranet')
    || host === 'home.arpa' || host.endsWith('.home.arpa')) return false;
  // security157: mirror of the API guard — local-only suffixes
  // (.lan/.home/.corp/.localdomain) and dotless single-label names
  // resolve only on the operator's LAN, never on the public internet.
  if (host.endsWith('.lan') || host.endsWith('.home')
    || host.endsWith('.corp') || host.endsWith('.localdomain')) return false;
  const bare = host.replace(/^\[|\]$/g, '');
  const v4 = ipv4ToInt(bare);
  if (v4 !== null) return !isPrivateIpv4Int(v4);
  if (bare.includes(':')) return !isPrivateIpv6(bare);
  if (!bare.includes('.')) return false;
  return true;
}

// ── Tab Helpers ───────────────────────────────────────────────────────
function waitForTabComplete(tabId) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), TAB_LOAD_TIMEOUT_MS);
    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(true);
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// ── Email Extraction via Real Tab ─────────────────────────────────────
async function extractEmailsFromUrl(url) {
  // security150: never open a non-public target in the operator's
  // browser (see isPublicWebsiteUrl). Single choke point for the batch
  // and inspect/contact-path flows.
  if (!isPublicWebsiteUrl(url)) return [];
  let tab;
  try {
    tab = await chrome.tabs.create({ url, active: false });
    const loaded = await waitForTabComplete(tab.id);
    if (!loaded) return [];
    // A public site can redirect into the LAN; re-check where the tab
    // actually landed before reading anything out of it.
    const finalTab = await chrome.tabs.get(tab.id).catch(() => null);
    if (!isPublicWebsiteUrl(finalTab && finalTab.url)) return [];

    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
        const JUNK = [
          'example.com', 'sentry.io', 'wixpress.com', 'schema.org',
          'w3.org', 'googleapis.com', 'google.com', 'gstatic.com',
          'facebook.com', 'twitter.com', 'instagram.com',
          'cloudflare.com', 'wordpress.org', 'shopify.com',
          'noreply', 'no-reply', 'donotreply',
          '.png', '.jpg', '.gif', '.svg', '.webp',
        ];
        const found = new Set();

        // 1. mailto: links (most reliable)
        document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
          const addr = a.getAttribute('href').replace('mailto:', '').split('?')[0].trim();
          if (addr && addr.includes('@')) found.add(addr.toLowerCase());
        });

        // 2. Visible text on the page
        const bodyText = document.body ? document.body.innerText : '';
        (bodyText.match(EMAIL_REGEX) || []).forEach(m => found.add(m.toLowerCase()));

        // 3. HTML source (catches hidden emails in attributes, scripts, etc.)
        const htmlSource = document.documentElement.innerHTML || '';
        (htmlSource.match(EMAIL_REGEX) || []).forEach(m => found.add(m.toLowerCase()));

        // 4. HTML entity encoded (&#64; = @)
        const decoded = htmlSource
          .replace(/&#64;/g, '@').replace(/&#x40;/g, '@').replace(/&at;/g, '@');
        (decoded.match(EMAIL_REGEX) || []).forEach(m => found.add(m.toLowerCase()));

        // 5. Data attributes
        document.querySelectorAll('[data-email], [data-contact], [data-mail]').forEach(el => {
          const val = el.getAttribute('data-email') || el.getAttribute('data-contact') || el.getAttribute('data-mail');
          if (val && val.includes('@')) found.add(val.toLowerCase());
        });

        // 6. Meta tags
        document.querySelectorAll('meta[name="email"], meta[property="email"], meta[content*="@"]').forEach(el => {
          const content = el.getAttribute('content') || '';
          const match = content.match(EMAIL_REGEX);
          if (match) match.forEach(m => found.add(m.toLowerCase()));
        });

        // Filter junk
        return [...found].filter(e =>
          e.includes('@') && e.length > 5 && e.length < 100 &&
          !JUNK.some(j => e.includes(j)) &&
          !/^[\d._-]+@/.test(e)
        );
      },
    });

    return result || [];
  } catch {
    return [];
  } finally {
    if (tab) {
      try { await chrome.tabs.remove(tab.id); } catch {}
    }
  }
}

// ── Full Business Inspection (emails + phones + social) ──────────────
async function inspectBusiness(url) {
  if (!url) return null;

  let base;
  try {
    base = new URL(url.startsWith('http') ? url : 'https://' + url);
    base.search = '';
    base.hash = '';
  } catch {
    return null;
  }

  const result = {
    email: '', phone: '', address: '',
    facebook: '', instagram: '', linkedin: '', twitter: '', youtube: '', tiktok: '',
  };

  // Try homepage first
  let emails = await extractEmailsFromUrl(base.href);
  if (emails.length === 0) {
    // Try contact/about sub-pages
    for (const path of CONTACT_PATHS) {
      emails = await extractEmailsFromUrl(base.origin + path);
      if (emails.length > 0) break;
    }
  }

  if (emails.length > 0) {
    // Prefer info@, contact@, hello@, sales@
    const preferred = emails.find(e =>
      /^(info|contact|hello|hi|hey|support|sales|team|office|admin|enquiries|inquiries|mail)@/.test(e)
    );
    result.email = preferred || emails[0];
  }

  return result;
}

// ── Batch Email Extraction ────────────────────────────────────────────
async function findEmailsForBatch(businesses) {
  const results = [];
  for (let i = 0; i < businesses.length; i++) {
    const b = businesses[i];
    const emails = await extractEmailsFromUrl(b.website);
    let email = '';
    if (emails.length > 0) {
      const preferred = emails.find(e =>
        /^(info|contact|hello|hi|hey|support|sales|team|office|admin|enquiries|inquiries|mail)@/.test(e)
      );
      email = preferred || emails[0];
    }
    results.push({ ...b, email, allEmails: emails.join('; ') });

    // Report progress
    chrome.runtime.sendMessage({
      action: 'EMAIL_PROGRESS',
      current: i + 1,
      total: businesses.length,
      business: b.name,
    });
  }
  return results;
}

// ── Message Listener ──────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === 'inspectWebsite') {
    inspectBusiness(msg.url)
      .then(result => sendResponse(result))
      .catch(err => {
        console.error('[BurFlow] inspect error:', err);
        sendResponse(null);
      });
    return true;
  }

  if (msg.action === 'FIND_EMAILS_BATCH') {
    findEmailsForBatch(msg.businesses || [])
      .then(results => sendResponse({ results }))
      .catch(err => {
        console.error('[BurFlow] batch error:', err);
        sendResponse({ results: [] });
      });
    return true;
  }
});
