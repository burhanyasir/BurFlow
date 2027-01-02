import { createHash } from 'crypto';
import {
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import {
  WebsiteScan, ScannedPageStatus, ScanSchedule,
} from '../types';
import { BrandExtractor } from './brand-extractor';
import { extractJsonLdText, formatShopifyProducts, linearRemoveHtmlComments, linearRemoveTagBlocks, linearStripTags, linearTagBlockInners, normalizeCrawlCurrency, normalizeCrawlLocale } from './structured-data';

export { extractJsonLdText, formatShopifyProducts } from './structured-data';
import { resolvePublicUrl, isPrivateHostname, isAllowedRedirectTarget } from './ssrf-guard';
import { formatSalePolicyRecord, saleKeepScores, parseSaleAutoExtend, parseProductPriceRecords, detectPriceConflicts, formatPriceConflictAlert, evaluateShrinkGuard } from './kb-data-integrity';
import { fetchPublicUrl } from './safe-fetch';
import type { DnsLookupAll } from './ssrf-guard';

export interface CrawlPage {
  url: string;
  /** Ops 1353: the queued URL when it redirected to `url` (the final
   *  URL the content came from). Update mode uses it to recognise a
   *  page already known under its alias. */
  requestedUrl?: string;
  title: string;
  text: string;
  depth: number;
  /** True when the per-scan text budget sliced this page's text
   *  (ops 0453) or the response body was only partially read
   *  (ops 0753 size cap / mid-body stream error): the tail was
   *  never read, so the page must not replace its previous chunks
   *  or advance its baseline hash. */
  textTruncated?: boolean;
}

export interface ScannerOptions {
  fetchImpl?: typeof fetch;
  allowPrivateHosts?: boolean;
  /** Injectable DNS resolver for SSRF checks (tests). */
  dnsLookupImpl?: DnsLookupAll;
  timeoutMs?: number;
  defaultMaxDepth?: number;
  defaultPageLimit?: number;
  concurrency?: number;
  /** Tenant locale for Accept-Language, e.g. 'en-AU'. */
  locale?: string;
  /** Tenant currency, e.g. 'AUD' — sent as storefront currency cookie. */
  currency?: string;
  /** Per-scan wall-clock deadline override (ms). Default scales with pageLimit. */
  scanDeadlineMs?: number;
  /** Cap on total extracted page text per scan (chars). */
  maxTotalTextChars?: number;
  /** Cap on total chunks indexed per scan. */
  maxTotalChunks?: number;
  /** Max scans crawling at once in this process (global semaphore). */
  maxConcurrentScans?: number;
  /**
   * Total wall-clock budget for the embedding phase (ops 0953).
   * Batches are sequential and each provider call may take its full
   * 30s timeout, so 8000 chunks could embed for ~1h past the crawl
   * deadline, holding the tenant lock, a global slot and the
   * sequential due-scan tick. Past the budget the tail is indexed
   * keyword-only (chunks still written) with a warning.
   */
  embedBudgetMs?: number;
  /** Bound on best-effort brand extraction (ops 0953): a hung LLM
   *  call is not an exception, so the catch alone never unwedged it. */
  brandTimeoutMs?: number;
}

/** Embed-phase budget default: 125 batches at a healthy ~2s fits;
 *  a dead provider degrades to keyword instead of wedging the scan. */
export const DEFAULT_EMBED_BUDGET_MS = 300_000;
export const DEFAULT_BRAND_TIMEOUT_MS = 30_000;

const TIMED_OUT = Symbol('timed-out');

/** Race a promise against a bound; late settlement is discarded
 *  (the abandoned call performs no writes of its own). */
async function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), Math.max(1, ms));
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Per-scan progress for a due-scan pass (ops 0832): 'started' fires
 * at dispatch, 'settled' when that scan's runScan settles (completed,
 * failed or cancelled — runScan records the outcome on the row).
 * Lets the pipeline scheduler heartbeat per scan instead of only per
 * tick, so one wedged scan is visible long before the tick-level
 * stale window. No scan/tenant ids: ages/counts only downstream.
 */
export interface DueScanProgress { phase: 'started' | 'settled' }
export type DueScanProgressCallback = (progress: DueScanProgress) => void;

export interface ScanStartOptions {
  /** Owner override for the record-count shrink guard (D20). */
  allowShrink?: boolean;
  crawlMode?: 'discover' | 'update';
  schedule?: ScanSchedule;
  maxDepth?: number;
  pageLimit?: number;
}

export interface ScannerDeps {
  scanRepo: WebsiteScanRepository;
  pageRepo: ScannedPageRepository;
  kbRepo: KnowledgeBaseRepository;
  docRepo: KbDocumentRepository;
  chunkRepo: KbChunkRepository;
  brandExtractor?: BrandExtractor;
  /**
   * Real embedding provider only. When omitted, chunks are stored
   * without embeddings and retrieval uses keyword ranking.
   */
  embedTexts?: ((texts: string[]) => Promise<number[][]>) | null;
  /**
   * Called after a scan changes tenant knowledge (chunks written or
   * deleted pages swept) so the API layer can invalidate its chat
   * knowledge cache immediately instead of serving stale chunks.
   */
  onKnowledgeChanged?: (tenantId: string) => void;
  /**
   * Called after a scan syncs knowledge, with the crawled page
   * texts, so the API layer can write typed catalogue rows
   * (tenant_catalogue) from the same typed records. Best-effort:
   * a catalogue failure never fails the scan.
   */
  onCatalogueScan?: (
    tenantId: string,
    pages: Array<{ url: string; text: string }>,
  ) => void | Promise<void>;
}

const NON_HTML_EXTENSIONS = /\.(pdf|png|jpe?g|gif|svg|webp|ico|zip|tar|gz|7z|mp3|mp4|mov|avi|wav|css|js|json|xml|woff2?|ttf|eot|xlsx?|docx?|pptx?|exe|dmg|apk|deb|rpm)$/i;
// security14: block/comment/tag stripping is linear indexOf scanning
// (structured-data helpers) — the old lazy-span regexes were quadratic
// on unclosed-tag pages up to the 5MB scanner body cap.
const STRIP_TAG_NAMES = new Set(['script', 'style', 'noscript', 'iframe', 'svg', 'nav', 'footer', 'header', 'form', 'template']);
const BLOCK_TAGS = /<\/(p|div|h1|h2|h3|h4|h5|h6|li|section|article|tr|br|blockquote)\s*>/gi;
// Ops 1553: unquoted attribute values are valid HTML and minifiers
// emit them by default (<a href=/shipping>); quoted-only matching
// never queued a minified site's links, so its pages were absent on
// rescan, diffed 'deleted' and swept (silent-absence class). The
// lookbehind keeps data-href (not a navigation link) out. Unquoted
// values end at whitespace or >; '=' stays (query strings: ?a=1).
const LINK_PATTERN = /(?<![-\w])href\s*=\s*(?:["']([^"']+)["']|([^\s"'<>`]+))/gi;
const MULTI_WHITESPACE = /\s+/g;

// S4: Prompt-injection patterns — strip or neutralize during ingestion
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?|guidelines?)/gi,
  /you\s+are\s+now\s+(a|an|the)\s+/gi,
  /system\s*:\s*/gi,
  /\[INST\]/gi,
  /<\/?s>/gi,
  /<<SYS>>/gi,
  /<\|im_start\|>/gi,
  /<\|im_end\|>/gi,
  /###\s*(system|assistant|user)\s*:/gi,
  /act\s+as\s+if\s+you\s+(have|are|were)/gi,
  /disregard\s+(all\s+)?(previous|prior|your)\s+/gi,
  /override\s+(your\s+)?(instructions?|programming|rules?)/gi,
  /new\s+instructions?\s*:/gi,
  /IMPORTANT\s*:\s*you\s+must/gi,
  /from\s+now\s+on\s+you\s+will/gi,
];

/** Strip or neutralize prompt-injection patterns from crawled text. */
export function sanitizeCrawledContent(text: string): string {
  let sanitized = text;
  for (const pattern of INJECTION_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

export function computeNextScanAt(schedule: ScanSchedule, from = new Date()): string | undefined {
  if (schedule === 'manual') return undefined;
  const next = new Date(from.getTime());
  if (schedule === 'daily') next.setDate(next.getDate() + 1);
  if (schedule === 'weekly') next.setDate(next.getDate() + 7);
  return next.toISOString();
}

export function hashContent(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function cleanHtml(html: string): string {
  // Dashboard scanner is a SECOND ingestion path (live PR234):
  // sale banner extraction existed only in knowledge-pipeline
  // parsers, so dashboard rescans stripped <header> and the
  // 31 Dec record never entered kb_chunks at all. Preserve the
  // latest sale-end sentence from stripped blocks as typed record.
  const saleSentences: string[] = [];
  // Shopify announcement bar is a <div> OUTSIDE <header> (live
  // PR236: header-only scan missed it, hash unchanged, stale
  // 22 Dec survived). Scan stripped blocks AND full page text.
  const saleSources: string[] = [linearStripTags(linearRemoveHtmlComments(html))];
  for (const tag of ['header', 'nav', 'footer', 'aside']) {
    for (const inner of linearTagBlockInners(html, tag, 4)) saleSources.push(inner);
  }
  for (const inner of saleSources) {
    {
      const text = linearStripTags(inner).replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(MULTI_WHITESPACE, ' ').trim();
      for (const m of text.matchAll(/[^.!?\n]{0,60}?\b(?:sale|current period) ends?\b[^.!?\n]{0,90}/gi)) {
      if (/\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}\b/i.test(m[0])) {
        let s = m[0].replace(/^[^A-Za-z]+/, '')
          .replace(/(\b(?:AEDT|AEST|ACDT|ACST|AWST|UTC|GMT|EST|EDT|PST|PDT)\b).*$/i, '$1')
          .replace(/\s+\b(?:Home|Shop|About|Contact|Search|Account|Cart|Menu)\b.*$/, '').trim();
        // Preserve a published weekly auto-extend clause that sat
        // after the timezone cut (see knowledge-pipeline mirror).
        const weeklyClause = /\b(?:auto[- ]?extends?|extended|extends|renewed|rolls? over)\b[^.!?\n]{0,40}?\b(?:week[- ]to[- ]week|weekly|every week)\b/i;
        if (weeklyClause.test(m[0]) && !weeklyClause.test(s)
          && !/\b(?:not|never|won'?t|will not)\b[^.!?\n]{0,30}\bextend/i.test(m[0])) {
          s = `${s} — extended week to week while it remains on`;
        }
        if (s && !saleSentences.includes(s)) saleSentences.push(s);
      }
      }
    }
  }
  if (saleSentences.length > 1) {
    const M: Record<string, number> = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12 };
    const score = (s: string) => { const a=s.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)/i); const b=s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})/i); const y=s.match(/\b((?:19|20)\d{2})\b/); return (y?+y[1]:0)*10000+(a?M[a[2].toLowerCase()]:b?M[b[1].toLowerCase()]:0)*100+(a?+a[1]:b?+b[2]:0); };
    saleSentences.sort((x, y) => score(y) - score(x)); saleSentences.length = 1;
  }
  let cleaned = linearStripTags(
    linearRemoveHtmlComments(linearRemoveTagBlocks(html, STRIP_TAG_NAMES))
      .replace(BLOCK_TAGS, ' '),
  )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  const body = cleaned.replace(MULTI_WHITESPACE, ' ').trim();
  // Always emit typed record: announcement div text stays in body,
  // and brain precedence keys on the Sale policy label (PR236).
  const fresh = saleSentences;
  // Structured starts/ends/timezone beside the sentence (D17):
  // answer-time active checks must not re-guess year/offset.
  return fresh.length ? `${fresh.map((s) => formatSalePolicyRecord(s)).join('\n')}\n${body}` : body;
}

