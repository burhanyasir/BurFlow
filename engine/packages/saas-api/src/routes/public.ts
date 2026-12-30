import { Router, Request, Response } from 'express';
import { LeadRepository, TenantRepository, createPublicUrlResolver, fetchPublicUrl, SsrfBlockedError, isAllowedRedirectTarget, WHOP_TIERS, WHOP_TRIAL_DAYS, isWhopConfigured, whopCheckoutConfigState } from '@conversation-engine/saas-core';
import type { DnsLookupAll } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validateEmail, validateRequiredString, validateRequiredEnum, validationError } from '../middleware/validate';
import { isDemoSeedAllowed } from '../middleware/auth';
import { createRateLimit } from '../middleware/rate-limit';
import { firstValidEmail, getEmailService, isEmailConfigured } from '../services/email';
import { isValidTimezone } from '../services/booking-calendar';
import { consentRecord, notifyVisitor } from '../services/booking-lifecycle';
import { recordVisitorNotification } from '../services/lead-metadata-merge';
import { randomUUID } from 'crypto';

const logger = createLogger('saas-api:public');

/** Hard cap for preview-scan page bodies (bytes read, not chars kept). */
export const PREVIEW_SCAN_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Security65: preview-scan is unauthenticated and each accepted scan
 * fans out into up to 8 server-side fetches (homepage + 6 sub-pages +
 * /products.json). The per-IP limiter (5/min) is bypassed by IP
 * rotation, so without these bounds BurFlow is an unbounded fetch
 * amplifier against one victim site and burns its own egress/CPU.
 * Per-target-host 20/min leaves room for several people behind one
 * NAT previewing the same site; global 60/min caps total fan-out
 * (~480 fetches/min worst case) while staying far above landing-page
 * demand. Claimed after SSRF validation, so invalid/private URLs
 * burn no budget.
 */
export const PREVIEW_SCAN_HOST_MAX_PER_MIN = 20;
export const PREVIEW_SCAN_GLOBAL_MAX_PER_MIN = 60;

/**
 * Read a response body with a hard byte cap, aborting the stream once
 * the cap is hit. Buffering the full body and slicing afterwards let a
 * hostile or broken site exhaust memory on an unauthenticated route.
 */
export async function readBodyCapped(
  res: { body?: { getReader?: () => any } | null; text: () => Promise<string> },
  maxBytes: number = PREVIEW_SCAN_MAX_BYTES,
): Promise<string> {
  const reader = res.body?.getReader?.();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const room = maxBytes - total;
      chunks.push(value.length > room ? value.subarray(0, room) : value);
      total += value.length;
      if (total >= maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        break;
      }
    }
  } catch {
    /* partial body is still parseable for a preview */
  }
  return new TextDecoder('utf-8', { fatal: false })
    .decode(Buffer.concat(chunks))
    .slice(0, maxBytes);
}

/**
 * BurFlow's own sales tenant. The landing page and marketing forms capture
 * inbound demand here, and the demo widget (burflow-saas) is the same tenant —
 * so these leads surface in the BurFlow sales dashboard's Lead Inbox.
 */
const SALES_TENANT_ID = 'burflow-saas';

const SOURCES = ['contact', 'demo', 'scan', 'tool', 'exit_intent_popup'] as const;

/**
 * Public inbound lead capture used by the marketing site:
 *   - /contact  (ContactForm): name + work email (+ company, message, volume)
 *   - /demo     (DemoPage booking): name + work email + company + slot details
 *   - / (landing scan CTA): website URL only (no email required)
 *   - exit-intent popup: website URL (+ optional email, no name asked)
 *   - /tools/* (LeadCaptureModal): email (+ name) + tool context — the
 *     visitor's calculation result is summarized into the lead metadata
 * No auth. Rate-limited at the mount point. Best-effort email notification to
 * SALES_NOTIFY_EMAIL when configured — a mail failure must never break capture.
 */

// ─── Landing preview-scan insight helpers (pure, unit-tested) ──────────────
export interface ScanPolicy { key: string; label: string; found: boolean; path?: string }
export interface ScanEvidence {
  pagesScanned: number; products: number; services: number;
  priceCount: number; faqCount: number; policies: ScanPolicy[];
}

const POLICY_DEFS: Array<{ key: string; label: string; link: RegExp; text: RegExp }> = [
  { key: 'shipping', label: 'Shipping / delivery', link: /shipping|delivery/i, text: /shipping|delivery (?:time|estimate|within)|dispatched/i },
  { key: 'returns', label: 'Returns / refunds', link: /return|refund|exchange/i, text: /return policy|refund|exchange within/i },
  { key: 'privacy', label: 'Privacy policy', link: /privacy/i, text: /privacy policy/i },
  { key: 'terms', label: 'Terms', link: /terms/i, text: /terms of (?:service|use)/i },
  { key: 'contact', label: 'Contact', link: /contact/i, text: /contact us|get in touch/i },
  { key: 'faq', label: 'FAQ', link: /faq|frequently-asked/i, text: /frequently asked questions/i },
];

export function detectPolicies(links: string[], text: string): ScanPolicy[] {
  return POLICY_DEFS.map((d) => {
    const path = links.find((l) => d.link.test(l));
    return { key: d.key, label: d.label, found: Boolean(path) || d.text.test(text), ...(path ? { path } : {}) };
  });
}

/** Evidence-only readiness: no base points for merely having a URL. */
export function computeScanReadiness(e: ScanEvidence): { score: number; factors: string[] } {
  let score = 0; const factors: string[] = [];
  const add = (pts: number, label: string) => { score += pts; factors.push(`${label} +${pts}`); };
  if (e.pagesScanned >= 1) add(10, 'Homepage read');
  if (e.pagesScanned >= 3) add(10, 'Multiple pages read');
  if (e.pagesScanned >= 5) add(5, 'Deep page coverage');
  if (e.products > 0) add(20, 'Products identified');
  if (e.products >= 4) add(5, 'Catalogue breadth');
  if (e.services > 0) add(10, 'Services identified');
  if (e.priceCount > 0) add(15, 'Prices found');
  const pol = e.policies.filter((x) => x.found).length;
  if (pol > 0) add(Math.min(15, pol * 3), 'Policy pages found');
  if (e.faqCount > 0) add(10, 'FAQ content found');
  return { score: Math.min(95, score), factors };
}

