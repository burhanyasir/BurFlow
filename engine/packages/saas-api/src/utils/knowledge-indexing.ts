import { randomUUID } from 'crypto';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import { parseSaleAutoExtend, saleKeepScores } from '@conversation-engine/saas-core';

/**
 * Shared knowledge indexing primitives: page chunking, keyword (BM25-ish)
 * ranking, embedding (de)serialisation and the kb_chunks writer used by
 * every crawl path.
 *
 * Why this exists: crawled pages used to be stored as one giant kb_chunks
 * row per page with no embedding, and retrieval dumped the newest rows
 * into the prompt. A product page buried under newer generic pages never
 * reached the model. Now pages are split into ~1200-char chunks, embedded
 * when a real embedding provider is configured, replaced per sourceUrl on
 * rescan, and ranked against the visitor's question — keyword ranking
 * alone (no embedding key required) must surface the right chunk.
 */

export const CHUNK_TARGET_CHARS = 1200;
export const CHUNK_OVERLAP_CHARS = 120;

// ─── Chunking ─────────────────────────────────────────────────────

/**
 * Split page text into ~`size`-char chunks on paragraph/sentence/word
 * boundaries with a small overlap so a fact straddling a boundary stays
 * retrievable from either side.
 */
export function chunkPageText(
  text: string,
  size = CHUNK_TARGET_CHARS,
  overlap = CHUNK_OVERLAP_CHARS,
): string[] {
  const clean = (text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  // Paragraphs first; oversized paragraphs fall back to sentences, then
  // to hard word-boundary slices.
  const units: string[] = [];
  for (const para of clean.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= size) { units.push(p); continue; }
    for (const sentence of p.split(/(?<=[.!?])\s+/)) {
      const s = sentence.trim();
      if (!s) continue;
      if (s.length <= size) { units.push(s); continue; }
      let rest = s;
      while (rest.length > size) {
        let cut = rest.lastIndexOf(' ', size);
        if (cut < size * 0.5) cut = size;
        units.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) units.push(rest);
    }
  }

  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const unit of units) {
    if (!current) { current = unit; continue; }
    if (current.length + 2 + unit.length <= size) {
      current += '\n\n' + unit;
    } else {
      const prev = current;
      flush();
      // Carry a short tail of the previous chunk as overlap context.
      const tail = overlap > 0 && prev.length > overlap
        ? prev.slice(prev.length - overlap).replace(/^\S+\s/, '')
        : '';
      current = tail && tail.length + 2 + unit.length <= size
        ? tail + '\n\n' + unit
        : unit;
    }
  }
  flush();
  return chunks.filter((c) => c.length > 0);
}

// ─── Embeddings ───────────────────────────────────────────────────

/** Serialise an embedding as little-endian float32 (kb_chunks.embedding). */
export function serializeEmbedding(vector: number[]): Buffer {
  const floats = new Float32Array(vector);
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
}

/** Inverse of serializeEmbedding; tolerant of Uint8Array from PG BYTEA. */
export function deserializeEmbedding(raw: Buffer | Uint8Array | null | undefined): number[] {
  if (!raw || raw.byteLength < 4) return [];
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const usable = buf.byteLength - (buf.byteLength % 4);
  // Copy so the Float32Array view is 4-byte aligned regardless of pooling.
  const copy = Buffer.from(buf.subarray(0, usable));
  return Array.from(new Float32Array(copy.buffer, copy.byteOffset, usable / 4));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

// ─── Keyword ranking (BM25-ish, no embeddings required) ───────────

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had', 'can', 'could', 'will',
  'would', 'should', 'may', 'might', 'i', 'you', 'he', 'she', 'it', 'we',
  'they', 'me', 'my', 'your', 'our', 'their', 'this', 'that', 'these',
  'those', 'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how',
  'and', 'or', 'but', 'if', 'then', 'than', 'so', 'as', 'at', 'by', 'for',
  'from', 'in', 'into', 'of', 'on', 'to', 'with', 'about', 'there', 'here',
  'please', 'tell', 'show', 'give', 'get', 'any', 'some', 'much', 'many',
]);

/**
 * Light suffix stemmer so "vests"/"cooling" match "vest"/"cool" —
 * and the audit trio: shipping/ship (undouble), pricing/price and
 * sizes/size (silent-e restoration). Keep in sync with stemWord in
 * conversation-orchestrator advanced-sales.
 */
export function stemToken(word: string): string {
  let w = word.toLowerCase();
  if (w.length < 4) return w;
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (/sses$/.test(w)) w = w.slice(0, -2);
  else if (/(sh|ch|x)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  const undouble = (base: string) =>
    /(pp|tt|nn|mm|gg|bb|dd|rr)$/.test(base) ? base.slice(0, -1) : base;
  if (w.endsWith('ing') && w.length > 4) {
    const base = w.slice(0, -3);
    const un = undouble(base);
    w = un !== base ? un
      : (/[cgzv]$/.test(base) || (/s$/.test(base) && !/ss$/.test(base))
        || (base.length <= 3 && /[kv]$/.test(base)))
        ? `${base}e` : base;
  } else if (w.endsWith('ed') && w.length > 3) {
    const base = w.slice(0, -2);
    const un = undouble(base);
    w = un !== base ? un
      : /[cgzvsd]$/.test(base) && !/ss$/.test(base) ? `${base}e` : base;
  }
  return w;
}

export function tokenizeForSearch(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    .map(stemToken);
}

export interface RankableChunk {
  content: string;
  title?: string;
  sourceUrl?: string;
  embedding?: number[];
}

export interface RankedChunk<T extends RankableChunk> {
  chunk: T;
  score: number;
  keywordScore: number;
  vectorScore: number;
}

const PRICE_INTENT_RE = /\b(price|pricing|cost|how much|fee|fees|rate|rates|charge|discount|sale|offer|deal)\b/i;
const CURRENCY_AMOUNT_RE = /(?:A\$|US\$|NZ\$|CA\$|\$|€|£|₹|Rs\.?|AUD|USD|EUR|GBP|PKR)\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:dollars?|aud|usd|eur|gbp|pkr|rupees?)\b|\bprice:\s*(?:[A-Z]{3}\s*)?\d[\d,]*(?:\.\d{1,2})?\b/i;

/**
 * Rank chunks against a query with BM25 over the tenant's own corpus.
 * Title terms count 3x, sourceUrl path terms 2x, an exact query phrase
 * and (for price questions) a real currency amount in the chunk both
 * boost. When a query embedding is supplied, cosine similarity is
 * blended in — but keyword ranking alone is a complete fallback for
 * deployments with no embedding key.
 */
// Per-chunk tokenization cache (load P1-3, 2026-12-19 hunt): rankChunks
// used to re-tokenize every chunk's full content+title+URL on every
// question, on the shared event-loop thread. Corpus chunks are cached
// objects reused across questions, so a WeakMap keyed by the chunk
// object (validated against the exact source strings, so a mutated
// chunk never serves stale tokens) makes repeat ranking O(query terms).
// WeakMap entries die with the corpus — no unbounded growth.
interface ChunkTokenCacheEntry {
  content: string;
  title?: string;
  sourceUrl?: string;
  tf: Map<string, number>;
  length: number;
  contentLower: string;
  hasCurrencyAmount: boolean;
  isProductRecord: boolean;
}
const chunkTokenCache = new WeakMap<object, ChunkTokenCacheEntry>();
let rankCacheHits = 0;
let rankCacheMisses = 0;