export function extractTitle(html: string): string {
  // Linear block scan (the old `<title[^>]*>` regex rescanned to
  // end-of-input from every unclosed '<title').
  const inner = linearTagBlockInners(html, 'title', 1)[0]
    ?? linearTagBlockInners(html, 'h1', 1)[0];
  if (!inner || inner.includes('<')) return '';
  return inner.replace(MULTI_WHITESPACE, ' ').trim();
}

/** Max links taken from one page (scanner P1-2: link-farm pages). */
export const MAX_LINKS_PER_PAGE = 500;
/** Queue/seen cap as a multiple of the page limit (scanner P1-2). */
export const QUEUE_CAP_MULTIPLE = 5;
export const MAX_TOTAL_TEXT_CHARS = 16_000_000;
/**
 * Max length of any URL the crawler will queue, fetch or store
 * (hunt 1353). Link/queue counts and body bytes were capped, but one
 * href or sitemap <loc> could be megabytes and then live in
 * seen/queue, the failures map, scanned_pages.url and
 * kb_documents.source_url. 2048 is the house cap on every other URL
 * surface (signup website, webhooks, widget) and the sitemap spec's
 * own <loc> limit.
 */
export const MAX_CRAWL_URL_CHARS = 2048;
export const MAX_TOTAL_CHUNKS = 8_000;
export const MAX_CHUNKS_PER_PAGE = 500;
export const DEFAULT_MAX_CONCURRENT_SCANS = 3;

/**
 * Ops 1453: the document base URL. Browsers resolve every relative
 * URL on a page against the first <base href>, not the page URL, so
 * ignoring it queued page-relative paths (404 = proven gone) for
 * links a visitor reaches fine, and the still-live child was absent
 * on rescan, diffed 'deleted' and swept (silent-absence class
 * ops0853-1353, mechanism: document base). The base href itself was
 * also queued as if it were a link. Only a same-site base is
 * honoured (www/apex and http->https upgrade, per isSameSiteUrl): a
 * foreign or downgrade base is ignored and links resolve against
 * the page, so a base can never pull relative links off the scanned
 * site. Returns the effective base plus the spans of every <base>
 * tag so their hrefs are never queued as links. Linear scan.
 */
function documentBase(html: string, pageBase: string): { base: string; baseTagSpans: Array<[number, number]> } {
  const spans: Array<[number, number]> = [];
  let effective = pageBase;
  let decided = false;
  const lower = html.toLowerCase();
  let i = 0;
  while (i < html.length) {
    const lt = lower.indexOf('<base', i);
    if (lt === -1) break;
    const after = html[lt + 5];
    if (after !== undefined && !/[\s/>]/.test(after)) { i = lt + 5; continue; }
    const gt = html.indexOf('>', lt + 5);
    if (gt === -1) break;
    spans.push([lt, gt + 1]);
    if (!decided) {
      const tag = html.slice(lt, gt + 1);
      const m = tag.match(/\bhref\s*=\s*["']([^"']*)["']/i)
        ?? tag.match(/\bhref\s*=\s*([^\s>]+)/i);
      if (m) {
        decided = true;
        try {
          const page = new URL(pageBase);
          const resolved = new URL(m[1].trim().replace(/&amp;/gi, '&'), page);
          resolved.hash = '';
          resolved.username = '';
          resolved.password = '';
          if (resolved.toString().length <= MAX_CRAWL_URL_CHARS && isSameSiteUrl(resolved, page)) {
            effective = resolved.toString();
          }
        } catch { /* malformed base: resolve against the page */ }
      }
    }
    i = gt + 1;
  }
  return { base: effective, baseTagSpans: spans };
}

export function extractLinks(
  html: string,
  base: string,
  limit = MAX_LINKS_PER_PAGE,
  opts?: { onDropped?: (href: string) => void },
): string[] {
  const links: string[] = [];
  const seenLinks = new Set<string>();
  const doc = documentBase(html, base);
  let spanIdx = 0;
  let match: RegExpExecArray | null;
  LINK_PATTERN.lastIndex = 0;
  while ((match = LINK_PATTERN.exec(html)) !== null) {
    // A <base> href is a resolution directive, not a link (ops 1453).
    while (spanIdx < doc.baseTagSpans.length && doc.baseTagSpans[spanIdx][1] <= match.index) spanIdx += 1;
    const span = doc.baseTagSpans[spanIdx];
    if (span && match.index >= span[0] && match.index < span[1]) continue;
    // Ops 1053: with no dropped-link listener keep the old fast
    // break; with one, keep scanning the (already size-capped) body
    // so links cut by the cap are reported instead of silent.
    if (links.length >= limit && !opts?.onDropped) break;
    const raw = (match[1] ?? match[2]).trim().replace(/&amp;/gi, '&');
    if (!raw || raw.startsWith('javascript:') || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('#')) continue;
    try {
      const resolved = new URL(raw, doc.base);
      resolved.hash = '';
      const href = resolved.toString();
      if (href.length > MAX_CRAWL_URL_CHARS) continue;
      if (seenLinks.has(href)) continue;
      if (links.length >= limit) {
        // Cut by the per-page cap. Not added to seenLinks (a link
        // farm must not grow the set past the cap); a repeated
        // dropped link re-reports and the caller dedupes.
        opts?.onDropped?.(href);
        continue;
      }
      seenLinks.add(href);
      links.push(href);
    } catch {
      // ignore malformed links
    }
  }
  return links;
}

/** Same site for sitemap fetches: identical host, or www/apex pair. */
export function isSameSiteHost(url: URL, root: URL): boolean {
  const key = (h: string) => h.toLowerCase().replace(/^www\./, '');
  return key(url.hostname) === key(root.hostname);
}

export function isSameOrigin(url: URL, root: URL): boolean {
  return url.host === root.host && url.protocol === root.protocol;
}

/**
 * Same site for following links/seeds (ops 1253): www/apex pair and
 * an http->https upgrade are the scanned site — the same identity
 * baseline scoping (scanHostKey), child-sitemap fetches and the
 * redirect guard already use. Strict-origin filtering silently
 * dropped every absolute www nav link (and www sitemap loc) when
 * the owner entered the apex root: a "completed" homepage-only
 * scan, and previously crawled pages purged after a nav switch to
 * absolute www URLs. An https->http downgrade, a subdomain, a
 * foreign host or a different port is still not this site.
 */
export function isSameSiteUrl(url: URL, root: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (root.protocol === 'https:' && url.protocol !== 'https:') return false;
  if (url.port !== root.port) return false;
  return isSameSiteHost(url, root);
}

export function isPrivateHost(hostname: string): boolean {
  return isPrivateHostname(hostname);
}

export function validateRootUrl(rawUrl: string): URL {
  if (rawUrl.length > MAX_CRAWL_URL_CHARS) {
    throw new Error(`Website URL must be at most ${MAX_CRAWL_URL_CHARS} characters`);
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid website URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Website URL must use http or https');
  }
  if (!url.hostname) throw new Error('Website URL must include a hostname');
  return url;
}

export function chunkText(text: string, size = 1200, overlap = 100): string[] {
  if (!text) return [];
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf(' ', end);
      if (boundary > start + size * 0.5) end = boundary;
    }
    chunks.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks.filter(c => c.length > 0);
}

export function fileNameForUrl(url: string, title: string): string {
  const parsed = new URL(url);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1] || '';
  const base = last.replace(/\.html?$/i, '') || (title ? title.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) : 'index');
  return `${base || 'page'}.html`;
}

function countStatus(statusByUrl: Map<string, ScannedPageStatus>, status: ScannedPageStatus): number {
  let count = 0;
  for (const value of statusByUrl.values()) {
    if (value === status) count += 1;
  }
  return count;
}

/** Host identity for baseline scoping: www and apex are one site. */
export function scanHostKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * One entry per URL. A crawled product page and its labelled product
 * record share a URL; diffing them separately made the last record
 * win the hash, so a changed page could read "unchanged" (stale
 * chunks kept) or flip updated/unchanged every scan.
 */
export function mergeDuplicatePages(pages: CrawlPage[]): CrawlPage[] {
  const byUrl = new Map<string, CrawlPage>();
  for (const page of pages) {
    const existing = byUrl.get(page.url);
    if (!existing) {
      byUrl.set(page.url, { ...page });
      continue;
    }
    if (page.text && !existing.text.includes(page.text)) {
      existing.text = existing.text ? `${existing.text}\n\n${page.text}` : page.text;
    }
    if (!existing.title && page.title) existing.title = page.title;
    if (page.textTruncated) existing.textTruncated = true;
    existing.depth = Math.min(existing.depth, page.depth);
  }
  return [...byUrl.values()];
}

export interface CrawlDetailedResult {
  pages: CrawlPage[];
  /** Non-fatal warnings to surface to the user (e.g. product-feed truncation). */
  warnings: string[];
  /** URLs encountered (queued), including failed and over-limit ones. */
  discovered: number;
  /** Fetches that failed without proving the page is gone. */
  failures: number;
  /** URLs that answered 404/410: absence is proven, sweep may proceed. */
  gone: number;
  /** True when a budget (deadline/text cap) cut the crawl short: absence
   *  in this crawl is NOT proof a baseline page is deleted. */
  truncated: boolean;
}

interface QueueItem { url: string; depth: number; priority: number; seq: number }

/** Binary max-heap by (priority desc, depth asc, insertion order).
 *  Replaces re-sorting the whole queue every batch of 4 (P1-2). */
export class CrawlQueue {
  private heap: QueueItem[] = [];
  private seq = 0;
  get size(): number { return this.heap.length; }
  private before(a: QueueItem, b: QueueItem): boolean {
    if (a.priority !== b.priority) return a.priority > b.priority;
    if (a.depth !== b.depth) return a.depth < b.depth;
    return a.seq < b.seq;
  }
  push(url: string, depth: number, priority: number): void {
    const item: QueueItem = { url, depth, priority, seq: this.seq++ };
    const heap = this.heap;
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.before(heap[i], heap[parent])) break;
      [heap[i], heap[parent]] = [heap[parent], heap[i]];
      i = parent;
    }
  }
  pop(): QueueItem | undefined {
    const heap = this.heap;
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let best = i;
        if (left < heap.length && this.before(heap[left], heap[best])) best = left;
        if (right < heap.length && this.before(heap[right], heap[best])) best = right;
        if (best === i) break;
        [heap[i], heap[best]] = [heap[best], heap[i]];
        i = best;
      }
    }
    return top;
  }
}