export function buildScanGaps(e: ScanEvidence, failedPages: number): string[] {
  const gaps: string[] = [];
  if (e.products === 0) gaps.push('No products could be identified from the scanned pages — add product pages or structured data so the agent can recommend items.');
  if (e.priceCount === 0) gaps.push('No prices were found on the scanned pages — the agent will not quote prices it cannot verify.');
  for (const pol of e.policies) {
    if (!pol.found && (pol.key === 'shipping' || pol.key === 'returns')) {
      gaps.push(`No ${pol.label.toLowerCase()} page was found — visitors asking about it will be handed to your team.`);
    }
  }
  if (e.faqCount === 0) gaps.push('No FAQ content was found — common questions will rely on product and policy pages only.');
  if (e.pagesScanned < 3) gaps.push('Only the homepage could be read in this preview; the full scan during setup reads more of the site.');
  if (failedPages > 0) gaps.push(`${failedPages} linked page${failedPages === 1 ? '' : 's'} could not be read during this preview.`);
  return gaps;
}

export function buildSampleQuestions(input: {
  products: string[]; services: string[]; priceCount: number;
  policies: ScanPolicy[]; faqQuestions: string[];
}): string[] {
  const qs: string[] = [];
  const has = (k: string) => input.policies.some((p) => p.key === k && p.found);
  if (input.products[0] && input.priceCount > 0) qs.push(`How much is the ${input.products[0]}?`);
  else if (input.products[0]) qs.push(`Tell me about the ${input.products[0]}.`);
  if (input.products.length > 1) qs.push(`Which should I choose: ${input.products[0]} or ${input.products[1]}?`);
  if (has('shipping')) qs.push('How much is shipping and how long does delivery take?');
  if (has('returns')) qs.push('What is your returns or exchange policy?');
  const service = input.services.find((x) => !/delivery|shipping|help|support|terms|privacy/i.test(x));
  if (service) qs.push(`Do you offer ${service}?`);
  for (const q of input.faqQuestions) { if (qs.length < 5) qs.push(q); }
  if (has('contact')) qs.push('How can I contact your team?');
  return [...new Set(qs)].slice(0, 5);
}


// ─── Preview-scan HTML extraction (linear-time, security14) ───────────────
// The fetched page is attacker-controlled (any public URL, no auth), so
// extraction must be linear in the capped body size. Lazy-regex element
// matching (`<p[^>]*>([\s\S]*?)</p>` global) rescans to end-of-input from
// every unclosed open tag: 40KB of '<p' repeats took ~2.4s, and the 2MB
// body cap made a single request block the event loop for minutes.
// These scanners walk indexOf positions once, cap result counts and
// per-element text, and never backtrack.
const PREVIEW_MAX_ELEMENTS = 200;
const PREVIEW_MAX_TEXT = 1000;
const PREVIEW_MAX_META_TAGS = 500;
const PREVIEW_MAX_JSONLD_BLOCKS = 20;
const PREVIEW_MAX_JSONLD_NAMES = 100;

/** Strip tags in one pass; an over-long unclosed '<…' is kept as text. */
function stripTagsLinear(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { out += s.slice(i); break; }
    out += s.slice(i, lt);
    const gt = s.indexOf('>', lt + 1);
    if (gt === -1) { out += s.slice(lt); break; }
    if (gt - lt > 8192) {
      // Implausibly long tag: everything up to 8192 chars before that
      // '>' is text (no '<' there can close within the tag window).
      // Jumping i there in one step keeps this linear — advancing one
      // char per '<' would rescan to the same far '>' every time.
      out += s.slice(lt, gt - 8192);
      i = gt - 8192;
      continue;
    }
    if (gt === lt + 1) out += '<>'; // '<>' was not a tag for the old regex either
    i = gt + 1;
  }
  return out;
}

/** Next `<tag` open whose following char ends the tag name, or -1. */
function findTagOpen(lower: string, tag: string, from: number): number {
  const needle = `<${tag}`;
  let pos = from;
  for (;;) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return -1;
    const next = lower[idx + needle.length];
    if (next === undefined || next === '>' || next === '/' || /\s/.test(next)) return idx;
    pos = idx + 1;
  }
}

/** Inner HTML of complete `<tag>…</tag>` elements, in order, capped. */
function elementInners(html: string, lower: string, tag: string, cap: number): string[] {
  const results: string[] = [];
  let pos = 0;
  while (results.length < cap) {
    const open = findTagOpen(lower, tag, pos);
    if (open === -1) break;
    const gt = html.indexOf('>', open);
    if (gt === -1) break;
    const close = lower.indexOf(`</${tag}`, gt + 1);
    if (close === -1) break; // no complete element remains
    const closeGt = html.indexOf('>', close);
    if (closeGt === -1) break;
    results.push(html.slice(gt + 1, close));
    pos = closeGt + 1;
  }
  return results;
}

function elementTexts(html: string, lower: string, tag: string): string[] {
  return elementInners(html, lower, tag, PREVIEW_MAX_ELEMENTS)
    .map((inner) => stripTagsLinear(inner).trim().slice(0, PREVIEW_MAX_TEXT))
    .filter(Boolean);
}

function attrValues(html: string, lower: string, tag: string, attr: string, cap: number): string[] {
  const results: string[] = [];
  const re = new RegExp(`\\s${attr}\\s*=\\s*["']([^"']*)["']`, 'i');
  let pos = 0;
  while (results.length < cap) {
    const open = findTagOpen(lower, tag, pos);
    if (open === -1) break;
    const gt = html.indexOf('>', open);
    if (gt === -1) break;
    const m = html.slice(open, gt + 1).match(re);
    if (m) results.push(m[1].trim().slice(0, 2048));
    pos = gt + 1;
  }
  return results;
}

function metaContent(html: string, lower: string, keyAttr: string, keyValue: string): string {
  let pos = 0;
  for (let scanned = 0; scanned < PREVIEW_MAX_META_TAGS; scanned++) {
    const open = findTagOpen(lower, 'meta', pos);
    if (open === -1) return '';
    const gt = html.indexOf('>', open);
    if (gt === -1) return '';
    const tagText = html.slice(open, gt + 1);
    pos = gt + 1;
    const attrs: Record<string, string> = {};
    for (const m of tagText.matchAll(/([a-zA-Z:-]+)\s*=\s*["']([^"']*)["']/g)) {
      attrs[m[1].toLowerCase()] = m[2];
    }
    if ((attrs[keyAttr] || '').toLowerCase() === keyValue && attrs.content) {
      return attrs.content.trim().slice(0, PREVIEW_MAX_TEXT);
    }
  }
  return '';
}

