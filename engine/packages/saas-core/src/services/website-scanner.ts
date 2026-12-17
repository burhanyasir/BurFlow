import { createHash } from 'crypto';
import {
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository,
} from '../db/repositories';
import {
  WebsiteScan, ScannedPageStatus, ScanSchedule,
} from '../types';
import { BrandExtractor } from './brand-extractor';
import { extractJsonLdText, formatShopifyProducts } from './structured-data';

export { extractJsonLdText, formatShopifyProducts } from './structured-data';
import { assertPublicUrl, isPrivateHostname } from './ssrf-guard';
import { fetchPublicUrl } from './safe-fetch';
import type { DnsLookupAll } from './ssrf-guard';

export interface CrawlPage {
  url: string;
  title: string;
  text: string;
  depth: number;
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
}

export interface ScanStartOptions {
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
}

const NON_HTML_EXTENSIONS = /\.(pdf|png|jpe?g|gif|svg|webp|ico|zip|tar|gz|7z|mp3|mp4|mov|avi|wav|css|js|json|xml|woff2?|ttf|eot|xlsx?|docx?|pptx?|exe|dmg|apk|deb|rpm)$/i;
const STRIP_TAGS = /<(script|style|noscript|iframe|svg|nav|footer|header|form|template)\b[\s\S]*?<\/\1\s*>/gi;
const HTML_COMMENTS = /<!--[\s\S]*?-->/g;
const BLOCK_TAGS = /<\/(p|div|h1|h2|h3|h4|h5|h6|li|section|article|tr|br|blockquote)\s*>/gi;
const ALL_TAGS = /<[^>]+>/g;
const LINK_PATTERN = /href\s*=\s*["']([^"']+)["']/gi;
const TITLE_PATTERN = /<title[^>]*>([^<]+)<\/title>/i;
const HEADING_PATTERN = /<h1[^>]*>([^<]+)<\/h1>/i;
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
  let cleaned = html
    .replace(STRIP_TAGS, ' ')
    .replace(HTML_COMMENTS, ' ')
    .replace(BLOCK_TAGS, ' ')
    .replace(ALL_TAGS, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  return cleaned.replace(MULTI_WHITESPACE, ' ').trim();
}

export function extractTitle(html: string): string {
  const titleMatch = html.match(TITLE_PATTERN) || html.match(HEADING_PATTERN);
  if (!titleMatch) return '';
  return titleMatch[1].replace(MULTI_WHITESPACE, ' ').trim();
}

export function extractLinks(html: string, base: string): string[] {
  const links: string[] = [];
  let match: RegExpExecArray | null;
  LINK_PATTERN.lastIndex = 0;
  while ((match = LINK_PATTERN.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || raw.startsWith('javascript:') || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('#')) continue;
    try {
      const resolved = new URL(raw, base);
      resolved.hash = '';
      links.push(resolved.toString());
    } catch {
      // ignore malformed links
    }
  }
  return links;
}

export function isSameOrigin(url: URL, root: URL): boolean {
  return url.host === root.host && url.protocol === root.protocol;
}

export function isPrivateHost(hostname: string): boolean {
  return isPrivateHostname(hostname);
}

export function validateRootUrl(rawUrl: string): URL {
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
}

export class WebsiteScannerService {
  constructor(
    private deps: ScannerDeps,
    private options: ScannerOptions = {},
  ) {}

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

    void this.runScan(scan.id).catch(() => {
      const latest = this.deps.scanRepo.findById(scan.id);
      if (latest && latest.status === 'queued') {
        this.deps.scanRepo.markFailed(scan.id, 'Scan failed before starting');
      }
    });