/** Cache hit/miss counters (tests + load verification). */
export function getRankChunksCacheStats(): { hits: number; misses: number } {
  return { hits: rankCacheHits, misses: rankCacheMisses };
}

function tokenizeChunk(chunk: RankableChunk): ChunkTokenCacheEntry {
  const cached = chunkTokenCache.get(chunk);
  if (cached && cached.content === chunk.content
    && cached.title === chunk.title && cached.sourceUrl === chunk.sourceUrl) {
    rankCacheHits++;
    return cached;
  }
  rankCacheMisses++;
  const tf = new Map<string, number>();
  const add = (text: string, weight: number) => {
    for (const term of tokenizeForSearch(text)) {
      tf.set(term, (tf.get(term) || 0) + weight);
    }
  };
  add(chunk.content, 1);
  if (chunk.title) add(chunk.title, 3);
  if (chunk.sourceUrl) {
    try { add(new URL(chunk.sourceUrl).pathname.replace(/[/\-_]+/g, ' '), 2); } catch { /* ignore */ }
  }
  let length = 0;
  for (const v of tf.values()) length += v;
  const entry: ChunkTokenCacheEntry = {
    content: chunk.content,
    title: chunk.title,
    sourceUrl: chunk.sourceUrl,
    tf,
    length: Math.max(length, 1),
    contentLower: chunk.content.toLowerCase(),
    hasCurrencyAmount: CURRENCY_AMOUNT_RE.test(chunk.content),
    isProductRecord: /^Product:/m.test(chunk.content),
  };
  chunkTokenCache.set(chunk, entry);
  return entry;
}

export function rankChunks<T extends RankableChunk>(
  query: string,
  chunks: T[],
  queryEmbedding?: number[] | null,
): RankedChunk<T>[] {
  if (chunks.length === 0) return [];
  const queryTerms = [...new Set(tokenizeForSearch(query))];
  const priceIntent = PRICE_INTENT_RE.test(query || '');
  const phrase = (query || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const docs = chunks.map((chunk) => ({ chunk, ...tokenizeChunk(chunk) }));

  const avgLength = docs.reduce((s, d) => s + d.length, 0) / docs.length;
  const docFreq = new Map<string, number>();
  for (const term of queryTerms) {
    docFreq.set(term, docs.filter((d) => d.tf.has(term)).length);
  }

  const fusionActive = !!queryEmbedding && queryEmbedding.length > 0
    && chunks.some((c) => c.embedding && c.embedding.length === queryEmbedding.length);
  const K1 = 1.2;
  const B = 0.75;
  const N = docs.length;
  // lat0453: per-query constants hoisted out of the per-chunk map.
  // idf depends only on (term, df, N) — recomputing Math.log for every
  // chunk x matched term (400-chunk chat corpus, 1000 on /search) and
  // re-filtering namedTerms with a regex per term per priced chunk was
  // identical work repeated hundreds of times per turn. Values are
  // bit-identical; only the repetition is gone.
  const idfByTerm = new Map<string, number>();
  for (const term of queryTerms) {
    const df = docFreq.get(term) || 0;
    idfByTerm.set(term, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  }
  const namedTerms = priceIntent
    ? queryTerms.filter((t) => !/^(price|cost|fee|rate|charge|discount|sale|offer|deal|much)$/.test(t))
    : [];

  const ranked = docs.map(({ chunk, tf, length, contentLower, hasCurrencyAmount, isProductRecord }) => {
    let keywordScore = 0;
    for (const term of queryTerms) {
      const freq = tf.get(term) || 0;
      if (freq === 0) continue;
      const idf = idfByTerm.get(term) || 0;
      keywordScore += idf * ((freq * (K1 + 1)) / (freq + K1 * (1 - B + B * (length / avgLength))));
    }
    if (phrase.length >= 8 && contentLower.includes(phrase)) {
      keywordScore += 2;
    }
    if (priceIntent && hasCurrencyAmount) {
      keywordScore += 1.5;
      // A priced chunk that also names the asked-about product must beat
      // generic pages that merely mention it (nav/collection text): the
      // product record is where the exact price lives.
      // queryTerms are stemmed (pricing -> price); named hits are
      // exact stemmed-token matches from the tf map — substring
      // matching let "vest" hit "investment" and "mat" hit
      // "material", boosting the wrong priced chunk.
      const namedHits = namedTerms.filter((t) => tf.has(t)).length;
      if (namedTerms.length > 0 && namedHits === namedTerms.length) keywordScore += 4;
      else if (namedHits > 0) keywordScore += 2;
      if (isProductRecord) keywordScore += 1.5;
    }
    const vectorScore = queryEmbedding && chunk.embedding
      && chunk.embedding.length === queryEmbedding.length
      ? cosineSimilarity(queryEmbedding, chunk.embedding)
      : 0;
    // Keyword score is unbounded; squash it so a strong vector match can
    // still win, while keyword-only deployments keep pure BM25 order.
    // Fusion applies only when at least one chunk carries a
    // dimension-matching vector — a query embedding alone (legacy
    // unembedded corpus) must not relabel BM25 as hybrid.
    const score = fusionActive
      ? keywordScore / (keywordScore + 4) + Math.max(0, vectorScore)
      : keywordScore;
    return { chunk, score, keywordScore, vectorScore };
  });

  return ranked.sort((a, b) => b.score - a.score);
}

/**
 * Slice an oversized chunk (e.g. a legacy whole-page row) down to a char
 * budget, keeping the sections most relevant to the query instead of
 * blindly keeping the head of the page.
 */
export function sliceChunkToBudget(content: string, query: string, budget: number): string {
  if (content.length <= budget) return content;
  const sections = content
    .split(/\n{2,}|\n(?=[A-Z][^\n]{0,80}\n)/)
    .map((s) => s.trim())
    .filter(Boolean);
  const pieces = sections.length > 1
    ? sections
    : chunkPageText(content, Math.min(800, budget), 0);
  const ranked = rankChunks(query, pieces.map((content) => ({ content })));
  const kept: Array<{ index: number; text: string }> = [];
  let total = 0;
  for (const { chunk, keywordScore } of ranked) {
    if (kept.length > 0 && keywordScore <= 0) break;
    const piece = chunk.content;
    if (total + piece.length > budget) {
      if (kept.length === 0) {
        kept.push({ index: pieces.indexOf(piece), text: piece.slice(0, budget) });
      }
      continue;
    }
    kept.push({ index: pieces.indexOf(piece), text: piece });
    total += piece.length + 2;
    if (total >= budget) break;
  }
  if (kept.length === 0) return content.slice(0, budget);
  // Restore document order so the excerpt still reads coherently.
  return kept.sort((a, b) => a.index - b.index).map((k) => k.text).join('\n\n');
}

// ─── kb_chunks writer ─────────────────────────────────────────────

export interface CrawledPageInput {
  content: string;
  title?: string;
  sourceUrl: string;
  /** Extra metadata merged into every chunk row (kind, jobId, …). */
  metadata?: Record<string, unknown>;
}

export interface PersistCrawledPagesOptions {
  db: SqlDatabase;
  tenantId: string;
  pages: CrawledPageInput[];
  /**
   * Real embedding provider only. When omitted/null chunks are stored
   * without embeddings and retrieval uses keyword ranking. Mock vectors
   * must never be persisted — they poison cosine search.
   */
  embedTexts?: ((texts: string[]) => Promise<number[][]>) | null;
  /** Label recorded in chunk metadata, e.g. 'kb-index-worker'. */
  crawledBy: string;
  /** Real embedding model label recorded when vectors are stored. */
  embeddingModel?: string;
  jobId?: string;
  /** Complete discover crawl: absence of a sale record proves it
   *  was removed, so stored sale records are purged (D17). */
  completeCrawl?: boolean;
}

export interface PersistCrawledPagesResult {
  chunksStored: number;
  pagesStored: number;
  embeddedChunks: number;
  /** Chunks dropped by the per-crawl budget (P1-3); 0 normally. */
  chunksTruncated: number;
  /** Chunks left untouched because stored content was identical
   *  (security8: duplicate upload / unchanged rescan re-embedded
   *  and rewrote every chunk, burning embedding spend per repeat). */
  chunksSkippedUnchanged?: number;
}

/** Per-crawl chunk budgets (scanner P1-3), mirroring the scanner caps. */
export const MAX_PERSIST_CHUNKS_PER_CRAWL = 8_000;
export const MAX_PERSIST_CHUNKS_PER_PAGE = 500;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => '\\' + c);
}