function jsonLdNames(html: string, lower: string): string[] {
  const names: string[] = [];
  let pos = 0;
  let blocks = 0;
  while (blocks < PREVIEW_MAX_JSONLD_BLOCKS && names.length < PREVIEW_MAX_JSONLD_NAMES) {
    const open = findTagOpen(lower, 'script', pos);
    if (open === -1) break;
    const gt = html.indexOf('>', open);
    if (gt === -1) break;
    const close = lower.indexOf('</script', gt + 1);
    if (close === -1) break;
    const closeGt = html.indexOf('>', close);
    if (closeGt === -1) break;
    const tagText = html.slice(open, gt + 1);
    const inner = html.slice(gt + 1, close);
    pos = closeGt + 1;
    if (!/type\s*=\s*["']application\/ld\+json["']/i.test(tagText)) continue;
    blocks++;
    try {
      const parsed = JSON.parse(inner.slice(0, 262144));
      // Iterative walk with a node budget: deeply nested JSON-LD must
      // not overflow the stack or build an unbounded name list.
      const stack: unknown[] = [parsed];
      let budget = 10000;
      while (stack.length && budget-- > 0 && names.length < PREVIEW_MAX_JSONLD_NAMES) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) { stack.push(...node); continue; }
        const obj = node as Record<string, unknown>;
        if (typeof obj['@type'] === 'string'
          && /(product|service|menu|item|offer|course|class|treatment)/.test(obj['@type'].toLowerCase())
          && typeof obj.name === 'string' && obj.name.trim().length > 1) {
          names.push(obj.name.trim().slice(0, PREVIEW_MAX_TEXT));
        }
        stack.push(...Object.values(obj));
      }
    } catch { /* malformed JSON-LD — skip */ }
  }
  return [...new Set(names)];
}

export function parsePreviewScanHtml(rawHtml: string, baseUrl: string) {
  const lower = rawHtml.toLowerCase();
  const origin = new URL(baseUrl).origin;
  const title = elementTexts(rawHtml, lower, 'title')[0]
    || metaContent(rawHtml, lower, 'property', 'og:title');
  const description = metaContent(rawHtml, lower, 'name', 'description')
    || metaContent(rawHtml, lower, 'property', 'og:description');
  const rawLinks = attrValues(rawHtml, lower, 'a', 'href', 500)
    .filter((href) => href.startsWith('/') || href.startsWith(origin))
    .map((href) => { try { return new URL(href, origin).pathname; } catch { return href; } })
    .filter((p) => p && !p.startsWith('#') && !p.includes('.'));
  const headings = [...elementTexts(rawHtml, lower, 'h1'), ...elementTexts(rawHtml, lower, 'h2'), ...elementTexts(rawHtml, lower, 'h3')]
    .filter((h) => h.length > 1 && !/^(home|menu|close|search|cart|login|sign|toggle|location|nav|skip|cookie|copyright|privacy|main menu|secondary|site footer|homepage|skip to)/i.test(h));
  const noscript = elementInners(rawHtml, lower, 'noscript', 1)[0] || '';
  const noscriptSentences = stripTagsLinear(noscript)
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20 && s.length < 300);
  const paragraphs = [...elementTexts(rawHtml, lower, 'p'), ...noscriptSentences].filter((t) => t.length > 20 && t.length < 300).slice(0, 30);
  const lists = elementTexts(rawHtml, lower, 'li').filter((t) => t.length > 5 && t.length < 200).slice(0, 30);
  return {
    title,
    description,
    links: [...new Set(rawLinks)].slice(0, 50),
    headings: [...new Set(headings.filter((h) => title.toLowerCase().length > 3 && h.toLowerCase() !== title.toLowerCase()))].slice(0, 20),
    paragraphs,
    lists,
    jsonLd: jsonLdNames(rawHtml, lower),
  };
}

export interface PublicRouteDeps {
  /** Resolver seam (ops 1153, mirrors scanner/crawler dnsLookupImpl):
   *  tests inject a fast resolver instead of real DNS for reserved-TLD
   *  hosts. Answers are still SSRF-checked; production leaves unset. */
  dnsLookupImpl?: DnsLookupAll;
}