    return scan;
  }

  async runScan(scanId: string): Promise<WebsiteScan> {
    const scan = this.deps.scanRepo.findById(scanId);
    if (!scan) throw new Error(`Scan ${scanId} not found`);
    if (scan.status === 'cancelled') return scan;

    this.deps.scanRepo.markRunning(scanId);

    try {
      const detailed = await this.crawlDetailed(scan, (progress) => {
        // Live, measured counts while crawling — the dashboard used to
        // sit at 0% for the whole scan because counts were only
        // written at completion.
        try {
          this.deps.scanRepo.setCounts(scanId, {
            pagesDiscovered: progress.discovered,
            pagesScanned: progress.pages.length,
          });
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
      if (!this.canSweepDeletedPages(scan, crawled, statusByUrl, detailed.failures)) {
        for (const [url, status] of [...statusByUrl.entries()]) {
          if (status === 'deleted') statusByUrl.delete(url);
        }
      }
      this.persistPageStates(scan, statusByUrl, crawled);
      const chunksIndexed = await this.syncKnowledgeBase(scan, crawled, statusByUrl);
      const chunksSwept = this.sweepDeletedPages(scan, crawled, statusByUrl);
      if (chunksIndexed > 0 || chunksSwept > 0) {
        try { this.deps.onKnowledgeChanged?.(scan.tenantId); } catch { /* cache TTL will expire */ }
      }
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

      let brandTone: string | undefined;
      let primaryCtas: string[] = [];
      let confidenceScore: number | undefined;
      if (this.deps.brandExtractor) {
        try {
          const sample = crawled.slice(0, 8).map(p => p.text).join('\n').slice(0, 8000);
          const intelligence = await this.deps.brandExtractor.extract(sample);
          brandTone = intelligence.brandTone;
          primaryCtas = intelligence.primaryCtas;
          confidenceScore = intelligence.confidenceScore;
        } catch {
          // brand extraction is best-effort
        }
      }

      this.deps.scanRepo.markCompleted(scanId, {
        counts,
        // Surface non-fatal warnings on the completed scan (shown in
        // the dashboard) instead of dropping them after the crawl.
        warning: detailed.warnings.length > 0 ? `Warning: ${detailed.warnings.join(' ')}` : undefined,
        brandTone,
        primaryCtas,
        confidenceScore,
        nextScanAt: computeNextScanAt(scan.schedule),
      });
      return this.deps.scanRepo.findById(scanId)!;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.scanRepo.markFailed(scanId, message);
      return this.deps.scanRepo.findById(scanId)!;
    }
  }

  async processDueScans(nowIso = new Date().toISOString()): Promise<WebsiteScan[]> {
    const due = this.deps.scanRepo.listDueScans(nowIso);
    const results: WebsiteScan[] = [];
    for (const scan of due) {
      results.push(await this.runScan(scan.id));
    }
    return results;
  }

  private requestHeaders(acceptJson = false): Record<string, string> {
    const locale = this.options.locale || process.env.CRAWL_LOCALE;
    const currency = this.options.currency || process.env.CRAWL_CURRENCY;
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
  ): Promise<string[]> {
    const cap = Math.max(5, Math.ceil(pageLimit * 0.75));
    const collected: string[] = [];
    // Sitemap URLs come from the scanned site (child sitemaps especially),
    // so they get the full fetchHtml treatment: assertPublicUrl on the
    // initial URL and every redirect hop, manual redirects, timeout, and
    // a capped body. redirect:'follow' + res.text() let a sitemap bounce
    // the scanner into private hosts or stream an unbounded body.
    const fetchText = (url: string): Promise<string | null> =>
      this.fetchHtml(fetchImpl, url, timeoutMs, false, true);

    const parseLocs = (xml: string): string[] => {
      const locs: string[] = [];
      const re = /<loc[^>]*>([^<]+)<\/loc>/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(xml)) !== null) locs.push(m[1].trim());
      return locs;
    };

    for (const path of ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml']) {
      if (collected.length > 0) break;
      const xml = await fetchText(`${root.origin}${path}`);
      if (!xml) continue;
      const childSitemaps = [...xml.matchAll(/<sitemap[^>]*>[\s\S]*?<loc[^>]*>([^<]+)<\/loc>[\s\S]*?<\/sitemap>/gi)]
        .map((m) => m[1].trim());
      if (childSitemaps.length > 0) {
        const rank = (u: string) => /product/i.test(u) ? 0 : /collection|categor/i.test(u) ? 1 : /page/i.test(u) ? 2 : 3;
        childSitemaps.sort((a, b) => rank(a) - rank(b));
        for (const child of childSitemaps.slice(0, 8)) {
          if (collected.length >= 1000) break;
          const childXml = await fetchText(child);
          if (childXml) collected.push(...parseLocs(childXml));
        }
      } else {
        collected.push(...parseLocs(xml));
      }
    }

    return [...new Set(collected)]
      .filter((u) => {
        try {
          const parsed = new URL(u);
          return isSameOrigin(parsed, root) && !NON_HTML_EXTENSIONS.test(parsed.pathname);
        } catch { return false; }
      })
      .sort((a, b) => this.urlPriority(b) - this.urlPriority(a))
      .slice(0, cap);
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

    const seen = new Set<string>();
    const queue: { url: string; depth: number; priority: number }[] = [];
    const enqueue = (url: string, depth: number) => {
      if (seen.has(url)) return;
      seen.add(url);
      queue.push({ url, depth, priority: this.urlPriority(url) });
    };
    // Homepage always first; sitemap seeds are capped/prioritised.
    enqueue(scan.rootUrl, 0);
    if (scan.maxDepth > 0) {
      for (const seed of await this.sitemapSeedUrls(root, scan.pageLimit, fetchImpl, timeoutMs)) {
        enqueue(seed, 1);
      }
    }
    const pages: CrawlPage[] = [];
    const failures = new Map<string, string>();
    let goneCount = 0;

    while (queue.length > 0 && pages.length < scan.pageLimit) {
      queue.sort((a, b) => b.priority - a.priority || a.depth - b.depth);
      const batch = queue.splice(0, Math.min(concurrency, scan.pageLimit - pages.length));
      const fetched = await Promise.all(batch.map(async (item) => {
        try {
          const result = await this.fetchHtmlDetailed(fetchImpl, item.url, timeoutMs);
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
          const page: CrawlPage = {
            url: item.url,
            title: extractTitle(html),
            text: structured
              ? (visible ? `${visible}\n\n${structured}` : structured)
              : visible,
            depth: item.depth,
          };
          if (item.depth < scan.maxDepth) {
            for (const link of extractLinks(html, item.url)) {
              let parsed: URL;
              try { parsed = new URL(link); } catch { continue; }
              if (!isSameOrigin(parsed, root)) continue;
              if (NON_HTML_EXTENSIONS.test(parsed.pathname)) continue;
              enqueue(parsed.toString(), item.depth + 1);
            }
          }
          return page;
        } catch (err) {
          failures.set(item.url, err instanceof Error ? err.message : String(err));
          return null;
        }
      }));

      for (const page of fetched) {
        if (page && page.text.trim()) pages.push(page);
        else if (page) failures.set(page.url, 'no readable text');
      }
      onProgress?.({ pages: mergeDuplicatePages(pages), discovered: seen.size, failures: failures.size });
    }

    if (pages.length === 0) {
      const sample = Array.from(failures.entries()).slice(0, 3)
        .map(([url, reason]) => `${url}: ${reason}`).join('; ');
      throw new Error(sample ? `No pages could be crawled (${sample})` : 'No pages could be crawled');
    }

    // Shopify-style product feed: labelled product records with exact
    // prices/variants/availability, in addition to crawled pages.
    const warnings: string[] = [];
    try {
      const feedText = await this.fetchHtml(
        fetchImpl, `${root.origin}/products.json?limit=250`, timeoutMs, true,
      );
      if (feedText && feedText.trim().startsWith('{')) {
        const currency = this.options.currency || process.env.CRAWL_CURRENCY;
        const allRecords = formatShopifyProducts(JSON.parse(feedText), root.origin, currency);
        const records = allRecords.slice(0, 100);
        if (allRecords.length > records.length) {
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
    } catch { /* not a Shopify storefront — pages already crawled */ }

    if (scan.crawlMode === 'update') {
      const existing = this.deps.pageRepo.listLatestByTenant(scan.tenantId);
      const existingUrls = new Set(existing.map(p => p.url));
      // Product records always refresh (prices change); pages only when
      // already known, matching update-mode semantics.
      const kept = pages.filter(p => existingUrls.has(p.url) || /^Product:/m.test(p.text));
      return { pages: kept, warnings, discovered: seen.size, failures: failures.size, gone: goneCount };
    }

    const productUrls = new Set(pages.map((p) => p.url));
    return {
      pages,
      warnings,
      discovered: Math.max(seen.size, productUrls.size),
      failures: failures.size,
      gone: goneCount,
    };
  }

  private async fetchHtml(
    fetchImpl: typeof globalThis.fetch,
    url: string,
    timeoutMs: number,
    acceptJson = false,
    acceptXml = false,
  ): Promise<string | null> {
    return (await this.fetchHtmlDetailed(fetchImpl, url, timeoutMs, acceptJson, acceptXml)).text;
  }

  private async fetchHtmlDetailed(
    fetchImpl: typeof globalThis.fetch,
    url: string,
    timeoutMs: number,
    acceptJson = false,
    acceptXml = false,
  ): Promise<{ text: string | null; status?: number }> {
    const MAX_REDIRECTS = 5;
    const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5MB
    let currentUrl = url;
    const visitedUrls = new Set<string>();

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
      // Validate each hop (initial URL and every redirect target):
      // protocol, credentials, private literal hosts, and DNS answers.
      // Re-resolving immediately before the fetch narrows the rebinding
      // window; see ssrf-guard for the residual TOCTOU note.
      try {
        await assertPublicUrl(currentUrl, {
          allowPrivateHosts: this.options.allowPrivateHosts,
          lookupImpl: this.options.dnsLookupImpl,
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

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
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
          try {
            currentUrl = new URL(location, currentUrl).toString();
          } catch {
            return { text: null };
          }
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
        const cap = acceptXml ? 2 * 1024 * 1024 : MAX_RESPONSE_BYTES;
        const reader = (res as any).body?.getReader?.();
        if (!reader) return { text: (await res.text()).slice(0, cap), status: res.status };
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const room = cap - total;
            chunks.push(value.length > room ? value.subarray(0, room) : value);
            total += value.length;
            if (total >= cap) {
              try { await reader.cancel(); } catch { /* already closed */ }
              break;
            }
          }
        } catch {
          /* partial body is still parseable */
        }
        return {
          text: new TextDecoder('utf-8', { fatal: false })
            .decode(Buffer.concat(chunks))
            .slice(0, cap),
          status: res.status,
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
        if (prev) this.deps.pageRepo.updateStatus(prev.id, 'deleted');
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
        this.deps.docRepo.markDeleted(doc.id);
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
  ): Promise<number> {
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

    const byUrl = new Map<string, { title: string; chunks: string[] }>();
    for (const page of changed) {
      const pieces = chunkText(page.text, 1200, 100).filter((c) => c.trim());
      if (pieces.length === 0) continue;
      let entry = byUrl.get(page.url);
      if (!entry) { entry = { title: page.title, chunks: [] }; byUrl.set(page.url, entry); }
      entry.chunks.push(...pieces);
    }

    const allChunks = [...byUrl.values()].flatMap((e) => e.chunks);
    let embeddings: Array<number[] | null> = allChunks.map(() => null);
    if (this.deps.embedTexts && allChunks.length > 0) {
      try {
        const vectors = await this.deps.embedTexts(allChunks);
        embeddings = allChunks.map((_, i) =>
          Array.isArray(vectors[i]) && vectors[i].length > 0 ? vectors[i] : null);
      } catch {
        embeddings = allChunks.map(() => null);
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
      this.deps.docRepo.updateChunkCount(doc.id, entry.chunks.length);
      chunksWritten += entry.chunks.length;
    }

    // Status/count describe the whole knowledge base, not just this
    // scan's changed pages: an unchanged rescan used to flip a
    // completed KB back to pending with 0 documents.
    const liveDocs = this.deps.docRepo.listByKnowledgeBase(kb.id)
      .filter((d) => (d.status as string) !== 'deleted');
    const hasChunks = liveDocs.some((d) => (d.chunkCount || 0) > 0) || chunksWritten > 0;
    this.deps.kbRepo.updateStatus(kb.id, hasChunks ? 'completed' : 'pending', liveDocs.length);
    return chunksWritten;
  }
}