/**
 * Delete a tenant's existing chunks for one sourceUrl — both the current
 * per-page kb_documents layout and legacy rows whose page URL only lives
 * in chunk metadata. Portable across SQLite and PostgreSQL.
 */
export function deleteChunksForSourceUrl(db: SqlDatabase, tenantId: string, sourceUrl: string): void {
  db.prepare(
    `DELETE FROM kb_chunks
     WHERE tenant_id = ?
       AND document_id IN (
         SELECT id FROM kb_documents WHERE tenant_id = ? AND source_url = ?
       )`,
  ).run(tenantId, tenantId, sourceUrl);
  const metadataNeedle = `%${escapeLike(`"sourceUrl":${JSON.stringify(sourceUrl)}`)}%`;
  try {
    db.prepare(
      `DELETE FROM kb_chunks WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'`,
    ).run(tenantId, metadataNeedle);
  } catch {
    // Metadata sweep is legacy cleanup; the document join above is primary.
  }
}

/** Normalise a page URL for seen/stored comparison (host case, trailing slash). */
export function normalizePageUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    const host = u.host.toLowerCase().replace(/^www\./, '');
    return `${u.protocol}//${host}${path}${u.search}`;
  } catch {
    return raw;
  }
}

export interface SweepGuardInput {
  /** Job/request payload; retryDocumentId / partial / sweepStale flags live here. */
  payload?: Record<string, unknown> | null;
  crawlUrl: string;
  maxDepth?: number | null;
  maxPages?: number | null;
  /** Pages this crawl actually returned. */
  docsSeen: number;
  /** Pages that failed processing during this crawl. */
  pagesFailed?: number;
}

/**
 * Absence only proves deletion on a FULL crawl. A single-document retry
 * (admin retry enqueues maxDepth 1 / maxPages 5 for one page URL), a
 * page-capped crawl, or a crawl with processing failures must NEVER
 * sweep: unseen pages are simply unreached, and sweeping them deletes
 * the tenant's whole site knowledge. Returns the block reason, or null
 * when sweeping is allowed.
 */
export function sweepBlockReason(input: SweepGuardInput): string | null {
  const payload = input.payload || {};
  if (payload.retryDocumentId) return 'single-document retry crawl';
  if (payload.partial === true) return 'partial crawl';
  if (payload.sweepStale === false) return 'sweep disabled by caller';
  if (input.docsSeen <= 0) return 'crawl saw no pages';
  if ((input.pagesFailed || 0) > 0) return 'crawl had page failures';
  const pageCap = input.maxPages || 0;
  if (pageCap > 0 && input.docsSeen >= pageCap) return 'crawl hit the page cap';
  if (payload.fullCrawl === true) return null;
  // Without an explicit full-crawl declaration, only a root crawl with
  // real depth counts as full-site coverage. A deep page URL is a
  // targeted (re)fetch of one page, however it was enqueued.
  let path = '/';
  try { path = new URL(input.crawlUrl).pathname; } catch { return 'invalid crawl URL'; }
  if (path !== '/' && path !== '') return 'crawl did not start at the site root';
  if ((input.maxDepth ?? 0) < 2) return 'crawl depth too shallow for full-site coverage';
  return null;
}

/** User-facing warning when the sweep was skipped: removed pages may still answer. */
export function sweepBlockedWarning(reason: string): string {
  return `Removed pages were not purged (${reason}); previously scanned pages may be stale until a full root rescan.`;
}

/** User-facing warning when the mass-delete guard kept unseen pages. */
export function sweepMassDeleteWarning(staleFound: number): string {
  return `${staleFound} previously scanned page(s) were not seen and were kept, because this crawl looked partial. They may be stale; run a full rescan to purge removed pages.`;
}

/** User-facing warning when the sweep itself threw. */
export const SWEEP_FAILED_WARNING =
  'Removed pages could not be purged (cleanup failed); previously scanned pages may be stale until a full root rescan.';

/**
 * Rescan sweep: pages on the crawled host that this crawl no longer
 * sees are deleted (chunks + document), so removed products/policies
 * stop answering. Uploaded documents (no source_url / other host)
 * are never touched. Returns pages swept.
 *
 * Mass-delete guard: a crawl that "lost" more than half the known
 * same-host pages (blocked/robots/challenge partial crawl returning a
 * page or two) is treated as partial and sweeps nothing, unless the
 * caller explicitly declared a full crawl.
 */
export interface SweepStaleResult {
  swept: number;
  /** Same-site pages not seen in this crawl. */
  staleFound: number;
  /** Mass-delete guard kept stale pages; caller should surface this. */
  blockedByMassDeleteGuard: boolean;
}