export function createPublicRoutes(leadRepo: LeadRepository, tenantRepo: TenantRepository, deps: PublicRouteDeps = {}): Router {
  const router = Router();

  // Dedicated per-endpoint budgets on top of the mount-level limiter:
  // preview-scan fans out into several server-side fetches per request,
  // and each lead can trigger a sales-notification email. A shared
  // 30/min/IP budget let one IP run 30 multi-fetch scans (or 30
  // email-generating leads) every minute indefinitely. Thresholds are
  // product-tunable; a human submitting forms/scans stays well under.
  const leadLimiter = createRateLimit({
    windowMs: 60_000, max: 15,
    keyFn: (req) => `public-leads:${req.ip || 'unknown'}`,
  });
  const previewScanLimiter = createRateLimit({
    windowMs: 60_000, max: 5,
    keyFn: (req) => `preview-scan:${req.ip || 'unknown'}`,
  });

  // Security65 budgets (see PREVIEW_SCAN_* constants). Claimed
  // synchronously for both scopes or neither, so a host-rejected
  // scan burns no global budget and vice versa; a parallel burst
  // cannot pass the check repeatedly (security61 class).
  const previewScanGlobalAt: number[] = [];
  const previewScanHostAt = new Map<string, number[]>();
  function claimPreviewScan(hostname: string, now: number): boolean {
    const cutoff = now - 60_000;
    while (previewScanGlobalAt.length > 0 && previewScanGlobalAt[0] <= cutoff) {
      previewScanGlobalAt.shift();
    }
    if (previewScanHostAt.size > 5000) {
      for (const [host, at] of previewScanHostAt) {
        if (at.length === 0 || at[at.length - 1] <= cutoff) previewScanHostAt.delete(host);
      }
    }
    const hostAt = (previewScanHostAt.get(hostname) || []).filter((at) => at > cutoff);
    if (hostAt.length >= PREVIEW_SCAN_HOST_MAX_PER_MIN) return false;
    if (previewScanGlobalAt.length >= PREVIEW_SCAN_GLOBAL_MAX_PER_MIN) return false;
    hostAt.push(now);
    previewScanHostAt.set(hostname, hostAt);
    previewScanGlobalAt.push(now);
    return true;
  }

  // Security62: the per-IP lead limiter is bypassed by IP rotation,
  // and every captured lead sends email — one sales notification to
  // the single SALES_NOTIFY_EMAIL inbox, plus (source=demo) a booking
  // email to the visitor-supplied address, where varying the slot
  // also bypasses the same-email+source+slot dedupe. Bound the sends,
  // never the capture: leads still persist and return 201 (the sales
  // dashboard stays the source of truth), only the mail is budgeted.
  // Claims are recorded synchronously before sending so a parallel
  // burst cannot pass the check repeatedly (security61 class).
  const SALES_NOTIFY_MAX_PER_HOUR = 30;
  const DEMO_VISITOR_COOLDOWN_MS = 10 * 60 * 1000;
  // Security75: the per-recipient cooldown bounds one inbox, but
  // rotating IPs naming DISTINCT recipients stayed inside every bound
  // while sending unbounded mail to arbitrary addresses from
  // BurFlow's domain (quota + sender-reputation burn) — the class
  // security73/74 closed for auth/invite mail. This channel is
  // unauthenticated, so its global ceiling is stricter than theirs:
  // 60/hour, separate from the sales-notification budget so neither
  // flood locks out the other.
  const DEMO_VISITOR_MAX_PER_HOUR = 60;
  const salesNotifySentAt: number[] = [];
  const demoVisitorSentAt: number[] = [];
  const demoVisitorClaimedAt = new Map<string, number>();
  function claimSalesNotification(now: number): boolean {
    while (salesNotifySentAt.length > 0 && now - salesNotifySentAt[0] >= 60 * 60 * 1000) {
      salesNotifySentAt.shift();
    }
    if (salesNotifySentAt.length >= SALES_NOTIFY_MAX_PER_HOUR) return false;
    salesNotifySentAt.push(now);
    return true;
  }
  function claimDemoVisitorEmail(email: string, now: number): boolean {
    if (demoVisitorClaimedAt.size > 5000) {
      for (const [key, at] of demoVisitorClaimedAt) {
        if (now - at >= DEMO_VISITOR_COOLDOWN_MS) demoVisitorClaimedAt.delete(key);
      }
    }
    const prior = demoVisitorClaimedAt.get(email);
    if (prior !== undefined && now - prior < DEMO_VISITOR_COOLDOWN_MS) return false;
    // Claim cooldown + global slot together or neither: a cooldown
    // hit above burns no global budget (junk cannot lock out legit
    // visitors), and a global refusal here sets no cooldown, so the
    // recipient is not locked out by other people's flood once the
    // window slides. A claimed global slot is not refunded on a
    // failed send — the attempt already cost provider quota, and a
    // refund would reopen the flood (security73/74 rule); only the
    // per-recipient claim is released by the caller on failure.
    while (demoVisitorSentAt.length > 0 && now - demoVisitorSentAt[0] >= 60 * 60 * 1000) {
      demoVisitorSentAt.shift();
    }
    if (demoVisitorSentAt.length >= DEMO_VISITOR_MAX_PER_HOUR) return false;
    demoVisitorSentAt.push(now);
    demoVisitorClaimedAt.set(email, now);
    return true;
  }

  // Public pricing truth for the marketing site: plan prices and whether
  // Whop checkout is configured server-side. Checkout URLs and plan ids
  // stay server-side; the authenticated checkout endpoint returns the
  // tenant-bound purchase URL after sign-in.
  router.get('/billing-config', (_req: Request, res: Response) => {
    res.json({
      provider: 'whop',
      checkoutConfigured: isWhopConfigured(),
      trialDays: WHOP_TRIAL_DAYS,
      plans: [
        { id: 'free', name: 'Free', priceMonthly: 0, priceYearly: 0, checkoutConfigured: false },
        ...WHOP_TIERS.map(t => ({
          id: t.id,
          name: t.name,
          priceMonthly: t.monthly.price,
          priceYearly: t.yearly.price,
          checkoutConfigured: whopCheckoutConfigState(t.id, 'month') === 'bound' || whopCheckoutConfigState(t.id, 'year') === 'bound',
        })),
      ],
    });
  });

  router.post('/leads', leadLimiter, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { source, name, email, company, message, websiteUrl, teamSize, preferredDate, preferredTime, timezone, focus, volume, tool, toolName, resultType, resultSummary } = req.body;

      const errors = [
        validateRequiredEnum(source, 'source', SOURCES as unknown as string[]),
      ].filter(Boolean);

      if (source === 'scan' || source === 'exit_intent_popup') {
        // Both are URL-first captures: the popup asks for a website and
        // treats email as optional, so requiring name/email here would
        // reject (and silently lose) every popup lead.
        if (!websiteUrl || typeof websiteUrl !== 'string' || !websiteUrl.trim()) {
          errors.push({ field: 'websiteUrl', message: 'Website URL is required for this lead' });
        }
        if (email !== undefined && email !== null && email !== '') {
          const emailErr = validateEmail(email, 'email');
          if (emailErr) errors.push(emailErr);
        }
        if (name !== undefined && name !== null && name !== '') {
          const nameErr = validateRequiredString(name, 'name', { maxLength: 120 });
          if (nameErr) errors.push(nameErr);
        }
      } else {
        // Tool-result capture (LeadCaptureModal) asks for email first and
        // treats name as optional; contact/demo forms still require it.
        if (source === 'tool') {
          if (name !== undefined && name !== null && name !== '') {
            const nameErr = validateRequiredString(name, 'name', { maxLength: 120 });
            if (nameErr) errors.push(nameErr);
          }
        } else {
          const nameErr = validateRequiredString(name, 'name', { maxLength: 120 });
          if (nameErr) errors.push(nameErr);
        }
        const emailErr = validateEmail(email, 'email');
        if (emailErr) errors.push(emailErr);
      }

      // security152: these caps apply whatever the source claims.
      // The fields are stored in lead metadata (and toolName/
      // resultSummary emailed) for every source below, so gating
      // the caps on source === 'tool' let an unauthenticated
      // caller pick 'contact'/'scan' and attach a body-cap-sized
      // (~256KB) or non-string tool field the caps exist to stop.
      {
        if (tool && (typeof tool !== 'string' || tool.length > 120)) {
          errors.push({ field: 'tool', message: 'tool must be a short string' });
        }
        if (toolName && (typeof toolName !== 'string' || toolName.length > 120)) {
          errors.push({ field: 'toolName', message: 'toolName must be a short string' });
        }
        if (resultType && (typeof resultType !== 'string' || resultType.length > 80)) {
          errors.push({ field: 'resultType', message: 'resultType must be a short string' });
        }
        if (resultSummary !== undefined && (typeof resultSummary !== 'string' || resultSummary.length > 1000)) {
          errors.push({ field: 'resultSummary', message: 'resultSummary must be a string of at most 1000 characters' });
        }
      }

      // Cap every free-text field: uncapped company/message/websiteUrl
      // let an unauthenticated caller store (and email) up to the 10MB
      // body limit per lead, and non-string values were stored verbatim.
      const optionalCaps: Array<[string, unknown, number]> = [
        ['company', company, 200], ['message', message, 5000],
        ['websiteUrl', websiteUrl, 2048], ['teamSize', teamSize, 50],
        ['preferredDate', preferredDate, 50], ['preferredTime', preferredTime, 50],
        ['focus', focus, 500], ['volume', volume, 100],
      ];
      for (const [field, value, max] of optionalCaps) {
        if (value !== undefined && value !== null && value !== ''
          && (typeof value !== 'string' || value.length > max)) {
          errors.push({ field, message: `${field} must be a string of at most ${max} characters` });
        }
      }

      // Demo slot sanity: garbage or long-past preferred dates were
      // stored as booking requests the team then had to chase. Allow
      // yesterday-UTC so a visitor ahead of UTC picking their today
      // is never rejected on timezone grounds.
      if (preferredDate !== undefined && preferredDate !== null && preferredDate !== '') {
        const m = typeof preferredDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(preferredDate) : null;
        const parsed = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
        const real = Boolean(m && parsed && parsed.getUTCFullYear() === +m[1]
          && parsed.getUTCMonth() === +m[2] - 1 && parsed.getUTCDate() === +m[3]);
        const floor = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const horizon = new Date(Date.now() + 731 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (!real || preferredDate < floor || preferredDate > horizon) {
          errors.push({ field: 'preferredDate', message: 'preferredDate must be a real future date (yyyy-mm-dd)' });
        }
      }
      if (preferredTime !== undefined && preferredTime !== null && preferredTime !== ''
        && (typeof preferredTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime))) {
        errors.push({ field: 'preferredTime', message: 'preferredTime must be HH:MM (24h)' });
      }

      if (errors.length > 0) return validationError(res, errors as any);

      // BurFlow's own sales tenant must be seeded deliberately. Outside
      // production (or with ALLOW_DEMO_SEED=true) bootstrap it idempotently;
      // in production never create a demo/hardcoded tenant row from a public
      // request — if it has not been seeded, fail closed instead.
      let salesTenantId = SALES_TENANT_ID;
      if (isDemoSeedAllowed()) {
        tenantRepo.ensureDemoTenant(SALES_TENANT_ID);
      } else {
        const existing = tenantRepo.findById(SALES_TENANT_ID) || tenantRepo.findBySlug(SALES_TENANT_ID);
        if (!existing) {
          createContextLogger(logger).error(
            { tenantId: SALES_TENANT_ID },
            'Sales tenant is not seeded in production; refusing to bootstrap a demo tenant from a public request',
          );
          return res.status(503).json({ error: 'Lead capture is not configured' });
        }
        salesTenantId = existing.id;
      }

      const normalizedEmail = typeof email === 'string' && email.trim()
        ? email.trim().toLowerCase() : undefined;
      // Double-submit guard: identical capture (same email + source +
      // slot) inside 10 minutes returns the existing lead instead of
      // a duplicate row and a second sales-notification email.
      if (normalizedEmail) {
        const prior = leadRepo.findByEmail(salesTenantId, normalizedEmail);
        const priorMeta: any = prior?.metadata || {};
        if (prior && priorMeta.source === source
          && (priorMeta.preferredDate || undefined) === (preferredDate || undefined)
          && (priorMeta.preferredTime || undefined) === (preferredTime || undefined)
          && Date.now() - new Date(prior.createdAt).getTime() < 10 * 60 * 1000) {
          return res.status(201).json({ id: prior.id, message: 'Lead captured', duplicate: true });
        }
      }

      const lead = leadRepo.create({
        tenantId: salesTenantId,
        // Bearer join key (chat joins client sessionId to this lead
        // row): CSPRNG UUID, not timestamp + 8 Math.random chars
        // (~41 bits, timestamp known — brute-forceable online).
        sessionId: `public-${randomUUID()}`,
        email: normalizedEmail,
        name: name || undefined,
        company: company || undefined,
        qualificationStatus: 'unqualified',
        leadScore: 0,
        buyingIntent: 'low',
        source: 'form',
        metadata: {
          source,
          // Demo-form bookings must be visible/decidable in the same
          // bookings pipeline as widget bookings, not buried as
          // preferredDate metadata nobody can confirm.
          ...(source === 'demo' ? (() => {
            const booking = {
              id: randomUUID(), kind: 'demo', status: 'requested', source: 'demo_form',
              name: name || null, email: normalizedEmail || null, contact: normalizedEmail || null,
              date: preferredDate || null, time: preferredTime || null,
              // Visitor's own timezone (validated, never guessed) so
              // reminders/ICS use their zone, not the staff browser's.
              timezone: isValidTimezone(timezone) ? timezone : null,
              service: focus || null, requestedAt: new Date().toISOString(),
            };
            return { booking, bookingRequests: [booking], ...consentRecord('demo_form') };
          })() : {}),
          message: message || undefined,
          websiteUrl: websiteUrl || undefined,
          teamSize: teamSize || undefined,
          preferredDate: preferredDate || undefined,
          preferredTime: preferredTime || undefined,
          focus: focus || undefined,
          volume: volume || undefined,
          tool: tool || undefined,
          toolName: toolName || undefined,
          resultType: resultType || undefined,
          resultSummary: resultSummary || undefined,
        },
      });

      if (source === 'demo' && normalizedEmail) {
        const booking: any = (lead.metadata as any)?.booking;
        const claimedAt = Date.now();
        if (booking && !claimDemoVisitorEmail(normalizedEmail, claimedAt)) {
          // Security62: a demo email to this address went out moments
          // ago; the lead is captured, the repeat mail is not sent.
          createContextLogger(logger).warn(
            'Demo visitor email suppressed by cooldown/global budget (lead captured)');
        } else if (booking) {
          // Record the honest outcome on the booking (not_configured
          // when only the console provider exists), same as staff
          // confirm/decline notifications.
          notifyVisitor(booking, (payload) => getEmailService().send(payload), 'BurFlow', new Date(), isEmailConfigured(),
            { replyTo: process.env.SALES_NOTIFY_EMAIL || process.env.EMAIL_REPLY_TO })
            .then((outcome) => {
              // A send that never landed must not hold the cooldown:
              // release our claim so a legitimate retry can mail.
              if (outcome.status !== 'sent'
                && demoVisitorClaimedAt.get(normalizedEmail) === claimedAt) {
                demoVisitorClaimedAt.delete(normalizedEmail);
              }
              try {
                // Merge ONLY the outcome into the fresh booking: the
                // email was in flight while staff may have confirmed
                // or declined, and writing back the request-time
                // metadata reverted their decision to `requested`.
                recordVisitorNotification(
                  leadRepo, lead.id, salesTenantId, booking.id || lead.id, outcome);
              } catch { /* outcome recording is best-effort */ }
            })
            .catch(() => undefined);
        }
      }
      // First valid mailbox only: the raw env value went to the
      // provider as the recipient, so a list ("a@x, b@y") or
      // display-name form failed the whole notification send.
      const notifyTo = firstValidEmail(process.env.SALES_NOTIFY_EMAIL);
      if (notifyTo && !claimSalesNotification(Date.now())) {
        createContextLogger(logger).warn(
          'Sales notification email suppressed by hourly budget (lead captured)');
      } else if (notifyTo) {
        const summary = [
          `New BurFlow ${source} lead`,
          name ? `Name: ${name}` : null,
          email ? `Email: ${email}` : null,
          company ? `Company: ${company}` : null,
          websiteUrl ? `Website: ${websiteUrl}` : null,
          message ? `Message: ${message}` : null,
          toolName ? `Tool: ${toolName}` : null,
          resultType ? `Result: ${resultType}` : null,
          resultSummary ? `Summary: ${resultSummary}` : null,
        ].filter(Boolean).join('\n');
        getEmailService().send({
          to: notifyTo,
          replyTo: normalizedEmail || undefined,
          subject: `New ${source} lead from BurFlow site`,
          text: summary,
          html: `<pre>${summary.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`,
        }).then((sent) => {
          if (!sent) createContextLogger(logger).error('Sales notification email was not delivered');
        }).catch((err: any) => {
          createContextLogger(logger).error({ err }, 'Sales notification email failed (non-fatal)');
        });
      }

      res.status(201).json({ id: lead.id, message: 'Lead captured' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Public lead capture failed');
      res.status(500).json({ error: 'Failed to capture lead' });
    }
  });

  // POST /preview-scan — Server-side website fetch + parse for the landing page scanner.
  // No auth needed. Rate-limited at mount point. Returns parsed HTML content
  // so the client never has to deal with CORS proxies.
  router.post('/preview-scan', previewScanLimiter, requireJsonObject, async (req: Request, res: Response) => {
    const wantsStream = String(req.headers.accept || '').includes('text/event-stream');
    const emit = (event: string, data: unknown) => {
      if (!wantsStream) return;
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const stage = (id: string, label: string, progress: number, detail?: string) =>
      emit('stage', { id, label, progress, ...(detail ? { detail } : {}) });
    const finish = (payload: unknown) => {
      if (wantsStream) { emit('result', payload); res.end(); }
      else res.json(payload);
    };
    const failEarly = (status: number, message: string, code = 'invalid_url') => {
      if (wantsStream) { emit('error', { code, message }); res.end(); }
      else res.status(status).json({ error: message });
    };
    try {
      const { url } = req.body || {};
      stage('connecting', 'Connecting to your site', 5);
      if (!url || typeof url !== 'string' || url.trim().length === 0) {
        return failEarly(400, 'url is required');
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url.startsWith('http') ? url : `https://${url}`);
      } catch {
        return failEarly(400, 'Invalid URL');
      }

      // Block private/internal networks, including public names that
      // resolve to private addresses. One per-request resolver
      // (ops 1153): this validation, every fetchPage hop assert and
      // the pinned fetch previously re-resolved the same origin
      // (3x for the homepage, 2x per sub-page), each lookup a fresh
      // transient-failure surface outside the per-page fetch timer.
      const resolver = createPublicUrlResolver({ lookupImpl: deps.dnsLookupImpl });
      try {
        await resolver.resolve(parsedUrl);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return failEarly(400, 'Private network URLs are not allowed');
        }
        throw err;
      }

      // Security65: bound fetch fan-out per target host + globally
      // (IP rotation bypasses the per-IP limiter). Claimed only
      // after SSRF validation so invalid/private URLs burn nothing.
      if (!claimPreviewScan(parsedUrl.hostname.toLowerCase(), Date.now())) {
        return failEarly(429, 'Too many scans right now. Please wait a moment and try again.', 'rate_limited');
      }

      const fetchPage = async (pageUrl: string, timeoutMs = 6000): Promise<string> => {
        // Manual redirects: every hop is re-validated (protocol, private
        // hosts, DNS answers) so a public URL cannot bounce the scanner
        // into the internal network.
        let currentUrl = pageUrl;
        for (let hop = 0; hop <= 5; hop++) {
          const resolved = await resolver.resolve(currentUrl);
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            // Pinned to the guard-validated addresses (no rebinding
            // window); timer stays armed through readBodyCapped.
            const res = await fetchPublicUrl(currentUrl, {
              signal: controller.signal,
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
              },
              redirect: 'manual',
            }, { resolved, lookupImpl: deps.dnsLookupImpl });
            if (res.status >= 300 && res.status < 400) {
              const location = res.headers.get('location');
              if (!location) throw new Error(`HTTP ${res.status}`);
              try { await res.body?.cancel(); } catch { /* best effort */ }
              const target = new URL(location, currentUrl);
              // Preview must show the entered site, not a foreign site
              // it redirects to (security3); www/http->https allowed.
              if (!isAllowedRedirectTarget(new URL(pageUrl), target)) {
                throw new Error('Site redirects to a different domain — enter the final domain');
              }
              currentUrl = target.toString();
              continue;
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await readBodyCapped(res);
          } finally {
            clearTimeout(timer);
          }
        }
        throw new Error('Too many redirects');
      };

      /** Classify a fetch failure so the client can show a helpful message
       *  instead of a generic error. */
      const fetchErrorCode = (err: any): { code: string; message: string } => {
        const msg = String(err?.message || '');
        if (msg.includes('AbortError') || err?.name === 'AbortError') return { code: 'timeout', message: 'The site took too long to respond.' };
        const m = msg.match(/HTTP (\d+)/);
        if (m) {
          const s = Number(m[1]);
          if (s === 403 || s === 401 || s === 429) return { code: 'blocked', message: 'The site blocked automated scanning (HTTP ' + s + ').' };
          if (s === 404) return { code: 'not_found', message: 'The page was not found (HTTP 404).' };
          if (s >= 500) return { code: 'server_error', message: 'The site returned a server error (HTTP ' + s + ').' };
        }
        return { code: 'network', message: 'Could not reach the site.' };
      };

      // Linear-time extraction (security14): the old lazy-regex
      // extractors were quadratic on unclosed-tag pages — a 40KB
      // '<p<p<p…' body took ~2.4s and the 2MB cap allowed minutes of
      // event-loop block per unauthenticated preview-scan request.
      const parseHtml = parsePreviewScanHtml;

      // Fetch main page — a block/timeout must NOT fail the whole scan;
      // return a structured error the client can explain to the visitor.
      let mainHtml: string;
      try {
        mainHtml = await fetchPage(parsedUrl.href);
      } catch (err: any) {
        const reason = fetchErrorCode(err);
        stage('failed', 'Scan could not read this site', 100, reason.message);
        return finish({
          ok: false,
          error: reason,
          title: parsedUrl.hostname,
          description: '',
          headings: [],
          products: [],
          services: [],
          paragraphs: [],
          links: [],
          subPages: [],
          pagesScanned: 0,
          pagesDiscovered: 0,
          scannedPages: [],
          failedPages: [{ path: parsedUrl.pathname || '/', code: reason.code }],
          policies: detectPolicies([], ''),
          sampleQuestions: [],
          gaps: ['The preview could not read this site, so nothing was learned from it. The full scan during setup can retry, or you can add pages manually.'],
          readiness: { score: 0, factors: [] },
        });
      }
      stage('homepage', 'Homepage read', 25, parsedUrl.hostname);
      const mainParsed = parseHtml(mainHtml, parsedUrl.href);

      // Discover sub-pages (product, service, pricing, about)
      const priorityPatterns = [
        /shipping|delivery|return|refund|exchange/i,
        /pric|plan|faq|contact/i,
        /product|collection|category|shop|store|menu/i,
        /service|feature|solution|about|booking|appointment|treatment/i,
      ];
      const rankedLinks = [...new Set(mainParsed.links)]
        .map((p) => ({ p, rank: priorityPatterns.findIndex((re) => re.test(p)) }))
        .filter((x) => x.rank >= 0 && x.p !== '/' && x.p !== parsedUrl.pathname)
        .sort((a, b) => a.rank - b.rank)
        .map((x) => x.p);
      const subPaths = rankedLinks.slice(0, 6);
      stage('discovering', 'Pages discovered', 35, `${mainParsed.links.length} internal links found; reading ${subPaths.length} key pages`);
      const subPages: Array<{ path: string; title: string; headings: string[]; paragraphs: string[]; lists: string[]; jsonLd: string[] }> = [];
      const failedPages: Array<{ path: string; code: string }> = [];
      let pagesDone = 0;
      await Promise.all(subPaths.map(async (subPath) => {
        try {
          const subUrl = new URL(subPath, parsedUrl.origin).href;
          const subHtml = await fetchPage(subUrl, 5000);
          const subParsed = parseHtml(subHtml, subUrl);
          subPages.push({ path: subPath, title: subParsed.title, headings: subParsed.headings, paragraphs: subParsed.paragraphs, lists: subParsed.lists, jsonLd: subParsed.jsonLd });
        } catch (err: any) {
          failedPages.push({ path: subPath, code: fetchErrorCode(err).code });
        } finally {
          pagesDone += 1;
          stage('reading', 'Reading key pages', 35 + Math.round((pagesDone / Math.max(1, subPaths.length)) * 35), `${pagesDone} of ${subPaths.length} pages checked`);
        }
      }));
      stage('extracting', 'Identifying products, prices and policies', 78);

      // Shopify catalogue feed: real product titles + prices when present.
      let catalogProducts: Array<{ title: string; price?: string }> = [];
      try {
        const feed = await fetchPage(new URL('/products.json?limit=50', parsedUrl.origin).href, 5000);
        const parsedFeed = JSON.parse(feed);
        if (Array.isArray(parsedFeed?.products)) {
          catalogProducts = parsedFeed.products
            .filter((prod: any) => typeof prod?.title === 'string' && prod.title.trim())
            .map((prod: any) => {
              const prices = (Array.isArray(prod.variants) ? prod.variants : [])
                .map((v: any) => Number(v?.price)).filter((n: number) => Number.isFinite(n) && n > 0);
              return { title: prod.title.trim(), ...(prices.length ? { price: Math.min(...prices).toFixed(2) } : {}) };
            })
            .slice(0, 50);
        }
      } catch { /* not a Shopify catalogue — HTML extraction still applies */ }
      if (catalogProducts.length > 0) {
        stage('catalogue', 'Product catalogue read', 86, `${catalogProducts.length} products in catalogue`);
      }

      // Classify content
      const allHeadings = [...mainParsed.headings, ...subPages.flatMap((s) => s.headings)];
      const allParagraphs = [...mainParsed.paragraphs, ...subPages.flatMap((s) => s.paragraphs)];
      const allLists = [...mainParsed.lists, ...subPages.flatMap((s) => s.lists)];
      const jsonLdNames = [...mainParsed.jsonLd, ...subPages.flatMap((s) => s.jsonLd)];
      const allText = [...allHeadings, ...allParagraphs, ...allLists].join(' ');

      const productKw = /product|feature|solution|tool|platform|software|app|offer|plan|package|suite|module|collection|category|menu|item|gear|device|equipment|shop|store|series|bundle/i;
      const serviceKw = /service|support|consulting|help|setup|onboard|implementation|maintenance|training|managed|delivery|repair|cleaning|install|booking|rental|salon|clinic|spa|gym|fitness|wellness|education|course|class|treatment/i;

      // Products: JSON-LD names first (most reliable), then price-bearing
      // sentences ("…Headphones — $129"), then headings containing product words.
      const priceStop = /^(with|and|for|the|a|an|of|from|to|or|at|by|in|on|your|our|all|new|more|plus|using|through|including|starting|per|each|now|up|save)$/i;
      const pricedItems = allParagraphs
        .filter((p) => /\$\s?\d+/.test(p) && p.length < 220)
        .map((p) => {
          const before = p.split(/\$\s?\d+/)[0].replace(/[—–,;:|()[\]{}"]+\s*$/g, '').trim();
          const kept = before.split(/\s+/).filter((t) => t.length > 1 && !priceStop.test(t));
          const name = kept.slice(-3).join(' ');
          return name.length > 2 && name.length < 70 && /^[A-Z0-9]/.test(name.split(' ').pop() || '') ? name : '';
        })
        .filter(Boolean);
      // Reject sentence-like headings (news headlines, long CTA copy) as
      // product/service names: names are short and mostly Title Case.
      const isNameLike = (h: string): boolean => {
        const words = h.split(/\s+/).filter(Boolean);
        if (words.length === 0) return false;
        if (words.length <= 3) return true;
        return words.filter((w) => /^[A-Z0-9]/.test(w)).length / words.length >= 0.6;
      };
      let products = [...catalogProducts.map((c) => c.title), ...jsonLdNames].slice(0, 8);
      if (products.length < 8) {
        for (const name of pricedItems) {
          if (name.length > 2 && name.length < 70 && !productKw.test(name)) products.push(name);
          if (products.length >= 8) break;
        }
      }
      if (products.length < 8) {
        products = [...products, ...allHeadings.filter((h) => productKw.test(h) && isNameLike(h) && h.trim().length > 2).slice(0, 8 - products.length)];
      }
      let services = allHeadings.filter((h) => serviceKw.test(h) && isNameLike(h) && h.trim().length > 2).slice(0, 8);
      if (services.length < 8) {
        for (const item of allLists.map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => serviceKw.test(l) && isNameLike(l) && l.length < 120)) {
          if (!services.includes(item)) services.push(item);
          if (services.length >= 8) break;
        }
      }
      products = [...new Set(products)].slice(0, 8);
      services = [...new Set(services)].slice(0, 8);

      // If still empty, use collection/category links, then meaningful headings
      if (products.length === 0) {
        const collectionLinks = mainParsed.links
          .filter((l) => /collection|category|product|shop|store|menu|item/i.test(l))
          .map((l) => l.replace(/^\//, '').replace(/\//g, ' > '))
          .slice(0, 8);
        if (collectionLinks.length > 0) products = collectionLinks;
      }

      // Extract specific product/service names from text
      const namePatterns = allParagraphs
        .filter((p) => /we offer|our .{0,30}(product|service|solution|tool|platform|collection|range|line|brand)/i.test(p))
        .map((p) => p.slice(0, 150))
        .slice(0, 3);

      // ─── Pricing extraction ──────────────────────────────────────
      const pricePattern = /(?:\$|€|£|¥|USD|EUR|GBP)\s?\d[\d,]*\.?\d{0,2}/g;
      const allPricingText = [...allParagraphs, ...allLists, ...allHeadings].join(' ');
      const allPrices = [...(allPricingText.match(pricePattern) || []), ...catalogProducts.filter((c) => c.price).map((c) => c.price as string)];
      const pricingHeadings = allHeadings.filter((h) => /pric|plan|tier|cost|rate|package|subscription|billing/i.test(h));
      const pricingPages = [...new Set([
        ...mainParsed.links.filter((l) => /pric|plan|cost|billing|rate|tier/i.test(l)),
        ...subPages.filter((s) => /pric|plan|cost|billing|rate|tier/i.test(s.path)).map((s) => s.path),
      ])].slice(0, 5);
      const hasPricing = allPrices.length > 0 || pricingHeadings.length > 0 || pricingPages.length > 0;

      // ─── FAQ extraction ──────────────────────────────────────────
      const faqKw = /^((what|how|why|can|do|does|is|are|will|should|where|when|who)\b.{0,80}\?)$/i;
      const faqHeadings = allHeadings.filter((h) => faqKw.test(h));
      const faqSection = allHeadings.some((h) => /faq|frequently asked|common questions|help/i.test(h));
      const faqFromLists = allLists.filter((l) => faqKw.test(l.split(':')[0]?.trim() || ''));
      const faqCount = faqHeadings.length + faqFromLists.length;

      // ─── Buyer intent detection ──────────────────────────────────
      const intentSignals = [
        ...allParagraphs.filter((p) => /book(?:ing)?|demo|trial|get started|sign up|contact us|request|schedule|consultation|free|quote/i.test(p)),
        ...allLists.filter((l) => /book|demo|trial|get started|sign up|contact|request|schedule|consultation|free|quote/i.test(l)),
        ...allHeadings.filter((h) => /book|demo|trial|get started|sign up|contact|request|schedule|consultation|pricing|plans/i.test(h)),
      ];
      const intentCount = new Set(intentSignals.map((s) => s.slice(0, 60))).size;

      // ─── Honest counts: scanned = actually fetched, discovered = linked ──
      const uniquePages = new Set([
        parsedUrl.pathname,
        ...mainParsed.links.filter((l) => l.startsWith('/')).map((l) => l.split('?')[0]),
        ...subPages.map((s) => s.path),
      ]);
      const scannedPages = [
        { path: parsedUrl.pathname || '/', title: mainParsed.title },
        ...subPages.map((sp) => ({ path: sp.path, title: sp.title })),
      ];
      const policies = detectPolicies(mainParsed.links, allText);
      const evidence: ScanEvidence = {
        pagesScanned: scannedPages.length,
        products: catalogProducts.length > 0 ? catalogProducts.length : products.length,
        services: services.length,
        priceCount: allPrices.length,
        faqCount,
        policies,
      };
      stage('scoring', 'Checking what the agent can answer', 94);

      finish({
        ok: true,
        title: mainParsed.title,
        description: mainParsed.description,
        headings: allHeadings.slice(0, 12),
        products,
        services,
        paragraphs: namePatterns,
        links: mainParsed.links.slice(0, 10),
        subPages: subPages.map((s) => s.path),
        // Real extracted data
        pricing: {
          hasPricing,
          priceCount: allPrices.length,
          prices: allPrices.slice(0, 6),
          pricingHeadings: pricingHeadings.slice(0, 3),
          pricingPages,
        },
        faq: {
          count: faqCount,
          questions: faqHeadings.slice(0, 5),
          hasFaqSection: faqSection,
        },
        buyerIntents: {
          count: intentCount,
          signals: [...new Set(intentSignals.map((s) => s.slice(0, 100)))].slice(0, 5),
        },
        pageCount: scannedPages.length,
        pagesScanned: scannedPages.length,
        pagesDiscovered: uniquePages.size,
        scannedPages,
        failedPages,
        catalogCount: catalogProducts.length,
        catalogProducts: catalogProducts.slice(0, 8),
        policies,
        sampleQuestions: buildSampleQuestions({ products, services, priceCount: allPrices.length, policies, faqQuestions: faqHeadings.slice(0, 3) }),
        gaps: buildScanGaps(evidence, failedPages.length),
        readiness: computeScanReadiness(evidence),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Preview scan failed');
      if (wantsStream && res.headersSent) {
        emit('error', { code: 'scan_failed', message: 'The scan could not be completed. Please try again.' });
        res.end();
      } else if (wantsStream) {
        emit('error', { code: 'scan_failed', message: 'The scan could not be completed. Please try again.' });
        res.end();
      } else {
        res.status(500).json({ error: 'Failed to scan website' });
      }
    }
  });

  return router;
}
