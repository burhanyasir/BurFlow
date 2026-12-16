import { randomUUID } from 'crypto';
import type { SqlDatabase } from '@conversation-engine/saas-core';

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
export function rankChunks<T extends RankableChunk>(
  query: string,
  chunks: T[],
  queryEmbedding?: number[] | null,
): RankedChunk<T>[] {
  if (chunks.length === 0) return [];
  const queryTerms = [...new Set(tokenizeForSearch(query))];
  const priceIntent = PRICE_INTENT_RE.test(query || '');
  const phrase = (query || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const docs = chunks.map((chunk) => {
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
    return { chunk, tf, length: Math.max(length, 1) };
  });

  const avgLength = docs.reduce((s, d) => s + d.length, 0) / docs.length;
  const docFreq = new Map<string, number>();
  for (const term of queryTerms) {
    docFreq.set(term, docs.filter((d) => d.tf.has(term)).length);
  }

  const K1 = 1.2;
  const B = 0.75;
  const N = docs.length;

  const ranked = docs.map(({ chunk, tf, length }) => {
    let keywordScore = 0;
    for (const term of queryTerms) {
      const freq = tf.get(term) || 0;
      if (freq === 0) continue;
      const df = docFreq.get(term) || 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      keywordScore += idf * ((freq * (K1 + 1)) / (freq + K1 * (1 - B + B * (length / avgLength))));
    }
    if (phrase.length >= 8 && chunk.content.toLowerCase().includes(phrase)) {
      keywordScore += 2;
    }
    if (priceIntent && CURRENCY_AMOUNT_RE.test(chunk.content)) {
      keywordScore += 1.5;
      // A priced chunk that also names the asked-about product must beat
      // generic pages that merely mention it (nav/collection text): the
      // product record is where the exact price lives.
      // queryTerms are stemmed (pricing -> price); named hits are
      // exact stemmed-token matches from the tf map — substring
      // matching let "vest" hit "investment" and "mat" hit
      // "material", boosting the wrong priced chunk.
      const namedTerms = queryTerms.filter((t) => !/^(price|cost|fee|rate|charge|discount|sale|offer|deal|much)$/.test(t));
      const namedHits = namedTerms.filter((t) => tf.has(t)).length;
      if (namedTerms.length > 0 && namedHits === namedTerms.length) keywordScore += 4;
      else if (namedHits > 0) keywordScore += 2;
      if (/^Product:/m.test(chunk.content)) keywordScore += 1.5;
    }
    const vectorScore = queryEmbedding && chunk.embedding && chunk.embedding.length > 0
      ? cosineSimilarity(queryEmbedding, chunk.embedding)
      : 0;
    // Keyword score is unbounded; squash it so a strong vector match can
    // still win, while keyword-only deployments keep pure BM25 order.
    const score = queryEmbedding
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
  jobId?: string;
}

export interface PersistCrawledPagesResult {
  chunksStored: number;
  pagesStored: number;
  embeddedChunks: number;
}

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

/**
 * Rescan sweep: pages on the crawled host that this crawl no longer
 * sees are deleted (chunks + document), so removed products/policies
 * stop answering. Uploaded documents (no source_url / other host)
 * are never touched. Returns pages swept.
 */
export function sweepStaleCrawlPages(
  db: SqlDatabase,
  tenantId: string,
  crawlUrl: string,
  seenSourceUrls: string[],
): number {
  let host = '';
  try { host = new URL(crawlUrl).hostname; } catch { return 0; }
  if (!host || seenSourceUrls.length === 0) return 0;
  const seen = new Set(seenSourceUrls);
  const rows = db.prepare(
    "SELECT id, source_url FROM kb_documents WHERE tenant_id = ? AND source_type = 'url' AND source_url IS NOT NULL",
  ).all(tenantId) as Array<{ id: string; source_url: string }>;
  let swept = 0;
  for (const row of rows) {
    let rowHost = '';
    try { rowHost = new URL(row.source_url).hostname; } catch { continue; }
    if (rowHost !== host || seen.has(row.source_url)) continue;
    db.prepare('DELETE FROM kb_chunks WHERE tenant_id = ? AND document_id = ?').run(tenantId, row.id);
    db.prepare('DELETE FROM kb_documents WHERE tenant_id = ? AND id = ?').run(tenantId, row.id);
    swept++;
  }
  return swept;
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

  // Group by sourceUrl, chunking each page.
  const bySource = new Map<string, { title: string; chunks: Array<{ content: string; metadata: Record<string, unknown> }> }>();
  for (const page of opts.pages) {
    if (!page.sourceUrl || !page.content?.trim()) continue;
    const pieces = chunkPageText(page.content);
    if (pieces.length === 0) continue;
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
  if (bySource.size === 0) return { chunksStored: 0, pagesStored: 0, embeddedChunks: 0 };

  // Embed everything up front; a provider failure must not lose the
  // knowledge itself — chunks then rely on keyword ranking.
  const allChunks = [...bySource.values()].flatMap((e) => e.chunks);
  let embeddings: Array<number[] | null> = allChunks.map(() => null);
  if (opts.embedTexts) {
    try {
      const vectors = await opts.embedTexts(allChunks.map((c) => c.content));
      embeddings = allChunks.map((_, i) => {
        const v = vectors[i];
        return Array.isArray(v) && v.length > 0 ? v : null;
      });
    } catch {
      embeddings = allChunks.map(() => null);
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

  return { chunksStored, pagesStored: bySource.size, embeddedChunks };
}

/**
 * Build an embedTexts function from environment configuration, or null
 * when no real embedding provider is configured.
 */
export function embeddingProviderFromEnv(
  explicitKey?: string,
): ((texts: string[]) => Promise<number[][]>) | null {
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  const apiKey = openRouterKey || explicitKey || process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  const apiUrl = openRouterKey
    ? 'https://openrouter.ai/api/v1/embeddings'
    : 'https://api.openai.com/v1/embeddings';
  const model = openRouterKey ? 'openai/text-embedding-3-small' : 'text-embedding-3-small';
  return async (texts: string[]) => {
    const results: number[][] = [];
    const BATCH = 64;
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 8000));
      const resp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, input: batch }),
        signal: AbortSignal.timeout(30000),
      });
      if (!resp.ok) throw new Error(`Embedding API error: ${resp.status}`);
      const data = (await resp.json()) as any;
      const rows = (data.data || []).slice().sort((a: any, b: any) => a.index - b.index);
      for (let j = 0; j < batch.length; j++) results.push(rows[j]?.embedding || []);
    }
    return results;
  };
}