export function sweepStaleCrawlPagesDetailed(
  db: SqlDatabase,
  tenantId: string,
  crawlUrl: string,
  seenSourceUrls: string[],
  opts?: { explicitFullCrawl?: boolean },
): SweepStaleResult {
  let host = '';
  try { host = new URL(crawlUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch {
    return { swept: 0, staleFound: 0, blockedByMassDeleteGuard: false };
  }
  if (!host || seenSourceUrls.length === 0) {
    return { swept: 0, staleFound: 0, blockedByMassDeleteGuard: false };
  }
  const seen = new Set(seenSourceUrls.map(normalizePageUrl));
  const rows = db.prepare(
    "SELECT id, source_url FROM kb_documents WHERE tenant_id = ? AND source_type = 'url' AND source_url IS NOT NULL",
  ).all(tenantId) as Array<{ id: string; source_url: string }>;
  // www and apex are the same site: a host-spelling change must not
  // strand the old spelling's pages in knowledge forever.
  const sameHost = rows.filter((row) => {
    try {
      return new URL(row.source_url).hostname.toLowerCase().replace(/^www\./, '') === host;
    } catch { return false; }
  });
  const stale = sameHost.filter((row) => !seen.has(normalizePageUrl(row.source_url)));
  if (
    !opts?.explicitFullCrawl
    && sameHost.length >= 4
    && stale.length > sameHost.length / 2
  ) {
    return { swept: 0, staleFound: stale.length, blockedByMassDeleteGuard: true };
  }
  let swept = 0;
  for (const row of stale) {
    // Chunks may also hang off legacy metadata-only rows for this URL.
    deleteChunksForSourceUrl(db, tenantId, row.source_url);
    db.prepare('DELETE FROM kb_chunks WHERE tenant_id = ? AND document_id = ?').run(tenantId, row.id);
    db.prepare('DELETE FROM kb_documents WHERE tenant_id = ? AND id = ?').run(tenantId, row.id);
    swept++;
  }
  return { swept, staleFound: stale.length, blockedByMassDeleteGuard: false };
}

export function sweepStaleCrawlPages(
  db: SqlDatabase,
  tenantId: string,
  crawlUrl: string,
  seenSourceUrls: string[],
  opts?: { explicitFullCrawl?: boolean },
): number {
  return sweepStaleCrawlPagesDetailed(db, tenantId, crawlUrl, seenSourceUrls, opts).swept;
}

// ─── Delete everywhere ────────────────────────────────────────────

export interface DeleteKnowledgeInput {
  /** Primary SaaS db holding kb_documents/kb_chunks. */
  primaryDb: SqlDatabase;
  /**
   * SQLite knowledge-pipeline db holding knowledge_snapshots /
   * knowledge_vectors / knowledge_queue. May be the same handle as
   * primaryDb locally; omit when unknown (snapshot/vector cleanup is
   * then skipped, durable chunks are still deleted).
   */
  knowledgeDb?: SqlDatabase | null;
  tenantId: string;
  /** Every id the document is known by (kb_documents id, pipeline id…). */
  documentIds: string[];
  /** Source URLs the document is known by (page URL, upload://<id>…). */
  sourceUrls?: string[];
  /** Filenames/titles snapshot chunks may carry as originalName. */
  originalNames?: string[];
  /**
   * Snapshot/vector chunks for crawled pages carry no reliable link
   * back to the kb_documents row (no sourceUrl in chunk metadata).
   * When identification fails, purge the tenant's snapshot/vector
   * cache rather than let deleted content resurrect through the
   * snapshot fallback. Durable kb_chunks are unaffected.
   */
  purgeCacheIfUnmatched?: boolean;
}

export interface DeleteKnowledgeResult {
  found: boolean;
  documentsDeleted: number;
  chunksDeleted: number;
  snapshotChunksRemoved: number;
  snapshotsDeleted: number;
  vectorsDeleted: number;
  queueRowsDeleted: number;
  cachePurged: boolean;
}

function tableExists(db: SqlDatabase, table: string): boolean {
  try {
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table) as { name: string } | undefined;
    return !!row;
  } catch {
    return false; // PostgreSQL primary: pipeline tables never live there.
  }
}

function changesOf(result: unknown): number {
  return (result as { changes?: number })?.changes ?? 0;
}

/**
 * Delete a knowledge document from EVERY store it can answer from:
 * kb_chunks + kb_documents (primary db, matched by document id, by
 * source_url — uploads persist under upload://<pipelineId> with a
 * different kb_documents id — and by chunk metadata), plus the
 * pipeline snapshot/vector/queue stores (all snapshot versions, not
 * just the latest: the chat fallback reads the newest ten).
 */
export function deleteKnowledgeEverywhere(input: DeleteKnowledgeInput): DeleteKnowledgeResult {
  const { primaryDb, tenantId } = input;
  const ids = new Set(input.documentIds.filter(Boolean));
  const sourceUrls = new Set((input.sourceUrls || []).filter(Boolean));
  for (const id of ids) sourceUrls.add(`upload://${id}`);
  const originalNames = new Set((input.originalNames || []).filter(Boolean));
  const result: DeleteKnowledgeResult = {
    found: false, documentsDeleted: 0, chunksDeleted: 0,
    snapshotChunksRemoved: 0, snapshotsDeleted: 0, vectorsDeleted: 0,
    queueRowsDeleted: 0, cachePurged: false,
  };

  // Resolve every kb_documents row this document owns, learning its
  // other ids/URLs/filename along the way.
  try {
    const rows = primaryDb.prepare(
      'SELECT id, filename, source_url FROM kb_documents WHERE tenant_id = ?',
    ).all(tenantId) as Array<{ id: string; filename: string | null; source_url: string | null }>;
    for (const row of rows) {
      if (ids.has(row.id) || (row.source_url && sourceUrls.has(row.source_url))) {
        ids.add(row.id);
        if (row.source_url) sourceUrls.add(row.source_url);
        if (row.filename) originalNames.add(row.filename);
        result.found = true;
      }
    }
  } catch { /* kb_documents absent on a fresh install */ }

  for (const id of ids) {
    try {
      result.chunksDeleted += changesOf(primaryDb.prepare(
        'DELETE FROM kb_chunks WHERE tenant_id = ? AND document_id = ?',
      ).run(tenantId, id));
    } catch { /* table absent */ }
    // Legacy chunks whose document link only lives in metadata.
    for (const key of ['documentId', 'sourceUrl'] as const) {
      const value = key === 'documentId' ? id : `upload://${id}`;
      try {
        result.chunksDeleted += changesOf(primaryDb.prepare(
          `DELETE FROM kb_chunks WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'`,
        ).run(tenantId, `%${escapeLike(`"${key}":${JSON.stringify(value)}`)}%`));
      } catch { /* best-effort legacy cleanup */ }
    }
  }
  for (const url of sourceUrls) {
    if (url.startsWith('upload://')) continue; // handled above
    try {
      deleteChunksForSourceUrl(primaryDb, tenantId, url);
    } catch { /* best-effort */ }
  }
  for (const id of ids) {
    try {
      result.documentsDeleted += changesOf(primaryDb.prepare(
        'DELETE FROM kb_documents WHERE tenant_id = ? AND id = ?',
      ).run(tenantId, id));
    } catch { /* table absent */ }
  }
  if (result.documentsDeleted > 0 || result.chunksDeleted > 0) result.found = true;

  // Pipeline stores (SQLite). Skip silently when absent/not SQLite.
  const kdb = input.knowledgeDb;
  if (kdb) {
    const chunkMatches = (chunk: any): boolean => {
      if (!chunk || typeof chunk !== 'object') return false;
      if (chunk.documentId && ids.has(String(chunk.documentId))) return true;
      const meta = chunk.metadata || {};
      if (meta.documentId && ids.has(String(meta.documentId))) return true;
      if (meta.sourceUrl && sourceUrls.has(String(meta.sourceUrl))) return true;
      if (meta.originalName && originalNames.has(String(meta.originalName))) return true;
      if (meta.originalName && sourceUrls.has(String(meta.originalName))) return true;
      return false;
    };

    if (tableExists(kdb, 'knowledge_snapshots')) {
      const rows = kdb.prepare(
        'SELECT knowledge_version, chunk_data FROM knowledge_snapshots WHERE tenant_id = ?',
      ).all(tenantId) as Array<{ knowledge_version: number; chunk_data: string }>;
      let matchedAny = false;
      for (const row of rows) {
        let chunks: any[] = [];
        try { chunks = JSON.parse(row.chunk_data || '[]'); } catch { chunks = []; }
        if (!Array.isArray(chunks) || chunks.length === 0) continue;
        const kept = chunks.filter((c) => !chunkMatches(c));
        const removed = chunks.length - kept.length;
        if (removed === 0) continue;
        matchedAny = true;
        result.found = true;
        result.snapshotChunksRemoved += removed;
        if (kept.length === 0) {
          result.snapshotsDeleted += changesOf(kdb.prepare(
            'DELETE FROM knowledge_snapshots WHERE tenant_id = ? AND knowledge_version = ?',
          ).run(tenantId, row.knowledge_version));
        } else {
          kdb.prepare(
            'UPDATE knowledge_snapshots SET chunk_data = ? WHERE tenant_id = ? AND knowledge_version = ?',
          ).run(JSON.stringify(kept), tenantId, row.knowledge_version);
        }
      }
      if (!matchedAny && rows.length > 0 && input.purgeCacheIfUnmatched) {
        result.snapshotsDeleted += changesOf(kdb.prepare(
          'DELETE FROM knowledge_snapshots WHERE tenant_id = ?',
        ).run(tenantId));
        result.cachePurged = true;
      }
    }

    if (tableExists(kdb, 'knowledge_vectors')) {
      let matchedAny = false;
      for (const id of ids) {
        const n = changesOf(kdb.prepare(
          'DELETE FROM knowledge_vectors WHERE tenant_id = ? AND document_id = ?',
        ).run(tenantId, id));
        result.vectorsDeleted += n;
        if (n > 0) matchedAny = true;
      }
      for (const name of [...originalNames, ...sourceUrls]) {
        try {
          const n = changesOf(kdb.prepare(
            `DELETE FROM knowledge_vectors WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'`,
          ).run(tenantId, `%${escapeLike(`"originalName":${JSON.stringify(name)}`)}%`));
          result.vectorsDeleted += n;
          if (n > 0) matchedAny = true;
        } catch { /* best-effort */ }
      }
      if (result.vectorsDeleted > 0) result.found = true;
      if (!matchedAny && input.purgeCacheIfUnmatched) {
        const n = changesOf(kdb.prepare(
          'DELETE FROM knowledge_vectors WHERE tenant_id = ?',
        ).run(tenantId));
        if (n > 0) {
          result.vectorsDeleted += n;
          result.cachePurged = true;
        }
      }
    }

    if (tableExists(kdb, 'knowledge_queue')) {
      for (const id of ids) {
        result.queueRowsDeleted += changesOf(kdb.prepare(
          'DELETE FROM knowledge_queue WHERE tenant_id = ? AND document_id = ?',
        ).run(tenantId, id));
      }
      for (const url of sourceUrls) {
        if (!/^https?:\/\//i.test(url)) continue;
        result.queueRowsDeleted += changesOf(kdb.prepare(
          'DELETE FROM knowledge_queue WHERE tenant_id = ? AND original_name = ?',
        ).run(tenantId, url));
      }
      if (result.queueRowsDeleted > 0) result.found = true;
    }
  }

  return result;
}

function ensureKnowledgeBase(db: SqlDatabase, tenantId: string): string {
  const row = db.prepare(
    'SELECT id FROM knowledge_bases WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1',
  ).get(tenantId) as { id: string } | undefined;
  if (row) return row.id;
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, tenantId, 'Website Crawl', now, now);
  return id;
}

function ensurePageDocument(
  db: SqlDatabase,
  tenantId: string,
  knowledgeBaseId: string,
  sourceUrl: string,
  title: string,
): string {
  const row = db.prepare(
    'SELECT id FROM kb_documents WHERE tenant_id = ? AND source_url = ? ORDER BY created_at ASC LIMIT 1',
  ).get(tenantId, sourceUrl) as { id: string } | undefined;
  const now = new Date().toISOString();
  if (row) {
    db.prepare(
      "UPDATE kb_documents SET status = 'published', updated_at = ? WHERE id = ? AND tenant_id = ?",
    ).run(now, row.id, tenantId);
    return row.id;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, status, chunk_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'url', ?, 'published', 0, ?, ?)`,
  ).run(id, knowledgeBaseId, tenantId, title || sourceUrl, sourceUrl, now, now);
  return id;
}

const SALE_MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7,
  aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const SALE_END_RE = /\b(?:sale|current period) ends?\s+(?:on\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+((?:19|20)\d{2}))?|\b(?:sale|current period) ends?\s+(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,?\s+((?:19|20)\d{2}))?/gi;

function saleEndScores(text: string): number[] {
  const scores: number[] = [];
  let m: RegExpExecArray | null;
  SALE_END_RE.lastIndex = 0;
  while ((m = SALE_END_RE.exec(text)) !== null) {
    const day = m[1] ? +m[1] : +m[5];
    const month = SALE_MONTHS[(m[2] || m[4]).toLowerCase()];
    const year = m[3] ? +m[3] : m[6] ? +m[6] : 0;
    if (day && month) scores.push(year * 10000 + month * 100 + day);
  }
  for (const sm of text.matchAll(/Sale ends at:\s*(\d{4})-(\d{2})-(\d{2})/gi)) {
    scores.push(+sm[1] * 10000 + (+sm[2]) * 100 + (+sm[3]));
  }
  return scores;
}

/**
 * Stale sale-end purge (live PR233 2026-12-26): a rescan whose
 * pages are all unchanged short-circuits, so an old "sale ends
 * 22 December" chunk from a superseded page/banner survived
 * forever beside the new 31 Dec record and the widget quoted
 * the stale date. When the incoming crawl evidences a later
 * sale end, strip every older sale-end sentence from stored
 * chunks (the rest of the chunk — prices, policies — stays);
 * a chunk left with nothing meaningful is deleted. Generic
 * for any tenant/sale; no later date evidenced, no purge.
 */
function purgeStaleSaleChunks(
  db: SqlDatabase, tenantId: string, incomingScores: number[], completeCrawl = false,
  keepAutoExtend = true,
): void {
  // Superseded semantics (D17): any stored sale end the crawl does
  // not evidence is superseded (extended OR shortened); a complete
  // crawl evidencing no sale purges the removed sale entirely.
  if (!incomingScores.length && !completeCrawl) return;
  try {
    const rows = db.prepare(
      `SELECT id, content FROM kb_chunks WHERE tenant_id = ? AND (LOWER(content) LIKE '%sale end%' OR LOWER(content) LIKE '%current period end%' OR LOWER(content) LIKE '%sale auto-extends%')`,
    ).all(tenantId) as Array<{ id: string; content: string }>;
    const isKept = (score: number) => incomingScores.some((k) =>
      k === score || (k % 10000 === score % 10000 && (k < 10000 || score < 10000)));
    const isStale = (s: number) => !isKept(s);
    for (const row of rows) {
      const scores = saleEndScores(row.content);
      const stripAuto = !keepAutoExtend
        && /sale auto-extends|week[- ]to[- ]week/i.test(row.content);
      if (!scores.some(isStale) && !stripAuto) continue;
      const keptRemains = scores.some((x) => !isStale(x));
      const cleaned = row.content
        .split(/(?<=[.!?])\s+|\n+/)
        .filter((sentence) => {
          const s = saleEndScores(sentence);
          if (s.length && s.every(isStale)) return false;
          if (!keptRemains && /^Sale (starts at|ends at|timezone|auto-extends)/i.test(sentence.trim())) return false;
          if (stripAuto && /^Sale auto-extends/i.test(sentence.trim())) return false;
          return true;
        })
        .map((sentence) => stripAuto
          ? sentence.replace(/[,\s—-]*(?:extended|auto-extends|renewed|rolls over)\s+week[- ]to[- ]week(?:\s+while it remains on)?/i, '')
          : sentence)
        .join('\n')
        .trim();
      if (cleaned === row.content.trim()) continue;
      if (cleaned.length < 20) {
        db.prepare('DELETE FROM kb_chunks WHERE id = ? AND tenant_id = ?').run(row.id, tenantId);
      } else {
        db.prepare('UPDATE kb_chunks SET content = ? WHERE id = ? AND tenant_id = ?')
          .run(cleaned, row.id, tenantId);
      }
    }
  } catch {
    // Best-effort: purge failure must not lose the crawl persist.
  }
}

/**
 * Persist crawled pages to kb_chunks on the primary database (PostgreSQL
 * in production, SQLite locally): ~1200-char chunks, embeddings when a
 * provider is configured, replace-by-sourceUrl so a rescan never leaves
 * stale copies of a page behind. Pages sharing a sourceUrl in one batch
 * (crawled page + labelled product record) are stored together.
 */
export async function persistCrawledPages(
  opts: PersistCrawledPagesOptions,
): Promise<PersistCrawledPagesResult> {
  const { db, tenantId } = opts;

  // Group by sourceUrl, chunking each page, under per-page and
  // per-crawl chunk budgets so embedding/DB cost is bounded (P1-3).
  // Pages past the total cap are skipped entirely, keeping any
  // previously stored chunks for them.
  const bySource = new Map<string, { title: string; chunks: Array<{ content: string; metadata: Record<string, unknown> }> }>();
  let plannedChunks = 0;
  let chunksTruncated = 0;
  for (const page of opts.pages) {
    if (!page.sourceUrl || !page.content?.trim()) continue;
    let pieces = chunkPageText(page.content);
    if (pieces.length > MAX_PERSIST_CHUNKS_PER_PAGE) {
      chunksTruncated += pieces.length - MAX_PERSIST_CHUNKS_PER_PAGE;
      pieces = pieces.slice(0, MAX_PERSIST_CHUNKS_PER_PAGE);
    }
    const room = MAX_PERSIST_CHUNKS_PER_CRAWL - plannedChunks;
    if (room <= 0) { chunksTruncated += pieces.length; continue; }
    if (pieces.length > room) {
      chunksTruncated += pieces.length - room;
      pieces = pieces.slice(0, room);
    }
    if (pieces.length === 0) continue;
    plannedChunks += pieces.length;
    let entry = bySource.get(page.sourceUrl);
    if (!entry) {
      entry = { title: page.title || '', chunks: [] };
      bySource.set(page.sourceUrl, entry);
    }
    if (!entry.title && page.title) entry.title = page.title;
    for (const piece of pieces) {
      entry.chunks.push({ content: piece, metadata: page.metadata || {} });
    }
  }
  if (bySource.size === 0) return { chunksStored: 0, pagesStored: 0, embeddedChunks: 0, chunksTruncated };

  const incomingSaleScores = saleKeepScores(opts.pages.map((p) => p.content || ''));
  const incomingAutoExtend = opts.pages.some(
    (p) => parseSaleAutoExtend(p.content || '').autoExtend === 'weekly');
  // Unchanged-content short-circuit (security8): a duplicate upload
  // (content-hash dedupe returns no pipeline chunks, so the fallback
  // text re-persists) and an unchanged rescan page both re-embedded
  // and rewrote every chunk. When the stored chunks for a sourceUrl
  // are content-identical — and already embedded, if a provider is
  // configured now — leave them untouched. Count first (cheap);
  // contents are only read when counts match.
  const unchanged = new Map<string, { chunks: number; embedded: number }>();
  for (const [sourceUrl, entry] of bySource) {
    try {
      const countRow = db.prepare(
        `SELECT COUNT(*) AS c FROM kb_chunks
         WHERE tenant_id = ?
           AND document_id IN (
             SELECT id FROM kb_documents WHERE tenant_id = ? AND source_url = ?
           )`,
      ).get(tenantId, tenantId, sourceUrl) as { c: number } | undefined;
      if (!countRow || Number(countRow.c) !== entry.chunks.length) continue;
      const rows = db.prepare(
        `SELECT content, embedding FROM kb_chunks
         WHERE tenant_id = ?
           AND document_id IN (
             SELECT id FROM kb_documents WHERE tenant_id = ? AND source_url = ?
           )`,
      ).all(tenantId, tenantId, sourceUrl) as Array<{ content: string; embedding: unknown }>;
      const stored = rows.map((r) => r.content).sort();
      const incoming = entry.chunks.map((c) => c.content).sort();
      if (!stored.every((c, i) => c === incoming[i])) continue;
      const embeddedCount = rows.filter((r) => r.embedding != null).length;
      // Stored keyword-only chunks must still gain vectors when a
      // provider is configured now — only skip fully-embedded sets.
      if (opts.embedTexts && embeddedCount < rows.length) continue;
      unchanged.set(sourceUrl, { chunks: rows.length, embedded: embeddedCount });
    } catch {
      // Best-effort: any lookup failure falls back to full persist.
    }
  }
  let chunksSkippedUnchanged = 0;
  for (const [sourceUrl, info] of unchanged) {
    bySource.delete(sourceUrl);
    chunksSkippedUnchanged += info.chunks;
  }
  if (bySource.size === 0) {
    purgeStaleSaleChunks(db, tenantId, incomingSaleScores, opts.completeCrawl, incomingAutoExtend);
    return {
      chunksStored: chunksSkippedUnchanged,
      pagesStored: unchanged.size,
      embeddedChunks: [...unchanged.values()].reduce((a, i) => a + i.embedded, 0),
      chunksTruncated,
      chunksSkippedUnchanged,
    };
  }

  // Embed everything up front; a provider failure must not lose the
  // knowledge itself — chunks then rely on keyword ranking.
  const allChunks = [...bySource.values()].flatMap((e) => e.chunks);
  let embeddings: Array<number[] | null> = allChunks.map(() => null);
  if (opts.embedTexts) {
    // Batched (64) instead of one unbounded embedding array; a failed
    // batch degrades only those chunks to keyword ranking.
    const EMBED_BATCH = 64;
    for (let i = 0; i < allChunks.length; i += EMBED_BATCH) {
      const batch = allChunks.slice(i, i + EMBED_BATCH);
      try {
        const vectors = await opts.embedTexts(batch.map((c) => c.content));
        batch.forEach((_, j) => {
          const v = vectors[j];
          embeddings[i + j] = Array.isArray(v) && v.length > 0 ? v : null;
        });
      } catch {
        // embeddings stay null for this batch
      }
    }
  }

  const knowledgeBaseId = ensureKnowledgeBase(db, tenantId);
  const now = new Date().toISOString();
  let chunksStored = 0;
  let embeddedChunks = 0;
  let cursor = 0;

  for (const [sourceUrl, entry] of bySource) {
    deleteChunksForSourceUrl(db, tenantId, sourceUrl);
    const documentId = ensurePageDocument(db, tenantId, knowledgeBaseId, sourceUrl, entry.title);
    // Batch multi-row inserts: one sync bridge op per 25 chunks instead
    // of one per chunk (205 chunks = 205 event-loop-blocking ops, which
    // stalled/tripped the bridge and lost the whole scan persist).
    const rows: unknown[][] = entry.chunks.map((chunk, chunkIndex) => {
      const vector = embeddings[cursor++];
      if (vector) embeddedChunks++;
      const metadata = JSON.stringify({
        ...chunk.metadata,
        title: entry.title,
        sourceUrl,
        chunkIndex,
        crawledBy: opts.crawledBy,
        ...(vector && opts.embeddingModel ? { embeddingModel: opts.embeddingModel } : {}),
        ...(opts.jobId ? { jobId: opts.jobId } : {}),
      });
      return [
        randomUUID(), documentId, knowledgeBaseId, tenantId,
        chunk.content,
        vector ? serializeEmbedding(vector) : null,
        metadata, now,
      ];
    });
    for (let i = 0; i < rows.length; i += 25) {
      const batch = rows.slice(i, i + 25);
      const placeholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
      db.prepare(
        `INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, embedding, metadata, created_at)
         VALUES ${placeholders}`,
      ).run(...batch.flat());
      chunksStored += batch.length;
    }
    db.prepare(
      'UPDATE kb_documents SET chunk_count = ?, updated_at = ? WHERE id = ? AND tenant_id = ?',
    ).run(entry.chunks.length, now, documentId, tenantId);
  }

  if (chunksTruncated > 0) {
    console.warn(
      `[knowledge-indexing] crawl for tenant ${tenantId} truncated: ${chunksTruncated} chunk(s) ` +
      `beyond the per-crawl budget (${MAX_PERSIST_CHUNKS_PER_CRAWL}) were not indexed.`,
    );
  }
  purgeStaleSaleChunks(db, tenantId, incomingSaleScores, opts.completeCrawl, incomingAutoExtend);
  return {
    chunksStored: chunksStored + chunksSkippedUnchanged,
    pagesStored: bySource.size + unchanged.size,
    embeddedChunks: embeddedChunks
      + [...unchanged.values()].reduce((a, i) => a + i.embedded, 0),
    chunksTruncated,
    chunksSkippedUnchanged,
  };
}

/**
 * Placeholder/malformed embedding-key shape checks. Mirror of
 * isPlaceholderEmbeddingKey / isMalformedEmbeddingKey in
 * knowledge-pipeline embeddings/provider-from-env.ts (and
 * scripts/validate-env.js) — keep the markers in sync. A
 * placeholder (sk-or-xxxx… from .env.example), quoted paste or
 * internal-whitespace value previously installed a provider and
 * read 'hybrid' while every embed failed provider auth, and a
 * whitespace-only OPENROUTER_API_KEY shadowed a real
 * OPENAI_API_KEY (preflight trims and stayed green).
 */
export function isPlaceholderEmbeddingKey(value: string | null | undefined): boolean {
  const key = String(value || '').trim();
  if (!key) return false;
  const lower = key.toLowerCase();
  return ['changeme', 'change-me', 'change_me', 'placeholder',
    'your-', 'your_', 'replace-me', 'replace_me', 'example-secret',
    'do-not-use-in-production'].some((m) => lower.includes(m))
    || /x{4,}/.test(lower)
    || /^(.)\1+$/.test(key);
}

export function isMalformedEmbeddingKey(
  value: string | null | undefined,
  provider?: 'openrouter' | 'openai',
): boolean {
  const key = String(value || '').trim();
  if (!key) return false;
  if (/\s/.test(key) || /^["']/.test(key)) return true;
  if (!provider) return false;
  // Wrong-provider paste (ops 2232): a known other-provider prefix
  // can never authenticate to this endpoint yet read 'hybrid'.
  if (/^(?:gsk_|xai-|AIza|AQ\.|re_|SG\.)/.test(key)) return true;
  if (provider === 'openrouter') return key.startsWith('sk-') && !key.startsWith('sk-or-');
  return key.startsWith('sk-ant-') || key.startsWith('sk-or-');
}

interface ResolvedEmbeddingKey {
  key: string;
  openRouter: boolean;
  usable: boolean;
}

/** First non-blank trimmed key wins (OpenRouter first); a
 *  placeholder/malformed chosen key shadows any real fallback
 *  behind it — same rule as the mail key — so the honest state
 *  is no provider until the dashboard value is fixed. */
function resolveEmbeddingKey(explicitKey?: string): ResolvedEmbeddingKey | null {
  const openRouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const fallbackKey = (explicitKey || '').trim()
    || (process.env.OPENAI_API_KEY || '').trim();
  const key = openRouterKey || fallbackKey;
  if (!key) return null;
  return {
    key,
    openRouter: !!openRouterKey,
    usable: !isPlaceholderEmbeddingKey(key)
      && !isMalformedEmbeddingKey(key, openRouterKey ? 'openrouter' : 'openai'),
  };
}

/** Trimmed first-non-blank embedding key for wiring/deps, or
 *  undefined when neither env name carries a value. */
export function configuredEmbeddingApiKey(): string | undefined {
  return (process.env.OPENROUTER_API_KEY || '').trim()
    || (process.env.OPENAI_API_KEY || '').trim()
    || undefined;
}

/** EMBEDDING_MODEL override guard (ops 0032): a placeholder/quoted/
 *  spaced model name can never embed — used verbatim every embed
 *  failed provider 400 while retrieval read 'hybrid'. Falls back to
 *  the endpoint default; preflight errors by name. Mirror of
 *  usableModelName (conversation-brain.ts) — keep in sync. */
export function usableEmbeddingModelName(raw: string | undefined, fallback: string): string {
  const model = (raw || '').trim();
  if (!model) return fallback;
  if (isPlaceholderEmbeddingKey(model) || /\s/.test(model) || /^["']/.test(model)) return fallback;
  return model;
}

/** Which env name the chosen embedding key came from (name only,
 *  for boot logs — never the value), or null when unset/blank. */
export function chosenEmbeddingKeyEnv(): 'OPENROUTER_API_KEY' | 'OPENAI_API_KEY' | null {
  if ((process.env.OPENROUTER_API_KEY || '').trim()) return 'OPENROUTER_API_KEY';
  if ((process.env.OPENAI_API_KEY || '').trim()) return 'OPENAI_API_KEY';
  return null;
}

/**
 * Build an embedTexts function from environment configuration, or null
 * when no usable embedding provider is configured.
 */
export function embeddingProviderFromEnv(
  explicitKey?: string,
): ((texts: string[], signal?: AbortSignal) => Promise<number[][]>) | null {
  const resolved = resolveEmbeddingKey(explicitKey);
  if (!resolved || !resolved.usable) return null;
  const apiKey = resolved.key;
  const apiUrl = resolved.openRouter
    ? 'https://openrouter.ai/api/v1/embeddings'
    : 'https://api.openai.com/v1/embeddings';
  const model = usableEmbeddingModelName(process.env.EMBEDDING_MODEL,
    resolved.openRouter ? 'openai/text-embedding-3-small' : 'text-embedding-3-small');
  return async (texts: string[], callerSignal?: AbortSignal) => {
    const results: number[][] = [];
    const BATCH = 64;
    // lat1153: a caller with a tighter bound (query embedding, 800ms)
    // can abort the actual fetch; without this its timeout race only
    // abandoned the request, which held its socket and provider quota
    // for the full 30s indexing bound and discarded the result.
    // Indexing callers pass no signal and keep the 30s bound per batch.
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 8000));
      const bound = AbortSignal.timeout(30000);
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, bound])
        : bound;
      const resp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, input: batch }),
        signal,
      });
      if (!resp.ok) throw new Error(`Embedding API error: ${resp.status}`);
      const data = (await resp.json()) as any;
      const rows = (data.data || []).slice().sort((a: any, b: any) => a.index - b.index);
      for (let j = 0; j < batch.length; j++) results.push(rows[j]?.embedding || []);
    }
    return results;
  };
}

/**
 * Purge every knowledge-pipeline row for a tenant (workspace/account
 * deletion). The pipeline stores — snapshots and vectors holding the
 * full text of the customer's crawled pages and uploads — live in a
 * separate SQLite file when the primary db is PostgreSQL, with bare
 * tenant_id columns and no FK, so deleting the tenant row alone left
 * the entire knowledge base behind. Table-guarded so it is safe to
 * call with the primary db handle on SQLite deployments (where the
 * pipeline tables may or may not exist) and a no-op for tables a
 * deployment never created. Returns rows deleted per table.
 */
export function purgeTenantKnowledgePipeline(
  knowledgeDb: SqlDatabase | null | undefined,
  tenantId: string,
): Record<string, number> {
  const deleted: Record<string, number> = {};
  if (!knowledgeDb) return deleted;
  const tables = [
    'knowledge_snapshots', 'knowledge_vectors', 'knowledge_queue',
    'knowledge_documents', 'knowledge_chunks', 'knowledge_relations',
    'knowledge_versions', 'knowledge_monitoring',
  ];
  for (const table of tables) {
    if (!tableExists(knowledgeDb, table)) continue;
    try {
      deleted[table] = changesOf(
        knowledgeDb.prepare(`DELETE FROM ${table} WHERE tenant_id = ?`).run(tenantId),
      );
    } catch {
      // A legacy table without tenant_id must not block deletion of
      // the rest; the caller logs the purge result.
      deleted[table] = 0;
    }
  }
  return deleted;
}

/** Model label for the configured provider, or null when keyword-only. */
export function embeddingModelLabel(explicitKey?: string): string | null {
  const resolved = resolveEmbeddingKey(explicitKey);
  if (!resolved || !resolved.usable) return null;
  return usableEmbeddingModelName(process.env.EMBEDDING_MODEL,
    resolved.openRouter ? 'openai/text-embedding-3-small' : 'text-embedding-3-small');
}

/** Honest retrieval mode for the current configuration. */
export function retrievalMode(explicitKey?: string): 'hybrid' | 'bm25-only' {
  return embeddingModelLabel(explicitKey) ? 'hybrid' : 'bm25-only';
}

export interface BackfillEmbeddingsResult {
  mode: 'hybrid' | 'bm25-only';
  scanned: number;
  embedded: number;
  remaining: number;
}

/**
 * Backfill embeddings for kb_chunks stored before a provider was
 * configured (or after a provider outage at crawl time). Tenant-scoped
 * when tenantId is given; without a real provider this is an honest
 * no-op reporting bm25-only — mock vectors are never written. Rows
 * are claimed by `embedding IS NULL` on update so a concurrent rescan
 * replacement is never overwritten with a stale vector.
 */
export async function backfillChunkEmbeddings(opts: {
  db: SqlDatabase;
  tenantId?: string;
  embedTexts?: ((texts: string[]) => Promise<number[][]>) | null;
  embeddingModel?: string | null;
  limit?: number;
}): Promise<BackfillEmbeddingsResult> {
  const limit = Math.max(1, Math.min(opts.limit || 500, 5000));
  const where = opts.tenantId
    ? 'tenant_id = ? AND embedding IS NULL AND LENGTH(content) > 0'
    : 'embedding IS NULL AND LENGTH(content) > 0';
  const params = opts.tenantId ? [opts.tenantId] : [];
  let remaining = 0;
  try {
    const row = opts.db.prepare(
      `SELECT COUNT(*) AS c FROM kb_chunks WHERE ${where}`,
    ).get(...params) as any;
    remaining = Number(row?.c || 0);
  } catch {
    return { mode: opts.embedTexts ? 'hybrid' : 'bm25-only', scanned: 0, embedded: 0, remaining: 0 };
  }
  if (!opts.embedTexts || remaining === 0) {
    return { mode: opts.embedTexts ? 'hybrid' : 'bm25-only', scanned: 0, embedded: 0, remaining };
  }
  const rows = opts.db.prepare(
    `SELECT id, tenant_id, content, metadata FROM kb_chunks WHERE ${where} ORDER BY created_at ASC LIMIT ?`,
  ).all(...params, limit) as Array<{ id: string; tenant_id: string; content: string; metadata: string | null }>;
  let embedded = 0;
  const BATCH = 64;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    let vectors: number[][];
    try {
      vectors = await opts.embedTexts(batch.map((r) => r.content));
    } catch {
      break; // provider outage: keep what landed, report the rest
    }
    for (let j = 0; j < batch.length; j++) {
      const v = vectors[j];
      if (!Array.isArray(v) || v.length === 0) continue;
      let metadata = batch[j].metadata;
      if (opts.embeddingModel) {
        try {
          const meta = JSON.parse(metadata || '{}');
          meta.embeddingModel = opts.embeddingModel;
          metadata = JSON.stringify(meta);
        } catch { /* keep original metadata */ }
      }
      const res = opts.db.prepare(
        'UPDATE kb_chunks SET embedding = ?, metadata = ? WHERE id = ? AND tenant_id = ? AND embedding IS NULL',
      ).run(serializeEmbedding(v), metadata, batch[j].id, batch[j].tenant_id) as any;
      if (Number(res?.changes || 0) > 0) embedded++;
    }
  }
  return { mode: 'hybrid', scanned: rows.length, embedded, remaining: remaining - embedded };
}