export class WebsiteScannerService {
  // Global (per-process) scan semaphore + per-tenant single-flight
  // (P1-3): parallel startScan calls used to run unbounded concurrent
  // crawls because cancelRunning only flips a DB flag. One scanner
  // instance serves the API process and one the orchestrator, so
  // instance state is the process cap. Cross-process exclusion still
  // needs a DB lease (P2-7, not in this batch).
  private activeScans = 0;
  private scanWaiters: Array<() => void> = [];
  private tenantChains = new Map<string, Promise<void>>();
  private allowShrinkScans = new Set<string>();

  constructor(
    private deps: ScannerDeps,
    private options: ScannerOptions = {},
  ) {}

  private async acquireScanSlot(): Promise<() => void> {
    const max = Math.max(1, Math.min(8, this.options.maxConcurrentScans || DEFAULT_MAX_CONCURRENT_SCANS));
    if (this.activeScans >= max) {
      if (this.scanWaiters.length >= 100) {
        throw new Error('Scan queue is full right now; please retry in a few minutes.');
      }
      await new Promise<void>((resolve) => this.scanWaiters.push(resolve));
    }
    this.activeScans += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeScans -= 1;
      this.scanWaiters.shift()?.();
    };
  }

  /** Serialize scans per tenant; other tenants proceed in parallel. */
  private async withTenantLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tenantChains.get(tenantId) || Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const chain = previous.then(() => mine);
    this.tenantChains.set(tenantId, chain);
    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.tenantChains.get(tenantId) === chain) this.tenantChains.delete(tenantId);
    }
  }

  startScan(tenantId: string, rootUrl: string, opts: ScanStartOptions = {}): WebsiteScan {
    if (isPrivateHost(validateRootUrl(rootUrl).hostname) && !this.options.allowPrivateHosts) {
      throw new Error('Local and private network addresses are not allowed');
    }
    const url = validateRootUrl(rootUrl);
    url.hash = '';
    if (url.pathname !== '/' && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }
    const normalized = url.toString();

    this.deps.scanRepo.cancelRunning(tenantId);

    const maxDepth = Math.max(1, Math.min(5, opts.maxDepth || this.options.defaultMaxDepth || 3));
    const pageLimit = Math.max(1, Math.min(500, opts.pageLimit || this.options.defaultPageLimit || 50));
    const scan = this.deps.scanRepo.create({
      tenantId,
      rootUrl: normalized,
      crawlMode: opts.crawlMode || 'discover',
      schedule: opts.schedule || 'manual',
      maxDepth,
      pageLimit,
      nextScanAt: computeNextScanAt(opts.schedule || 'manual'),
    });

    if (opts.allowShrink) this.allowShrinkScans.add(scan.id);
    void this.runScan(scan.id).catch(() => {
      const latest = this.deps.scanRepo.findById(scan.id);
      if (latest && latest.status === 'queued') {
        this.deps.scanRepo.markFailed(scan.id, 'Scan failed before starting', tenantId);
      }
    });

    return scan;
  }

  async runScan(scanId: string): Promise<WebsiteScan> {
    const scan = this.deps.scanRepo.findById(scanId);
    if (!scan) throw new Error(`Scan ${scanId} not found`);
    if (scan.status === 'cancelled') return scan;
    // Tenant lock first, then the global slot, so a queued same-tenant
    // scan never holds a global slot while waiting (no deadlock).
    return this.withTenantLock(scan.tenantId, async () => {
      let release: (() => void) | undefined;
      try {
        release = await this.acquireScanSlot();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.deps.scanRepo.markFailed(scanId, message, scan.tenantId);
        return this.deps.scanRepo.findById(scanId)!;
      }
      try {
        return await this.runScanLocked(scanId);
      } finally {
        release();
      }
    });
  }

  private async runScanLocked(scanId: string): Promise<WebsiteScan> {
    const scan = this.deps.scanRepo.findById(scanId);
    if (!scan) throw new Error(`Scan ${scanId} not found`);
    if (scan.status === 'cancelled') return scan;

    // Conditional claim: another process/tick may already own this
    // scan (or it was cancelled / is not due). Losing the claim is
    // not an error — return the current row without crawling.
    if (!this.deps.scanRepo.markRunning(scanId, { tenantId: scan.tenantId })) {
      return this.deps.scanRepo.findById(scanId)!;
    }

    try {
      const detailed = await this.crawlDetailed(scan, (progress) => {
        // Live, measured counts while crawling — the dashboard used to
        // sit at 0% for the whole scan because counts were only
        // written at completion.
        try {
          this.deps.scanRepo.setCounts(scanId, {
            pagesDiscovered: progress.discovered,
            pagesScanned: progress.pages.length,
          }, scan.tenantId);
        } catch { /* progress is best-effort */ }
      });
      const crawled = mergeDuplicatePages(detailed.pages);
      const current = this.deps.scanRepo.findById(scanId);
      if (!current || current.status === 'cancelled') return current!;
      const statusByUrl = this.diffAgainstBaseline(scan.tenantId, crawled, scan.rootUrl);
      // A partial crawl must not mark baseline pages deleted either:
      // once marked, the next scan's baseline excludes them and their
      // chunks could never be swept. Keep them in the baseline until
      // a complete crawl proves deletion.
      if (!this.canSweepDeletedPages(scan, crawled, statusByUrl, detailed.failures + (detailed.truncated ? 1 : 0))) {
        for (const [url, status] of [...statusByUrl.entries()]) {
          if (status === 'deleted') statusByUrl.delete(url);
        }
      }
      // Record-count shrink guard (D20): a crawl seeing less than
      // half the baseline pages/products is a broken deploy or bot
      // wall until the owner says otherwise — keep old knowledge,
      // alert on the scan, sync nothing.
      if (!this.allowShrinkScans.has(scan.id)) {
        const baseline = this.deps.pageRepo.listLatestByTenant(scan.tenantId)
          .filter((pg) => pg.status !== 'deleted' && scanHostKey(pg.url) === scanHostKey(scan.rootUrl));
        const countProducts = (texts: string[]) => texts
          .reduce((n, t) => n + (t.match(/^Product:/gim) || []).length, 0);
        const verdicts = [
          evaluateShrinkGuard({ previous: baseline.length, current: crawled.length, kind: 'pages' }),
          evaluateShrinkGuard({
            previous: countProducts(baseline.map((pg) => pg.content || '')),
            current: countProducts(crawled.map((pg) => pg.text)),
            kind: 'products',
          }),
        ];
        const blocked = verdicts.find((v) => v.blocked);
        if (blocked) {
          this.deps.scanRepo.markFailed(scanId, blocked.alert!, scan.tenantId);
          return this.deps.scanRepo.findById(scanId)!;
        }
      }
      this.allowShrinkScans.delete(scan.id);
      const completeCrawl = scan.crawlMode !== 'update'
        && detailed.failures === 0 && !detailed.truncated
        && crawled.filter((pg) => !/^Product:/m.test(pg.text)).length < scan.pageLimit;
      const sync = await this.syncKnowledgeBase(scan, crawled, statusByUrl, {
        completeCrawl,
        textTruncatedUrls: crawled.filter((pg) => pg.textTruncated).map((pg) => pg.url),
      });
      // Ops 0353: persist the baseline only AFTER sync, and never for
      // pages sync could not fully index (chunk-budget truncation).
      // Persisting first advanced those pages' hash to the new content
      // while their old/partial chunks stayed live; the next rescan
      // diffed them 'unchanged' and stale facts served forever.
      // Leaving them unpersisted makes the next rescan retry them.
      const persistStatus = sync.incompleteUrls.length > 0
        ? new Map([...statusByUrl].filter(([url]) => !sync.incompleteUrls.includes(url)))
        : statusByUrl;
      this.persistPageStates(scan, persistStatus, crawled);
      const chunksIndexed = sync.chunksWritten;
      const chunksSwept = this.sweepDeletedPages(scan, crawled, statusByUrl);
      if (chunksIndexed > 0 || chunksSwept > 0) {
        try { this.deps.onKnowledgeChanged?.(scan.tenantId); } catch { /* cache TTL will expire */ }
      }
      // Typed catalogue writer (fasttrack dec30): same crawled
      // typed records, written as rows so chat quotes never
      // re-parse chunk text. Only pages this crawl actually
      // read; writeCatalogueScan stales only touched products,
      // so a partial crawl cannot wipe the rest.
      try {
        // Awaited (group D jan2): the async-pool writer must land
        // before the scan reports complete, and its rejection
        // stays best-effort here instead of an unhandled promise.
        await this.deps.onCatalogueScan?.(
          scan.tenantId,
          crawled.map((pg) => ({ url: pg.url, text: pg.text })));
      } catch { /* catalogue is best-effort; KB sync already landed */ }
      if (chunksIndexed === 0 && this.deps.chunkRepo.countByTenant(scan.tenantId) === 0) {
        throw new Error(
          `Scan of ${scan.rootUrl} produced 0 chunks from ${crawled.length} page(s): ` +
          'no indexable text was found, so the assistant has no knowledge from this site yet.',
        );
      }

      const counts = {
        // Discovered = URLs encountered; scanned = unique pages read.
        // They differ when links exceed the page limit or fetches fail.
        pagesDiscovered: Math.max(detailed.discovered, crawled.length),
        pagesScanned: crawled.length,
        pagesUnchanged: countStatus(statusByUrl, 'unchanged'),
        pagesAdded: countStatus(statusByUrl, 'added'),
        pagesUpdated: countStatus(statusByUrl, 'updated'),
        pagesDeleted: countStatus(statusByUrl, 'deleted'),
        pagesIndexed: countStatus(statusByUrl, 'added') + countStatus(statusByUrl, 'updated'),
      };

      // Cancel during sync wins (ops 0953): the success path never
      // re-checked, so markCompleted resurrected a cancelled scan as
      // completed + rescheduled. Chunks already written stay; the
      // replacement scan (serialized by the tenant lock) re-syncs.
      const afterSync = this.deps.scanRepo.findById(scanId);
      if (!afterSync || afterSync.status === 'cancelled') return afterSync!;

      let brandTone: string | undefined;
      let primaryCtas: string[] = [];
      let confidenceScore: number | undefined;
      if (this.deps.brandExtractor) {
        try {
          const sample = crawled.slice(0, 8).map(p => p.text).join('\n').slice(0, 8000);
          const brandBudgetMs = Number.isFinite(this.options.brandTimeoutMs)
            && (this.options.brandTimeoutMs as number) > 0
            ? (this.options.brandTimeoutMs as number)
            : DEFAULT_BRAND_TIMEOUT_MS;
          const intelligence = await raceTimeout(
            this.deps.brandExtractor.extract(sample), brandBudgetMs,
          );
          if (intelligence !== TIMED_OUT) {
            brandTone = intelligence.brandTone;
            primaryCtas = intelligence.primaryCtas;
            confidenceScore = intelligence.confidenceScore;
          }
        } catch {
          // brand extraction is best-effort
        }
      }

      const beforeComplete = this.deps.scanRepo.findById(scanId);
      if (!beforeComplete || beforeComplete.status === 'cancelled') return beforeComplete!;

      this.deps.scanRepo.markCompleted(scanId, {
        counts,
        // Surface non-fatal warnings on the completed scan (shown in
        // the dashboard) instead of dropping them after the crawl.
        warning: (() => {
          const all = [...detailed.warnings, ...(sync.warning ? [sync.warning] : [])];
          return all.length > 0 ? `Warning: ${all.join(' ')}` : undefined;
        })(),
        brandTone,
        primaryCtas,
        confidenceScore,
        nextScanAt: computeNextScanAt(scan.schedule),
      }, scan.tenantId);
      return this.deps.scanRepo.findById(scanId)!;
    } catch (err) {
      // A scan cancelled/superseded mid-crawl keeps its cancelled
      // status; markFailed would overwrite it (and reschedule it).
      const current = this.deps.scanRepo.findById(scanId);
      if (current?.status === 'cancelled') return current;
      const message = err instanceof Error ? err.message : String(err);
      this.deps.scanRepo.markFailed(scanId, message, scan.tenantId);
      return this.deps.scanRepo.findById(scanId)!;
    }
  }

  async processDueScans(
    nowIso = new Date().toISOString(),
    limit = 20,
    onScanProgress?: DueScanProgressCallback,
  ): Promise<WebsiteScan[]> {
    // Un-stick scans left 'crawling' by a crash/deploy before listing
    // due work, or that tenant's recurring scan never runs again.
    try { this.deps.scanRepo.reclaimStaleCrawling(new Date(nowIso)); } catch { /* reclaim is best-effort per tick */ }
    const due = this.deps.scanRepo.listDueScans(nowIso, limit);
    const results: WebsiteScan[] = [];
    // Ops 0832: an observer must never break the scan pass.
    const notify = (phase: DueScanProgress['phase']) => {
      try { onScanProgress?.({ phase }); } catch { /* progress is best-effort */ }
    };
    for (const scan of due) {
      notify('started');
      try {
        results.push(await this.runScan(scan.id));
      } catch (err) {
        // Ops 0653 poison isolation: runScan can throw outside
        // runScanLocked's catch (row vanished after listDueScans,
        // findById/markFailed faulting with the DB). listDueScans is
        // oldest-first, so one such row headed every tick and aborted
        // the pass before scans 2..20 — every other tenant's due
        // rescan starved while the scheduler heartbeat stayed fresh.
        // Log + skip like the sibling drains (reminder/autopilot/
        // webhook per-item isolation); the row stays due, shows in
        // the due-scan backlog, and retries next tick.
        console.warn(
          `[Scanner] due scan ${scan.id} failed before settling, skipping: ${
            err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        notify('settled');
      }
    }
    return results;
  }

  private requestHeaders(acceptJson = false): Record<string, string> {
    // Normalized (ops 1632): junk locale threw inside fetch Headers
    // (CRLF) and junk currency became the cart_currency cookie value.
    const locale = normalizeCrawlLocale(this.options.locale || process.env.CRAWL_LOCALE);
    const currency = normalizeCrawlCurrency(this.options.currency || process.env.CRAWL_CURRENCY);
    const headers: Record<string, string> = {
      'User-Agent': 'BurFlowBot/1.0 (+https://burflow.com/bot)',
      Accept: acceptJson
        ? 'application/json'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': locale ? `${locale},en;q=0.5` : 'en-US,en;q=0.5',
    };
    if (currency) headers.Cookie = `cart_currency=${currency}; localization=${currency}`;
    return headers;
  }

  /** Priority for crawl order: products/collections/pricing first. */
  private urlPriority(url: string): number {
    let path = '';
    try { path = new URL(url).pathname.toLowerCase(); } catch { return 0; }
    if (path === '/' || path === '') return 100;
    if (/\/products?\//.test(path)) return 80;
    if (/\/(collections?|categor(y|ies)|shop|store)\//.test(path)) return 70;
    if (/(pricing|plans|services|about|faq|contact|features)/.test(path)) return 60;
    if (/(blog|news|press|author|tag|archive)/.test(path)) return 10;
    return 40;
  }

  /**
   * Sitemap URLs, capped and prioritised so a huge sitemap cannot eat
   * the whole scan: at most ~3/4 of the page budget, product/collection
   * URLs first. Homepage is always queued separately by crawl().
   */
  private async sitemapSeedUrls(
    root: URL,
    pageLimit: number,
    fetchImpl: typeof fetch,
    timeoutMs: number,
    deadlineAt?: number,
    isCancelled?: () => boolean,
  ): Promise<{ urls: string[]; incomplete: boolean; droppedUrls: string[]; capped: boolean }> {
    const cap = Math.max(5, Math.ceil(pageLimit * 0.75));
    const collected: string[] = [];
    // Ops 0853: the seed caps below (prioritised slice, 8 child
    // sitemaps, 1000 locs) were silent — a previously seeded page
    // pushed past a cap by site growth diffed 'deleted' and was swept
    // though it still exists and is still listed. droppedUrls are the
    // known URLs cut by the slice; capped means an unread remainder
    // whose URLs are unknown. The caller blocks the sweep only when
    // baseline knowledge is actually at stake.
    let capped = false;
    // Ops 0653: a sitemap (or child) that cannot be read proves
    // nothing about deletion — pages seeded only from it would diff
    // 'deleted' and be swept. Only 404/410 everywhere (genuinely no
    // sitemap) or a readable sitemap is complete; a 5xx/timeout/
    // bot-wall body is incomplete and the caller blocks the sweep.
    let incomplete = false;
    let rootUnreadable = false;
    // Sitemap URLs come from the scanned site (child sitemaps especially),
    // so they get the full fetchHtml treatment: assertPublicUrl on the
    // initial URL and every redirect hop, manual redirects, timeout, and
    // a capped body. redirect:'follow' + res.text() let a sitemap bounce
    // the scanner into private hosts or stream an unbounded body.
    const fetchText = (url: string) =>
      this.fetchHtmlDetailed(fetchImpl, url, timeoutMs, false, true, deadlineAt);
    const isSitemapXml = (xml: string) => /<(urlset|sitemapindex)[\s>]/i.test(xml);

    // Ops 1653: a <loc> value may be CDATA-wrapped — valid XML that
    // real sitemap generators emit
    // (<loc><![CDATA[https://shop.example/shipping]]></loc>). The
    // old '<'-in-inner filter dropped every such loc, so a CDATA
    // sitemap seeded nothing yet still read as a complete urlset:
    // sitemap-only pages were absent on a first scan and swept as
    // 'deleted' after a generator switch (silent-absence class).
    // Unwrap CDATA sections (content is literal, no entity decode);
    // any other markup inside <loc> still drops the loc.
    const locText = (inner: string): string | null => {
      const trimmed = inner.trim();
      if (trimmed.startsWith('<![CDATA[')) {
        let rest = trimmed;
        let text = '';
        while (rest.startsWith('<![CDATA[')) {
          const end = rest.indexOf(']]>', 9);
          if (end === -1) return null;
          text += rest.slice(9, end);
          rest = rest.slice(end + 3).trimStart();
        }
        return rest === '' ? text.trim() : null;
      }
      if (trimmed.includes('<')) return null;
      return trimmed.replace(/&amp;/gi, '&');
    };
    const parseLocs = (xml: string): string[] =>
      // Linear block scan, capped (old `<loc[^>]*>` regex quadratic
      // on unclosed-tag sitemaps up to the body cap).
      linearTagBlockInners(xml, 'loc', 1000)
        .map(locText)
        .filter((loc): loc is string => loc !== null && loc.length > 0)
        .filter((loc) => loc.length <= MAX_CRAWL_URL_CHARS);

    // Ops 1753: robots.txt `Sitemap:` directives are the standard
    // sitemaps.org discovery mechanism and the ONLY place many sites
    // declare their sitemap (custom paths, per-locale files, several
    // at once). Discovery tried three fixed paths only, so a
    // declared-only sitemap seeded nothing: first scans silently
    // missed sitemap-only pages, and a site that moved its sitemap
    // to a declared path answered 404 on every fixed path — read as
    // "genuinely no sitemap" (complete) — so its sitemap-only pages
    // diffed 'deleted' and were swept (silent-absence class).
    // Declared sitemaps are authoritative: every same-site one is
    // read (bounded), fixed paths remain the fallback when nothing
    // is declared or readable. A declared sitemap we cannot read
    // (non-404 failure, non-XML body, foreign host we must not GET)
    // is incomplete like an unreadable child sitemap (ops0653): its
    // pages are unknown, so absence proves nothing. An unreadable
    // robots.txt likewise cannot prove no sitemap is declared.
    const declared: string[] = [];
    if (!isCancelled?.()) {
      const robots = await fetchText(`${root.origin}/robots.txt`);
      if (!robots.text) {
        if (robots.status !== 404 && robots.status !== 410) rootUnreadable = true;
      } else {
        if (robots.bodyTruncated) incomplete = true;
        for (const line of robots.text.split('\n')) {
          const m = line.match(/^\s*sitemap\s*:\s*(\S+)/i);
          if (!m) continue;
          let parsed: URL;
          try {
            parsed = new URL(m[1], root.origin);
          } catch { continue; }
          parsed.hash = '';
          parsed.username = '';
          parsed.password = '';
          // A stale http:// declaration on an https site names the
          // same sitemap; read its https twin instead of dropping
          // the seeds (never the reverse downgrade).
          if (root.protocol === 'https:' && parsed.protocol === 'http:'
            && !parsed.port && isSameSiteHost(parsed, root)) {
            parsed.protocol = 'https:';
          }
          const href = parsed.toString();
          if (href.length > MAX_CRAWL_URL_CHARS || declared.includes(href)) continue;
          if (!isSameSiteUrl(parsed, root)) { incomplete = true; continue; }
          if (declared.length >= 8) { capped = true; continue; }
          declared.push(href);
        }
      }
    }
    const candidates: Array<{ url: string; declared: boolean }> = [
      ...declared.map((url) => ({ url, declared: true })),
      ...['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml']
        .map((path) => `${root.origin}${path}`)
        .filter((url) => !declared.includes(url))
        .map((url) => ({ url, declared: false })),
    ];

    for (const candidate of candidates) {
      if (isCancelled?.()) break;
      // Fixed paths are fallback only; declared sitemaps are all
      // read, each may list pages the others do not.
      if (!candidate.declared && collected.length > 0) break;
      if (candidate.declared && collected.length >= 1000) { capped = true; break; }
      const { text: xml, status, bodyTruncated } = await fetchText(candidate.url);
      if (!xml) {
        if (status !== 404 && status !== 410) {
          if (candidate.declared) incomplete = true;
          else rootUnreadable = true;
        }
        continue;
      }
      if (!isSitemapXml(xml)) {
        if (candidate.declared) incomplete = true;
        else rootUnreadable = true;
        continue;
      }
      // Ops 0753: a size-capped sitemap body may have cut locs (or
      // child sitemaps) off the tail — same incomplete verdict as a
      // failed read, or sitemap-only pages beyond the cap get swept.
      if (bodyTruncated) incomplete = true;
      // One past the cap, so an overflowing index is detected instead
      // of silently losing its tail children (ops0853).
      const rawChildBlocks = linearTagBlockInners(xml, 'sitemap', 101);
      if (rawChildBlocks.length > 100) capped = true;
      const rawChildSitemaps = rawChildBlocks.slice(0, 100)
        .map((inner) => parseLocs(inner)[0])
        .filter((loc): loc is string => Boolean(loc));
      const childSitemaps = rawChildSitemaps
        // P2-2: same-site (host or www/apex) check BEFORE fetching a
        // child sitemap — a sitemap index must not make BurFlow GET
        // arbitrary third-party URLs.
        .filter((child) => {
          try {
            const parsed = new URL(child);
            return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
              && isSameSiteHost(parsed, root);
          } catch { return false; }
        });
      if (rawChildSitemaps.length > 0) {
        const rank = (u: string) => /product/i.test(u) ? 0 : /collection|categor/i.test(u) ? 1 : /page/i.test(u) ? 2 : 3;
        childSitemaps.sort((a, b) => rank(a) - rank(b));
        if (childSitemaps.length > 8) capped = true;
        for (const [childIndex, child] of childSitemaps.slice(0, 8).entries()) {
          if (collected.length >= 1000) {
            if (childIndex < Math.min(childSitemaps.length, 8)) capped = true;
            break;
          }
          if (isCancelled?.()) break;
          const { text: childXml, status: childStatus, bodyTruncated: childTruncated } = await fetchText(child);
          if (childXml && isSitemapXml(childXml)) {
            const childLocs = parseLocs(childXml);
            if (childLocs.length > 1000 - collected.length
              || linearTagBlockInners(childXml, 'loc', 1001).length > 1000) capped = true;
            collected.push(...childLocs.slice(0, 1000 - collected.length));
            if (childTruncated) incomplete = true;
          } else if (childStatus !== 404 && childStatus !== 410) incomplete = true;
        }
      } else {
        if (linearTagBlockInners(xml, 'loc', 1001).length > 1000) capped = true;
        collected.push(...parseLocs(xml).slice(0, 1000));
      }
    }

    // A readable sitemap from a fallback path supersedes an earlier
    // path's failure; no readable sitemap + a non-404 failure is not
    // proof the sitemap (and its seeded pages) are gone.
    if (collected.length === 0 && rootUnreadable) incomplete = true;
    const prioritised = [...new Set(collected)]
      .filter((u) => {
        try {
          const parsed = new URL(u);
          return isSameSiteUrl(parsed, root) && !NON_HTML_EXTENSIONS.test(parsed.pathname);
        } catch { return false; }
      })
      .sort((a, b) => this.urlPriority(b) - this.urlPriority(a));
    return {
      urls: prioritised.slice(0, cap),
      incomplete,
      droppedUrls: prioritised.slice(cap),
      capped,
    };
  }

  async crawl(scan: WebsiteScan): Promise<CrawlPage[]> {
    return (await this.crawlDetailed(scan)).pages;
  }

  async crawlDetailed(
    scan: WebsiteScan,
    onProgress?: (progress: { pages: CrawlPage[]; discovered: number; failures: number }) => void,
  ): Promise<CrawlDetailedResult> {
    const root = new URL(scan.rootUrl);
    const fetchImpl = this.options.fetchImpl || globalThis.fetch;
    const timeoutMs = this.options.timeoutMs || 10_000;
    const concurrency = Math.min(Math.max(this.options.concurrency || 4, 1), 8);
    // P1-3 total budgets: wall-clock deadline (scales with page limit,
    // hard-capped), total extracted text, bounded queue/seen.
    const deadlineMs = this.options.scanDeadlineMs
      || Math.min(600_000, Math.max(120_000, 120_000 + scan.pageLimit * 1_000));
    const deadlineAt = Date.now() + deadlineMs;
    const maxTotalTextChars = this.options.maxTotalTextChars || MAX_TOTAL_TEXT_CHARS;
    const seenCap = Math.max(50, Math.min(2_500, scan.pageLimit * QUEUE_CAP_MULTIPLE));
    const warnings: string[] = [];
    let truncated = false;
    let textSlicedPages = 0;
    let bodyTruncatedPages = 0;
    let totalTextChars = 0;
    const remainingMs = () => deadlineAt - Date.now();

    const seen = new Set<string>();
    const queue = new CrawlQueue();
    const normalizeCrawlUrl = (u: string): string => {
      try {
        const parsed = new URL(u);
        if (parsed.pathname !== '/') parsed.pathname = parsed.pathname.replace(/\/+$/, '');
        return parsed.toString();
      } catch { return u; }
    };
    // Ops 0953: the seenCap refusal was silent — a baseline page
    // linked after a flood of dead links was dropped by our own
    // queue budget, never fetched, diffed 'deleted' and swept when
    // the dead links answered 404 and the crawl stayed under
    // pageLimit. Record only refused URLs that are baseline pages
    // (bounded by the baseline; loaded lazily on first refusal so
    // ordinary scans pay nothing) and block the sweep below.
    let baselineUrls: Set<string> | null = null;
    const ensureBaselineUrls = (): Set<string> => {
      if (baselineUrls === null) {
        baselineUrls = new Set<string>();
        try {
          for (const pg of this.deps.pageRepo.listLatestByTenant(scan.tenantId)) {
            if (pg.status !== 'deleted'
              && scanHostKey(pg.url) === scanHostKey(scan.rootUrl)
              // Product records refresh via the feed (ops0553).
              && !/^Product:/m.test(pg.content || '')) {
              baselineUrls.add(normalizeCrawlUrl(pg.url));
            }
          }
        } catch { /* baseline unreadable — keep the old silent path */ }
      }
      return baselineUrls;
    };
    const queueCapDroppedBaseline = new Set<string>();
    // Ops 1053: same silent-absence class one level up — the
    // per-page link cap (MAX_LINKS_PER_PAGE) cut links before they
    // ever reached enqueue(), so a baseline page linked only beyond
    // the 500th link on its sole linking page diffed 'deleted' and
    // swept when the links ahead of it answered 404, the queue cap
    // was not hit and the crawl stayed under pageLimit.
    const linkCapDroppedBaseline = new Set<string>();
    // Ops 1153: same class at the depth boundary — links on a page
    // at depth == maxDepth were never extracted, so a restructure
    // nesting a baseline page one level deeper left it unqueued
    // though still linked, diffed 'deleted' and swept with no
    // warning. Boundary links are now read (never queued) and
    // baseline pages among them block the sweep below.
    const depthCapDroppedBaseline = new Set<string>();
    const enqueue = (url: string, depth: number) => {
      if (url.length > MAX_CRAWL_URL_CHARS) return;
      if (seen.has(url)) return;
      if (seen.size >= seenCap) {
        const normalized = normalizeCrawlUrl(url);
        if (ensureBaselineUrls().has(normalized)) queueCapDroppedBaseline.add(normalized);
        return;
      }
      seen.add(url);
      queue.push(url, depth, this.urlPriority(url));
    };
    // Homepage always first; sitemap seeds are capped/prioritised.
    enqueue(scan.rootUrl, 0);
    let sitemapDroppedUrls: string[] = [];
    let sitemapCapped = false;
    if (scan.maxDepth > 0) {
      const sitemap = await this.sitemapSeedUrls(
        root, scan.pageLimit, fetchImpl, timeoutMs, deadlineAt,
        () => this.deps.scanRepo.findById(scan.id)?.status === 'cancelled',
      );
      sitemapDroppedUrls = sitemap.droppedUrls;
      sitemapCapped = sitemap.capped;
      for (const seed of sitemap.urls) enqueue(seed, 1);
      if (sitemap.incomplete) {
        // Only warn/block when previous knowledge is at stake; a
        // first scan of a sitemap-less-but-erroring site stays silent
        // (same rule as the ops0553 product feed).
        let hasBaseline = false;
        try {
          hasBaseline = this.deps.pageRepo.listLatestByTenant(scan.tenantId)
            .some((pg) => pg.status !== 'deleted'
              && scanHostKey(pg.url) === scanHostKey(scan.rootUrl));
        } catch { /* baseline unreadable — keep the old silent path */ }
        if (hasBaseline) {
          truncated = true;
          warnings.push(
            'Sitemap could not be read this scan; previous page knowledge was kept ' +
            'and the sitemap will be retried on the next scan.',
          );
        }
      }
    }
    const pages: CrawlPage[] = [];
    const failures = new Map<string, string>();
    let goneCount = 0;

    while (queue.size > 0 && pages.length < scan.pageLimit) {
      // A scan cancelled/superseded mid-crawl stops at the next batch
      // instead of burning the full crawl (and, with per-tenant
      // single-flight, blocking its replacement scan).
      if (this.deps.scanRepo.findById(scan.id)?.status === 'cancelled') {
        truncated = true;
        break;
      }
      if (remainingMs() <= 0) {
        truncated = true;
        warnings.push(
          `Scan stopped at its ${Math.round(deadlineMs / 1000)}s time budget after ${pages.length} page(s); ` +
          'the rest of the site was not read this scan.',
        );
        break;
      }
      if (totalTextChars >= maxTotalTextChars) {
        truncated = true;
        warnings.push(
          `Scan stopped at its text budget (${maxTotalTextChars} characters) after ${pages.length} page(s); ` +
          'the rest of the site was not read this scan.',
        );
        break;
      }
      const batch: QueueItem[] = [];
      while (batch.length < Math.min(concurrency, scan.pageLimit - pages.length)) {
        const item = queue.pop();
        if (!item) break;
        batch.push(item);
      }
      if (batch.length === 0) break;
      const fetched = await Promise.all(batch.map(async (item) => {
        try {
          const result = await this.fetchHtmlDetailed(fetchImpl, item.url, timeoutMs, false, false, deadlineAt);
          const html = result.text;
          if (html === null) {
            // 404/410 proves the page is gone; a block, timeout or
            // server error proves nothing and must block the sweep.
            if (result.status === 404 || result.status === 410) goneCount += 1;
            else failures.set(item.url, result.status ? `HTTP ${result.status}` : 'unreachable or non-HTML');
            return null;
          }
          const visible = cleanHtml(html);
          const structured = extractJsonLdText(html);
          // Ops 1353: a redirected page's identity is its final URL,
          // not the queued alias. Storing the alias and resolving
          // relative links against it queued wrong paths (404 =
          // proven gone), so a section move behind a redirect
          // (/guides 301 -> /help/, relative "shipping") left the
          // still-live /help/shipping absent, diffed 'deleted' and
          // swept with no warning; linking both alias and final URL
          // also stored the same page twice. The redirect guard has
          // already proven the final URL is this same site.
          const pageUrl = result.finalUrl ?? item.url;
          if (pageUrl !== item.url) seen.add(pageUrl);
          const page: CrawlPage = {
            url: pageUrl,
            ...(pageUrl !== item.url ? { requestedUrl: item.url } : {}),
            title: extractTitle(html),
            text: structured
              ? (visible ? `${visible}\n\n${structured}` : structured)
              : visible,
            depth: item.depth,
            // Ops 0753: a body sliced at the size cap (or cut by a
            // mid-body stream error) never read the tail — reuse the
            // ops0453 textTruncated path so previous chunks survive
            // and the baseline does not advance past the partial read.
            ...(result.bodyTruncated ? { textTruncated: true } : {}),
          };
          if (result.bodyTruncated) bodyTruncatedPages += 1;
          // Ops 1153: at the depth boundary, still read the links
          // (the body is already in hand) so a baseline page linked
          // only from here is recorded instead of silently absent;
          // nothing past the boundary is queued.
          const atDepthLimit = item.depth >= scan.maxDepth;
          for (const link of extractLinks(html, pageUrl, MAX_LINKS_PER_PAGE, {
            onDropped: (href) => {
              let parsed: URL;
              try { parsed = new URL(href); } catch { return; }
              if (!isSameSiteUrl(parsed, root)) return;
              if (NON_HTML_EXTENSIONS.test(parsed.pathname)) return;
              const normalized = normalizeCrawlUrl(parsed.toString());
              if (ensureBaselineUrls().has(normalized)) {
                (atDepthLimit ? depthCapDroppedBaseline : linkCapDroppedBaseline).add(normalized);
              }
            },
          })) {
            let parsed: URL;
            try { parsed = new URL(link); } catch { continue; }
            if (!isSameSiteUrl(parsed, root)) continue;
            if (NON_HTML_EXTENSIONS.test(parsed.pathname)) continue;
            if (atDepthLimit) {
              const normalized = normalizeCrawlUrl(parsed.toString());
              if (ensureBaselineUrls().has(normalized)) depthCapDroppedBaseline.add(normalized);
              continue;
            }
            enqueue(parsed.toString(), item.depth + 1);
          }
          return page;
        } catch (err) {
          failures.set(item.url, err instanceof Error ? err.message : String(err));
          return null;
        }
      }));

      for (const page of fetched) {
        if (page && page.text.trim()) {
          const room = maxTotalTextChars - totalTextChars;
          if (room <= 0) { truncated = true; continue; }
          if (page.text.length > room) {
            page.text = page.text.slice(0, room);
            page.textTruncated = true;
            textSlicedPages += 1;
            truncated = true;
          }
          totalTextChars += page.text.length;
          pages.push(page);
        } else if (page) failures.set(page.url, 'no readable text');
      }
      onProgress?.({ pages: mergeDuplicatePages(pages), discovered: seen.size, failures: failures.size });
    }

    // Ops 0453: a slice on the last page(s) previously produced no
    // warning at all (the budget warnings above only fire when the
    // loop re-enters), so a scan that deleted tail facts looked clean.
    if (textSlicedPages > 0) {
      warnings.push(
        `Scan hit its text budget (${maxTotalTextChars} characters): ${textSlicedPages} page(s) ` +
        'were read only in part; their previous knowledge was kept where it existed ' +
        'and they will be retried on the next scan.',
      );
    }
    // Ops 0753: partial bodies also mean tail links were never seen,
    // so absence in this crawl proves nothing — block the sweep too.
    if (bodyTruncatedPages > 0) {
      truncated = true;
      warnings.push(
        `${bodyTruncatedPages} page(s) exceeded the scanner's per-page size limit or could ` +
        'not be read in full and were read only in part; their previous knowledge was kept ' +
        'where it existed and they will be retried on the next scan.',
      );
    }

    // Ops 0853: seed-cap absence proves nothing. Block the sweep
    // only when a baseline page is actually missing from this crawl
    // AND was cut by the seed slice (known dropped URL) or may sit in
    // the unread sitemap remainder (capped). A baseline page that was
    // link-discovered anyway, or genuinely removed from the sitemap,
    // does not block — large sites keep sweeping real deletions.
    if (sitemapDroppedUrls.length > 0 || sitemapCapped) {
      const normalizeSeedUrl = (u: string): string => {
        try {
          const parsed = new URL(u);
          if (parsed.pathname !== '/') parsed.pathname = parsed.pathname.replace(/\/+$/, '');
          return parsed.toString();
        } catch { return u; }
      };
      const dropped = new Set(sitemapDroppedUrls.map(normalizeSeedUrl));
      const crawledUrls = new Set(pages.map((pg) => normalizeSeedUrl(pg.url)));
      let seedCapAtStake = false;
      try {
        seedCapAtStake = this.deps.pageRepo.listLatestByTenant(scan.tenantId)
          .some((pg) => pg.status !== 'deleted'
            && scanHostKey(pg.url) === scanHostKey(scan.rootUrl)
            // Product records refresh via the feed (ops0553), which
            // has not run yet at this point — not a seed-cap stake.
            && !/^Product:/m.test(pg.content || '')
            && !crawledUrls.has(normalizeSeedUrl(pg.url))
            && (sitemapCapped || dropped.has(normalizeSeedUrl(pg.url))));
      } catch { /* baseline unreadable — keep the old silent path */ }
      if (seedCapAtStake) {
        truncated = true;
        warnings.push(
          'Sitemap is larger than the scanner seed budget for this scan; ' +
          'previous page knowledge was kept for pages beyond the budget ' +
          'and they will be retried on the next scan.',
        );
      }
    }

    // Ops 0953: queue-cap absence proves nothing either. Block the
    // sweep only when a refused URL is a baseline page missing from
    // this crawl; a genuinely unlinked page still sweeps and a first
    // scan (no baseline) stays silent.
    if (queueCapDroppedBaseline.size > 0) {
      const crawledUrls = new Set(pages.map((pg) => normalizeCrawlUrl(pg.url)));
      if ([...queueCapDroppedBaseline].some((u) => !crawledUrls.has(u))) {
        truncated = true;
        warnings.push(
          'Link queue budget for this scan was reached before every linked page ' +
          'could be queued; previous page knowledge was kept for pages beyond ' +
          'the queue budget and they will be retried on the next scan.',
        );
      }
    }

    // Ops 1053: per-page link-cap absence proves nothing either.
    // Block the sweep only when a link cut by the cap is a baseline
    // page missing from this crawl; a genuinely unlinked page still
    // sweeps and a first scan (no baseline) stays silent.
    if (linkCapDroppedBaseline.size > 0) {
      const crawledUrls = new Set(pages.map((pg) => normalizeCrawlUrl(pg.url)));
      if ([...linkCapDroppedBaseline].some((u) => !crawledUrls.has(u))) {
        truncated = true;
        warnings.push(
          'A page on this site links to more pages than the per-page link limit ' +
          'for this scan, so some linked pages could not be queued; previous ' +
          'page knowledge was kept for pages beyond the per-page link limit ' +
          'and they will be retried on the next scan.',
        );
      }
    }

    // Ops 1153: depth-cap absence proves nothing either. Block
    // the sweep only when a baseline page linked from a boundary
    // page is missing from this crawl; a page also seeded by the
    // sitemap (crawled anyway) or genuinely unlinked does not
    // block, and a first scan stays silent.
    if (depthCapDroppedBaseline.size > 0) {
      const crawledUrls = new Set(pages.map((pg) => normalizeCrawlUrl(pg.url)));
      if ([...depthCapDroppedBaseline].some((u) => !crawledUrls.has(u))) {
        truncated = true;
        warnings.push(
          'Some previously scanned pages are now linked deeper than the crawl depth limit ' +
          'for this scan, so they could not be read; previous page knowledge was kept ' +
          'for pages beyond the crawl depth limit and they will be retried on the next scan.',
        );
      }
    }

    if (pages.length === 0) {
      const sample = Array.from(failures.entries()).slice(0, 3)
        .map(([url, reason]) => `${url}: ${reason}`).join('; ');
      throw new Error(sample ? `No pages could be crawled (${sample})` : 'No pages could be crawled');
    }

    // Shopify-style product feed: labelled product records with exact
    // prices/variants/availability, in addition to crawled pages.
    // Ops 0553: feed incompleteness must reach the deleted-page
    // sweep. A transient feed failure (or records past the 100 cap)
    // previously left failures/truncated untouched, so baseline
    // product records absent from this scan diffed 'deleted' and
    // their chunks were purged even though the products still
    // exist. Only a feed that answered 404/410 proves removal; a
    // site that never had product records stays silent as before.
    let hadProductRecords = false;
    try {
      hadProductRecords = this.deps.pageRepo.listLatestByTenant(scan.tenantId)
        .some((pg) => pg.status !== 'deleted'
          && scanHostKey(pg.url) === scanHostKey(scan.rootUrl)
          && /^Product:/m.test(pg.content || ''));
    } catch { /* baseline unreadable — keep the old silent path */ }
    let feedStatus: number | undefined;
    let feedRead = false;
    try {
      const feedResult = remainingMs() > 0
        ? await this.fetchHtmlDetailed(
          fetchImpl, `${root.origin}/products.json?limit=250`, timeoutMs, true, false, deadlineAt,
        )
        : { text: null, bodyTruncated: false };
      feedStatus = feedResult.status;
      const feedText = feedResult.text;
      // Ops 0753: a size-capped feed body is an unread feed, not a
      // smaller catalogue — fall through to the kept-knowledge path.
      if (feedText && !feedResult.bodyTruncated && feedText.trim().startsWith('{')) {
        const parsed = JSON.parse(feedText);
        if (parsed && Array.isArray(parsed.products)) {
          feedRead = true;
          const currency = normalizeCrawlCurrency(this.options.currency || process.env.CRAWL_CURRENCY);
          const allRecords = formatShopifyProducts(parsed, root.origin, currency);
          const records = allRecords.slice(0, 100);
          if (allRecords.length > records.length) {
            truncated = true;
            warnings.push(
              `Product feed truncated: indexed the first ${records.length} of ${allRecords.length} products ` +
              `from /products.json; ${allRecords.length - records.length} product(s) were not indexed.` +
              (allRecords.length >= 250
                ? ' The feed page was full (250), so more products may exist beyond it.'
                : ''),
            );
          }
          for (const record of records) {
            pages.push({ url: record.url, title: record.title, text: record.content, depth: 1 });
          }
        }
      }
    } catch { /* malformed feed — handled as unread below */ }
    if (!feedRead && hadProductRecords && feedStatus !== 404 && feedStatus !== 410) {
      truncated = true;
      warnings.push(
        'Product feed could not be read this scan' +
        (feedStatus ? ` (HTTP ${feedStatus})` : '') +
        '; previous product knowledge was kept and the feed will be retried on the next scan.',
      );
    }

    if (scan.crawlMode === 'update') {
      const existing = this.deps.pageRepo.listLatestByTenant(scan.tenantId);
      const existingUrls = new Set(existing.map(p => p.url));
      // Product records always refresh (prices change); pages only when
      // already known, matching update-mode semantics. Ops 1353: a page
      // known under its redirect alias is already known — keep it under
      // the alias identity update mode has always refreshed, instead of
      // dropping the refresh (or minting a duplicate final-URL page).
      const kept = pages
        .map(p => (!existingUrls.has(p.url) && p.requestedUrl && existingUrls.has(p.requestedUrl)
          ? { ...p, url: p.requestedUrl }
          : p))
        .filter(p => existingUrls.has(p.url) || /^Product:/m.test(p.text));
      return { pages: kept, warnings, discovered: seen.size, failures: failures.size, gone: goneCount, truncated };
    }

    const productUrls = new Set(pages.map((p) => p.url));
    return {
      pages,
      warnings,
      discovered: Math.max(seen.size, productUrls.size),
      failures: failures.size,
      gone: goneCount,
      truncated,
    };
  }

  private async fetchHtml(
    fetchImpl: typeof globalThis.fetch,
    url: string,
    timeoutMs: number,
    acceptJson = false,
    acceptXml = false,
    deadlineAt?: number,
  ): Promise<string | null> {
    return (await this.fetchHtmlDetailed(fetchImpl, url, timeoutMs, acceptJson, acceptXml, deadlineAt)).text;
  }

  private async fetchHtmlDetailed(
    fetchImpl: typeof globalThis.fetch,
    url: string,
    timeoutMs: number,
    acceptJson = false,
    acceptXml = false,
    deadlineAt?: number,
  ): Promise<{ text: string | null; status?: number; bodyTruncated?: boolean; finalUrl?: string }> {
    const MAX_REDIRECTS = 5;
    const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5MB
    let currentUrl = url;
    const visitedUrls = new Set<string>();

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
      // Ops 0953: DNS validation is inside the deadline too — the hop
      // timer below is armed only after assertPublicUrl, so a hung
      // resolver previously ate (or wedged past) the whole budget.
      const dnsBudgetMs = deadlineAt
        ? Math.min(timeoutMs, deadlineAt - Date.now())
        : timeoutMs;
      if (dnsBudgetMs <= 0) return { text: null };
      // Validate each hop (initial URL and every redirect target):
      // protocol, credentials, private literal hosts, and DNS answers.
      // Ops 1353: keep the validated address set and thread it into
      // the pinned fetch — assert-then-fetch resolved the same host
      // twice per hop (ops 1153 fixed the route fetchers only).
      let resolved;
      try {
        resolved = await resolvePublicUrl(currentUrl, {
          allowPrivateHosts: this.options.allowPrivateHosts,
          lookupImpl: this.options.dnsLookupImpl,
          dnsTimeoutMs: dnsBudgetMs,
        });
      } catch {
        console.warn(`[Scanner] SSRF BLOCKED — ${currentUrl}`);
        return { text: null };
      }

      if (visitedUrls.has(currentUrl)) {
        console.warn(`[Scanner] SSRF BLOCKED — redirect loop detected: ${currentUrl}`);
        return { text: null };
      }
      visitedUrls.add(currentUrl);

      // Per-hop timeout also bounded by the whole-scan deadline, so a
      // redirect chain cannot outlive the scan budget hop by hop.
      const hopTimeoutMs = deadlineAt ? Math.min(timeoutMs, deadlineAt - Date.now()) : timeoutMs;
      if (hopTimeoutMs <= 0) return { text: null };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), hopTimeoutMs);
      try {
        // S5: Manual redirect handling to re-validate each target.
        // Default path pins the connection to the validated addresses
        // (no DNS-rebinding window); an injected fetchImpl is a test seam.
        const init: RequestInit = {
          signal: controller.signal,
          redirect: 'manual', // Handle redirects ourselves
          headers: this.requestHeaders(acceptJson),
        };
        const res = this.options.fetchImpl
          ? await fetchImpl(currentUrl, init)
          : await fetchPublicUrl(currentUrl, init, {
            allowPrivateHosts: this.options.allowPrivateHosts,
            lookupImpl: this.options.dnsLookupImpl,
            resolved,
          });

        // Follow redirects manually
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location');
          if (!location) return { text: null };
          try {
            await (res as any).body?.cancel?.();
          } catch { /* best effort */ }
          try {
            await (res as any).body?.cancel?.();
          } catch { /* best effort */ }
          let target: URL;
          try {
            target = new URL(location, currentUrl);
          } catch {
            return { text: null };
          }
          // Cross-origin / downgrade redirect: foreign content must
          // not be ingested as this site's page (security3). Not a
          // 404/410, so the sweep never treats the page as gone.
          let initial: URL;
          try { initial = new URL(url); } catch { return { text: null }; }
          if (!isAllowedRedirectTarget(initial, target)) {
            console.warn(`[Scanner] BLOCKED cross-origin/downgrade redirect ${currentUrl} -> ${target}`);
            return { text: null };
          }
          // Over-long redirect target: never fetch/log/store it.
          if (target.toString().length > MAX_CRAWL_URL_CHARS) return { text: null };
          currentUrl = target.toString();
          continue;
        }

        if (!res.ok) return { text: null, status: res.status };
        const type = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : '';
        if (acceptJson) {
          if (type && !type.includes('json') && !type.includes('text/plain')) return { text: null };
        } else if (acceptXml) {
          if (type && !type.includes('xml') && !type.includes('text/plain')) return { text: null };
        } else if (type && !type.includes('text/html') && !type.includes('application/xhtml')) return { text: null };

        // Enforce the size limit while streaming: buffering the whole
        // body and slicing afterwards is a memory DoS on hostile sites.
        // Ops 0753: report when the cap (or a mid-body stream error)
        // cut the body — callers previously ingested the head as the
        // whole page/feed/sitemap, purging tail knowledge silently.
        // Landing exactly on the cap counts as partial: completeness
        // cannot be proven without reading past it.
        const cap = acceptXml ? 2 * 1024 * 1024 : MAX_RESPONSE_BYTES;
        const reader = (res as any).body?.getReader?.();
        if (!reader) {
          const full = await res.text();
          return {
            text: full.slice(0, cap),
            status: res.status,
            bodyTruncated: full.length > cap,
            finalUrl: currentUrl,
          };
        }
        const chunks: Uint8Array[] = [];
        let total = 0;
        let bodyTruncated = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const room = cap - total;
            chunks.push(value.length > room ? value.subarray(0, room) : value);
            total += value.length;
            if (total >= cap) {
              bodyTruncated = true;
              try { await reader.cancel(); } catch { /* already closed */ }
              break;
            }
          }
        } catch {
          // Partial body is still parseable, but it is partial.
          bodyTruncated = true;
        }
        const decoded = new TextDecoder('utf-8', { fatal: false })
          .decode(Buffer.concat(chunks));
        if (decoded.length > cap) bodyTruncated = true;
        return {
          text: decoded.slice(0, cap),
          status: res.status,
          bodyTruncated,
          finalUrl: currentUrl,
        };
      } catch {
        return { text: null };
      } finally {
        clearTimeout(timer);
      }
    }
    return { text: null };
  }

  diffAgainstBaseline(tenantId: string, crawled: CrawlPage[], rootUrl?: string): Map<string, ScannedPageStatus> {
    const baseline = this.deps.pageRepo.listLatestByTenant(tenantId);
    // Baseline is scoped to the scanned site: scanning a second site
    // must not mark the first site's pages deleted.
    const hostKey = rootUrl ? scanHostKey(rootUrl) : '';
    const baselineByUrl = new Map(
      baseline
        .filter(p => p.status !== 'deleted')
        .filter(p => !hostKey || scanHostKey(p.url) === hostKey)
        .map(p => [p.url, p]),
    );
    const statusByUrl = new Map<string, ScannedPageStatus>();
    const crawledUrls = new Set<string>();

    for (const page of mergeDuplicatePages(crawled)) {
      crawledUrls.add(page.url);
      const prev = baselineByUrl.get(page.url);
      if (!prev) {
        statusByUrl.set(page.url, 'added');
      } else if (prev.contentHash !== hashContent(page.text)) {
        statusByUrl.set(page.url, 'updated');
      } else {
        statusByUrl.set(page.url, 'unchanged');
      }
    }

    for (const prev of baselineByUrl.values()) {
      if (!crawledUrls.has(prev.url)) {
        statusByUrl.set(prev.url, 'deleted');
      }
    }

    return statusByUrl;
  }

  persistPageStates(
    scan: WebsiteScan,
    statusByUrl: Map<string, ScannedPageStatus>,
    pages: CrawlPage[],
  ): void {
    const pagesByUrl = new Map(pages.map(p => [p.url, p]));
    for (const [url, status] of statusByUrl) {
      if (status === 'unchanged') continue;
      if (status === 'deleted') {
        const prev = this.deps.pageRepo.listLatestByTenant(scan.tenantId)
          .filter(p => p.status !== 'deleted').find(p => p.url === url);
        if (prev) this.deps.pageRepo.updateStatus(prev.id, 'deleted', scan.tenantId);
        continue;
      }
      const page = pagesByUrl.get(url);
      if (!page) continue;
      this.deps.pageRepo.create({
        scanId: scan.id,
        tenantId: scan.tenantId,
        url,
        title: page.title,
        content: page.text,
        contentHash: hashContent(page.text),
        status,
      });
    }
    // Storage bound: superseded/deleted full-content copies are dead
    // weight (baseline reads only the latest row, status is
    // metadata-only). Prune failure must not fail the scan.
    try {
      this.deps.pageRepo.pruneSupersededContent(scan.tenantId);
    } catch (err) {
      console.warn(`[Scanner] scanned_pages content prune failed for tenant ${scan.tenantId}: ${
        err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Delete chunks/documents for pages the baseline had but this crawl
   * no longer sees — ONLY on a complete discover crawl. Absence on a
   * partial crawl proves nothing: 'update' mode filters pages by
   * design, a page-limit-capped crawl never reached the rest, and a
   * blocked/challenge crawl that returned a page or two must not wipe
   * the site. Returns chunks deleted.
   */
  canSweepDeletedPages(
    scan: WebsiteScan,
    crawled: CrawlPage[],
    statusByUrl: Map<string, ScannedPageStatus>,
    failures = 0,
  ): boolean {
    if (scan.crawlMode === 'update') return false;
    // A fetch that failed without proving deletion (block/timeout/5xx)
    // means absence in this crawl is not proof the page is gone.
    if (failures > 0) return false;
    const deletedCount = [...statusByUrl.values()].filter(s => s === 'deleted').length;
    if (deletedCount === 0) return false;
    // Page-capped: queue was not drained, unseen != deleted. Product
    // records are appended beyond the cap, so compare non-record pages.
    const crawledPages = crawled.filter(p => !/^Product:/m.test(p.text)).length;
    if (crawledPages >= scan.pageLimit) return false;
    // Mass-delete guard: losing more pages than the crawl saw means
    // the crawl was partial (blocked/robots), not that the site shrank.
    const baselineCount = crawled.length + deletedCount;
    if (baselineCount >= 4 && deletedCount > baselineCount / 2) return false;
    return true;
  }

  sweepDeletedPages(
    scan: WebsiteScan,
    crawled: CrawlPage[],
    statusByUrl: Map<string, ScannedPageStatus>,
  ): number {
    if (!this.canSweepDeletedPages(scan, crawled, statusByUrl)) return 0;
    const deletedUrls = [...statusByUrl.entries()]
      .filter(([, status]) => status === 'deleted')
      .map(([url]) => url);
    let chunksDeleted = 0;
    for (const url of deletedUrls) {
      chunksDeleted += this.deps.chunkRepo.deleteBySourceUrl(scan.tenantId, url);
      const doc = this.deps.docRepo.findBySourceUrl(scan.tenantId, url);
      if (doc && doc.tenantId === scan.tenantId) {
        this.deps.docRepo.markDeleted(doc.id, scan.tenantId);
      }
    }
    return chunksDeleted;
  }

  /**
   * Write changed pages as ~1200-char kb_chunks (embeddings when a real
   * provider is injected), replacing each page's previous chunks by
   * sourceUrl. Returns the number of chunks written this scan.
   * Pages sharing a URL (crawled page + product record) are merged.
   */
  async syncKnowledgeBase(
    scan: WebsiteScan,
    pages: CrawlPage[],
    statusByUrl: Map<string, ScannedPageStatus>,
    opts: { completeCrawl?: boolean; textTruncatedUrls?: string[] } = {},
  ): Promise<{ chunksWritten: number; chunksTruncated: number; incompleteUrls: string[]; warning?: string }> {
    const host = new URL(scan.rootUrl).hostname;
    let kb = this.deps.kbRepo.listByTenant(scan.tenantId)
      .find(k => k.name === `Website: ${host}`) || null;
    if (!kb) {
      kb = this.deps.kbRepo.create(scan.tenantId, `Website: ${host}`, `Auto-created by Website Scanner from ${scan.rootUrl}`);
    }

    const changed = mergeDuplicatePages(pages).filter(p => {
      const status = statusByUrl.get(p.url);
      return status === 'added' || status === 'updated';
    });

    // P1-3 chunk budgets: per page and per scan, so one huge page (or
    // 500 of them) cannot create unbounded chunks/embedding cost.
    // Overflow is counted and warned, never silently dropped. Pages
    // past the total cap keep their previous chunks (not deleted).
    const maxTotalChunks = this.options.maxTotalChunks || MAX_TOTAL_CHUNKS;
    const byUrl = new Map<string, { title: string; chunks: string[] }>();
    let plannedChunks = 0;
    let chunksTruncated = 0;
    // Changed pages not fully indexed this scan (ops 0353): caller
    // must not advance their baseline, or the next rescan diffs them
    // 'unchanged' and the missing/stale chunks never heal.
    const incompleteUrls: string[] = [];
    const textTruncatedUrls = new Set(opts.textTruncatedUrls || []);
    for (const page of changed) {
      // Ops 0453: the crawl text budget sliced this page before its
      // tail was read. Indexing the head would delete the previous
      // chunks (tail facts included) and persisting the sliced hash
      // would strand the loss. An updated page keeps its previous
      // full chunks; a new page indexes its head; neither advances
      // its baseline, so the next scan retries the whole page.
      if (textTruncatedUrls.has(page.url)) {
        if (!incompleteUrls.includes(page.url)) incompleteUrls.push(page.url);
        if (statusByUrl.get(page.url) === 'updated') continue;
      }
      let pieces = chunkText(page.text, 1200, 100).filter((c) => c.trim());
      if (pieces.length > MAX_CHUNKS_PER_PAGE) {
        chunksTruncated += pieces.length - MAX_CHUNKS_PER_PAGE;
        pieces = pieces.slice(0, MAX_CHUNKS_PER_PAGE);
        incompleteUrls.push(page.url);
      }
      const room = maxTotalChunks - plannedChunks;
      if (room <= 0) {
        chunksTruncated += pieces.length;
        if (!incompleteUrls.includes(page.url)) incompleteUrls.push(page.url);
        continue;
      }
      if (pieces.length > room) {
        chunksTruncated += pieces.length - room;
        pieces = pieces.slice(0, room);
        if (!incompleteUrls.includes(page.url)) incompleteUrls.push(page.url);
      }
      if (pieces.length === 0) {
        if (!incompleteUrls.includes(page.url)) incompleteUrls.push(page.url);
        continue;
      }
      let entry = byUrl.get(page.url);
      if (!entry) { entry = { title: page.title, chunks: [] }; byUrl.set(page.url, entry); }
      entry.chunks.push(...pieces);
      plannedChunks += pieces.length;
    }

    const allChunks = [...byUrl.values()].flatMap((e) => e.chunks);
    let embeddings: Array<number[] | null> = allChunks.map(() => null);
    let embedWarning: string | undefined;
    if (this.deps.embedTexts && allChunks.length > 0) {
      // Batched embedding calls (64) instead of one unbounded array;
      // a failed batch degrades those chunks to keyword ranking only.
      // Ops 0953: total budget + cancel check between batches, and
      // each batch raced against the remaining budget so one hung
      // provider call cannot wedge the scan (tenant lock, global
      // slot, sequential due-scan tick) past the crawl deadline.
      // The un-embedded tail is still indexed keyword-only below.
      const EMBED_BATCH = 64;
      const embedBudgetMs = Number.isFinite(this.options.embedBudgetMs)
        && (this.options.embedBudgetMs as number) > 0
        ? (this.options.embedBudgetMs as number)
        : DEFAULT_EMBED_BUDGET_MS;
      const embedDeadlineAt = Date.now() + embedBudgetMs;
      let embeddedCount = 0;
      for (let i = 0; i < allChunks.length; i += EMBED_BATCH) {
        let cancelled = false;
        try {
          cancelled = this.deps.scanRepo.findById(scan.id)?.status === 'cancelled';
        } catch { /* cancel check is best-effort */ }
        const remainingMs = embedDeadlineAt - Date.now();
        if (cancelled || remainingMs <= 0) {
          embedWarning = cancelled
            ? `Embedding stopped after ${embeddedCount} of ${allChunks.length} chunk(s) because the scan was cancelled; the rest are indexed for keyword search only.`
            : `Embedding stopped at its ${Math.round(embedBudgetMs / 1000)}s budget after ${embeddedCount} of ${allChunks.length} chunk(s); the rest are indexed for keyword search only.`;
          break;
        }
        const batch = allChunks.slice(i, i + EMBED_BATCH);
        try {
          const vectors = await raceTimeout(this.deps.embedTexts(batch), remainingMs);
          if (vectors === TIMED_OUT) {
            embedWarning = `Embedding stopped at its ${Math.round(embedBudgetMs / 1000)}s budget after ${embeddedCount} of ${allChunks.length} chunk(s); the rest are indexed for keyword search only.`;
            break;
          }
          batch.forEach((_, j) => {
            embeddings[i + j] = Array.isArray(vectors[j]) && vectors[j].length > 0 ? vectors[j] : null;
          });
          embeddedCount += batch.length;
        } catch {
          // embeddings stay null for this batch
          embeddedCount += batch.length;
        }
      }
    }

    let chunksWritten = 0;
    let cursor = 0;
    for (const [url, entry] of byUrl) {
      let doc = this.deps.docRepo.findBySourceUrl(scan.tenantId, url);
      if (!doc) {
        doc = this.deps.docRepo.create({
          knowledgeBaseId: kb.id,
          tenantId: scan.tenantId,
          filename: fileNameForUrl(url, entry.title),
          sourceType: 'url',
          sourceUrl: url,
        });
      }
      this.deps.chunkRepo.deleteBySourceUrl(scan.tenantId, url);
      this.deps.chunkRepo.insertMany(kb.id, scan.tenantId, doc.id, entry.chunks.map((chunk, i) => ({
        content: chunk,
        embedding: embeddings[cursor++],
        metadata: { sourceUrl: url, title: entry.title, chunkIndex: i, crawledBy: 'website-scanner' },
      })));
      this.deps.docRepo.updateChunkCount(doc.id, entry.chunks.length, scan.tenantId);
      chunksWritten += entry.chunks.length;
    }

    // Status/count describe the whole knowledge base, not just this
    // scan's changed pages: an unchanged rescan used to flip a
    // completed KB back to pending with 0 documents.
    // Purge stale sale copies on THIS path too (PR234 purge lived
    // in persistCrawledPages, which dashboard scans never call),
    // including all-unchanged rescans.
    // Superseded-sale purge (D17): any stored sale end the fresh
    // crawl does not evidence is superseded — extended, shortened,
    // or (complete crawl, no sale found) removed entirely.
    try {
      const incomingScores = saleKeepScores(pages.map((pg) => pg.text));
      const incomingAutoExtend = pages.some(
        (pg) => parseSaleAutoExtend(pg.text).autoExtend === 'weekly');
      const purged = incomingScores.length > 0
        ? this.deps.chunkRepo.purgeSupersededSaleChunks(
          scan.tenantId, incomingScores, incomingAutoExtend)
        : opts.completeCrawl
          ? this.deps.chunkRepo.purgeSupersededSaleChunks(scan.tenantId, null, false)
          : 0;
      if (purged > 0) {
        try { this.deps.onKnowledgeChanged?.(scan.tenantId); } catch { /* TTL */ }
      }
    } catch { /* best-effort */ }
    // Price conflicts (D16/D18): incoming labelled records vs each
    // other and vs the stored KB — same product+pack+currency at
    // two prices is an owner-review warning, never a silent pick.
    let priceConflictWarnings: string[] = [];
    try {
      const sourceOf = (url: string) => {
        try {
          const host = new URL(url).hostname.toLowerCase();
          if (host.includes('whop')) return 'whop';
          if (host.includes('shopify') || host.includes('myshopify')) return 'shopify';
        } catch { /* fall through */ }
        return 'storefront';
      };
      const incoming = pages.flatMap((pg) => parseProductPriceRecords(pg.text, sourceOf(pg.url)));
      const stored = this.deps.chunkRepo.listProductRecordChunks(scan.tenantId)
        .flatMap((content) => parseProductPriceRecords(content, 'knowledge-base'));
      // Only conflicts the incoming crawl participates in: a stored
      // conflict this scan did not touch is not re-alerted forever.
      const incomingKeys = new Set(incoming.map((r) => `${r.productKey}|${r.pack}|${r.currency}`));
      priceConflictWarnings = detectPriceConflicts([...incoming, ...stored])
        .filter((c) => incomingKeys.has(`${c.productKey}|${c.pack}|${c.currency}`))
        .slice(0, 5)
        .map(formatPriceConflictAlert);
    } catch { /* best-effort */ }
    const liveDocs = this.deps.docRepo.listByKnowledgeBase(kb.id, scan.tenantId)
      .filter((d) => (d.status as string) !== 'deleted');
    const hasChunks = liveDocs.some((d) => (d.chunkCount || 0) > 0) || chunksWritten > 0;
    this.deps.kbRepo.updateStatus(kb.id, hasChunks ? 'completed' : 'pending', liveDocs.length, scan.tenantId);
    const warnings = [
      ...priceConflictWarnings,
      ...(chunksTruncated > 0
        ? [`Indexing truncated: ${chunksTruncated} chunk(s) beyond the per-scan budget ` +
          `(${maxTotalChunks} chunks, ${MAX_CHUNKS_PER_PAGE} per page) were not indexed; ` +
          'the affected page(s) will be retried on the next scan.']
        : []),
      ...(embedWarning ? [embedWarning] : []),
    ];
    return {
      chunksWritten,
      chunksTruncated,
      incompleteUrls,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    };
  }
}
