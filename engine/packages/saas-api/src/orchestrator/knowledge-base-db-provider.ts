import {
  KnowledgeBaseProvider,
  KnowledgeEntry,
  DefaultKnowledgeBaseProvider,
  DiscernedTopic,
  fuzzyResolveTopic,
  isToolPageChunk,
  queryAsksAboutTool,
  romanUrduRewrite,
  rrfFuse,
} from '@conversation-engine/conversation-orchestrator';
import { TopicResponseTemplateRepository, sanitizeCrawledContent, pickSaleRecord } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import {
  deserializeEmbedding,
  embeddingProviderFromEnv,
  rankChunks,
  retrievalMode,
  sliceChunkToBudget,
  tokenizeForSearch,
} from '../utils/knowledge-indexing';
import { createHash } from 'crypto';
import { dedupeSnapshotChunks, clearRegisteredKnowledgeCaches } from '../utils/knowledge-chunks';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';

/** Registry of live provider instances so invalidation actually clears. */
const providerRegistry = new Set<DbKnowledgeBaseProvider>();

/** Module-level tenant cache invalidation — called on source deletion/rescan. */
export function clearTenantKnowledgeCache(tenantId: string): void {
  for (const provider of providerRegistry) provider.clearTenant(tenantId);
  // Route-closure caches (widget starter-option derivation) register
  // their own clearers; without this a deletion never reached them.
  clearRegisteredKnowledgeCaches(tenantId);
  console.log(`[KnowledgeLookup] Cache invalidated for tenant ${tenantId}`);
}

/**
 * Compact typed-record blocks from one chunk: the record head
 * (Product:/Service:/Dish:/Course:/Treatment:/Item:) plus its
 * priced lines (Price:/Compare at:/Variant:/Description: and an
 * amount-bearing description continuation, where a sale price
 * often lives). Hunt1653: the 36k dump filled with 2000-char
 * prose slices evicted a pack record's price entirely once a
 * catalogue carried duplicate-source records, so quantity maths
 * depended on ranked retrieval rescuing the chunk and totalled
 * singles live. Compact blocks let every typed record's priced
 * forms survive the budget; prose fill follows unchanged.
 */
export function compactTypedRecordBlocks(content: string): string[] {
  const lines = String(content || '').split('\n');
  const headRe = /^(Product|Service|Dish|Course|Treatment|Item):\s*\S/i;
  const keepRe = /^(price|compare at|variant|description|sale policy|shipping|delivery|returns?|exchange|warranty|availability|size|sizes)\b/i;
  const amountRe = /(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d|\d+\.\d{2}\s?(?:AUD|USD|EUR|GBP)\b/i;
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!headRe.test(lines[i].trim())) continue;
    const kept: string[] = [lines[i].trim().slice(0, 220)];
    let continuations = 0;
    for (let j = i + 1; j < Math.min(lines.length, i + 15); j++) {
      const line = lines[j].trim();
      if (!line) continue;
      if (headRe.test(line)) break;
      if (keepRe.test(line)) {
        kept.push(line.slice(0, /^description:/i.test(line) ? 420 : 260));
      } else if (continuations < 2 && amountRe.test(line)
        && (/\b(sale|now|only|price|offer)\b/i.test(line)
          || !/\b(bought separately|compare|was|regular|rrp)\b/i.test(line))) {
        // Description continuation carrying the sale amount —
        // the card parser binds it only beside the record.
        kept.push(line.slice(0, 260));
        continuations++;
      }
      if (kept.join('\n').length > 800) break;
    }
    // A head with no priced line is catalogue prose, not a
    // record the maths can use; the prose fill still carries it.
    if (kept.length > 1 && kept.slice(1).some((l) => amountRe.test(l) || /^variant:/i.test(l))) {
      blocks.push(kept.join('\n').slice(0, 850));
    }
  }
  return blocks;
}

interface TenantChunk {
  id?: string;
  content: string;
  title: string;
  sourceUrl: string;
  embedding: number[];
}

/**
 * Retrieval SQL, shared verbatim by the sync bridge path and the async
 * pool path so the two seams can never drift apart in what they load.
 * `?` placeholders on both: the async PostgreSQL pool rewrites them,
 * the SQLite wrapper passes them through.
 */
const OWN_CHUNK_COUNT_SQL =
  `SELECT COUNT(*) AS c FROM kb_chunks
         LEFT JOIN kb_documents ON kb_documents.id = kb_chunks.document_id
           AND kb_documents.tenant_id = kb_chunks.tenant_id
         WHERE kb_chunks.tenant_id = ? AND LENGTH(kb_chunks.content) > 0
           AND (kb_documents.id IS NULL OR kb_documents.status NOT IN
             ('deleted', 'failed', 'error', 'queued', 'pending', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding'))`;

const CORPUS_SQL =
  `SELECT kb_chunks.id, kb_chunks.content, kb_chunks.metadata FROM kb_chunks
           LEFT JOIN kb_documents ON kb_documents.id = kb_chunks.document_id
           AND kb_documents.tenant_id = kb_chunks.tenant_id
           WHERE kb_chunks.tenant_id = ? AND kb_chunks.content IS NOT NULL AND LENGTH(kb_chunks.content) > 0
             AND (kb_documents.id IS NULL OR kb_documents.status NOT IN
             ('deleted', 'failed', 'error', 'queued', 'pending', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding'))
           ORDER BY kb_chunks.created_at DESC LIMIT ?`;

const SNAPSHOT_SQL =
  `SELECT chunk_data FROM knowledge_snapshots WHERE tenant_id = ? ORDER BY published_at DESC LIMIT 10`;

function relevantChunksSql(scoreExpr: string): string {
  return `SELECT kb_chunks.id, kb_chunks.content, kb_chunks.metadata, (${scoreExpr}) AS term_hits FROM kb_chunks
         LEFT JOIN kb_documents ON kb_documents.id = kb_chunks.document_id
           AND kb_documents.tenant_id = kb_chunks.tenant_id
         WHERE kb_chunks.tenant_id = ? AND kb_chunks.content IS NOT NULL AND LENGTH(kb_chunks.content) > 0
           AND (kb_documents.id IS NULL OR kb_documents.status NOT IN
             ('deleted', 'failed', 'error', 'queued', 'pending', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding'))
         ORDER BY term_hits DESC, kb_chunks.created_at DESC LIMIT ?`;
}

function embeddingsSql(batchSize: number): string {
  return `SELECT id, embedding, metadata FROM kb_chunks
           WHERE tenant_id = ? AND embedding IS NOT NULL
             AND id IN (${Array.from({ length: batchSize }, () => '?').join(', ')})`;
}

/**
 * Knowledge provider backed by the tenant's own stored chunks.
 *
 * Retrieval ranks the tenant's chunks against the visitor's question
 * (BM25 keyword scoring, blended with embedding cosine when vectors and
 * a provider key exist) instead of dumping the newest rows. Keyword
 * ranking works with no embedding key at all.
 *
 * A tenant that has its own site/knowledge never receives the generic
 * template answers: topic lookups return tenant rows only, and
 * hasOwnKnowledge() counts tenant chunks/topic rows only.
 */
export class DbKnowledgeBaseProvider implements KnowledgeBaseProvider {
  private fallback: KnowledgeBaseProvider;
  private chunkCache = new Map<string, { chunks: TenantChunk[]; ts: number }>();
  private topicCache = new Map<string, { rows: any[]; ts: number }>();
  private queryEmbeddingCache = new Map<string, { vector: number[] | null; ts: number }>();
  /** lat1153: one in-flight provider fetch per exact query — concurrent
   *  identical questions (chip spam, many visitors asking "price?")
   *  join it instead of each firing their own embedding request. */
  private queryEmbeddingInflight = new Map<string, Promise<number[] | null>>();
  /** Query-specific relevance-prefiltered corpora, keyed tenant+terms. */
  private relevantChunkCache = new Map<string, { chunks: TenantChunk[]; ts: number }>();
  private dumpCache = new Map<string, { text: string; ts: number }>();
  /** lat0753: tool-page verdict per chunk object. The verdict is a
   *  pure function of (title, sourceUrl, content), which never mutate
   *  on a TenantChunk (only embedding is attached later), and chunk
   *  objects are already cached/reused across questions — yet
   *  getRelevantKnowledge re-ran isToolPageChunk (label alloc + up
   *  to four regexes, the last over full content) over the whole
   *  loaded corpus (up to 400 base + 400 merged) on every question.
   *  WeakMap entries die with the chunk: a rescanned corpus builds
   *  fresh objects/verdicts, and keying on the object means a
   *  verdict can never cross tenants. */
  private toolChunkVerdicts = new WeakMap<TenantChunk, boolean>();
  /** lat0853: content derivations per chunk object — compact
   *  typed-record blocks (dump build + quantity-ask pack injection)
   *  and lowercase content (quantity-ask pack-chunk term match).
   *  Both are pure functions of content, which never mutates on a
   *  TenantChunk, over chunk objects already cached/reused across
   *  questions — yet every quantity ask re-split/re-regexed every
   *  chunk and re-lowercased gated chunks once per query term.
   *  Same WeakMap lifetime/tenant argument as toolChunkVerdicts.
   *  lat0953 adds the remaining quantity-ask derivations to the
   *  same memo: compact-block heads (re-split/re-lowered per ask),
   *  priced pack lines (the whole corpus was joined then split
   *  back into lines per ask just to find them), and the pack-chunk
   *  gate verdict (two full-content regexes per chunk per ask).
   *  lat1053 adds the sale-date derivations, the last branch still
   *  rescanning the corpus per ask: sale-end matches (the whole
   *  corpus was joined and regex-scanned per sale question) and
   *  the Nov/Dec-end verdict (whole-corpus probe per ask whenever
   *  an early-year end appeared). */
  private chunkDerivations = new WeakMap<TenantChunk, {
    blocks?: string[];
    lower?: string;
    blockHeads?: string[];
    packLines?: Array<{ line: string; lower: string }>;
    packChunk?: boolean;
    saleEnds?: Array<{ score: number; sentence: string }>;
    saleNovDec?: boolean;
  }>();

  private derivationsFor(chunk: TenantChunk) {
    let derived = this.chunkDerivations.get(chunk);
    if (!derived) { derived = {}; this.chunkDerivations.set(chunk, derived); }
    return derived;
  }

  private compactBlocksFor(chunk: TenantChunk): string[] {
    const derived = this.derivationsFor(chunk);
    if (!derived.blocks) derived.blocks = compactTypedRecordBlocks(chunk.content);
    return derived.blocks;
  }

  private lowerContentFor(chunk: TenantChunk): string {
    const derived = this.derivationsFor(chunk);
    if (derived.lower === undefined) derived.lower = chunk.content.toLowerCase();
    return derived.lower;
  }

  /** Lowercase head line per compact block, parallel to blocks. */
  private compactBlockHeadsFor(chunk: TenantChunk): string[] {
    const derived = this.derivationsFor(chunk);
    if (!derived.blockHeads) {
      derived.blockHeads = this.compactBlocksFor(chunk)
        .map((block) => block.split('\n')[0].toLowerCase());
    }
    return derived.blockHeads;
  }

  /** Priced pack-form lines of the chunk, in line order. */
  private packLinesFor(chunk: TenantChunk): Array<{ line: string; lower: string }> {
    const derived = this.derivationsFor(chunk);
    if (!derived.packLines) {
      derived.packLines = /\b\d[- ]?pack\b/i.test(chunk.content)
        ? chunk.content.split('\n')
          .filter((line) => /\b\d[- ]?pack\b/i.test(line) && /\d+\.\d{2}/.test(line))
          .map((line) => ({ line, lower: line.toLowerCase() }))
        : [];
    }
    return derived.packLines;
  }

  /** Pack-chunk gate: pack form plus a priced form in the chunk. */
  private isPackChunk(chunk: TenantChunk): boolean {
    const derived = this.derivationsFor(chunk);
    if (derived.packChunk === undefined) {
      derived.packChunk = /\b\d[- ]?pack\b/i.test(chunk.content)
        && /(?:price:|sale[^\n]{0,40}\d+\.\d{2}|description:[^\n]*\d+\.\d{2})/i.test(chunk.content);
    }
    return derived.packChunk;
  }

  /** Sale-end matches in the chunk, in content order, with the
   *  raw month/day score (the year-wrap +10000 is applied by the
   *  caller, it depends on the whole corpus). The pattern cannot
   *  cross a newline ([^.!?\n] on both sides), so per-chunk
   *  matches in chunk order are exactly the matches the joined
   *  corpus produced. */
  private saleEndsFor(chunk: TenantChunk): Array<{ score: number; sentence: string }> {
    const derived = this.derivationsFor(chunk);
    if (!derived.saleEnds) {
      const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
      const re = /[^.!?\n]{0,60}?\bsale ends?\s+(?:on\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[^.!?\n]{0,60}/gi;
      const ends: Array<{ score: number; sentence: string }> = [];
      let mm: RegExpExecArray | null;
      while ((mm = re.exec(chunk.content)) !== null) {
        ends.push({
          score: months[mm[2].toLowerCase()] * 100 + (+mm[1]),
          sentence: mm[0].trim().replace(/^[^A-Za-z]+/, ''),
        });
      }
      derived.saleEnds = ends;
    }
    return derived.saleEnds;
  }

  /** Whether the chunk carries a Nov/Dec sale end (year-wrap). */
  private saleNovDecFor(chunk: TenantChunk): boolean {
    const derived = this.derivationsFor(chunk);
    if (derived.saleNovDec === undefined) {
      derived.saleNovDec = /\bsale ends?\s+(?:on\s+)?\d{1,2}\s+(?:nov|dec)/i.test(chunk.content);
    }
    return derived.saleNovDec;
  }
  /** Single-flight async corpus loads per tenant (stampede guard). */
  private inflightLoads = new Map<string, Promise<TenantChunk[]>>();
  /** Negative cache: empty/failed load retry suppression (ms ts). */
  private emptyLoadAt = new Map<string, number>();
  private lastLoadFailed = new Set<string>();
  /** Bumped by clearTenant: an async load that started before a
   *  deletion/rescan must not re-cache (or serve) the corpus it read
   *  across the invalidation. */
  private loadGeneration = new Map<string, number>();
  private static NEGATIVE_TTL = 10_000;
  private CACHE_TTL = 600_000;
  /** Hard cap on knowledge text injected into the LLM prompt (~2-3k tokens). */
  private static KNOWLEDGE_CHAR_BUDGET = 10_000;
  /** Max chunks to inject per answer. */
  private static TOP_K = 6;
  /** Corpus cap loaded per tenant for ranking. */
  private static MAX_CORPUS_CHUNKS = 400;
  /** Cap on chunks whose stored vectors are loaded per question. */
  private static MAX_VECTOR_CHUNKS = 60;
  /** Cache bounds: chunk entries hold up to MAX_CORPUS_CHUNKS texts each,
   *  and query-embedding keys are visitor-supplied question text, so none
   *  of these maps may grow without limit over a long-lived process. */
  private static MAX_CACHED_TENANTS = 100;
  private static MAX_QUERY_EMBEDDINGS = 500;
  /** lat1153: query-embedding wait bound (keyword ranking answers
   *  alone past it) and the short negative-cache window after a
   *  failed/timed-out embed of the same exact query. */
  private static QUERY_EMBED_TIMEOUT_MS = 800;
  private static QUERY_EMBED_NEGATIVE_TTL_MS = 30_000;

  private isToolChunk(chunk: TenantChunk): boolean {
    let verdict = this.toolChunkVerdicts.get(chunk);
    if (verdict === undefined) {
      verdict = isToolPageChunk(`${chunk.title} ${chunk.sourceUrl}`, chunk.content);
      this.toolChunkVerdicts.set(chunk, verdict);
    }
    return verdict;
  }

  private setCapped<V>(map: Map<string, V>, key: string, value: V, cap: number): void {
    map.delete(key); // refresh eviction order
    map.set(key, value);
    while (map.size > cap) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  constructor(
    private repo: TopicResponseTemplateRepository,
    /** SQLite knowledge-pipeline store (snapshots); may equal pgDb locally. */
    private db?: SqlDatabase,
    fallback?: KnowledgeBaseProvider,
    /** Primary SaaS db holding kb_chunks (PostgreSQL in prod, SQLite locally). */
    private pgDb?: SqlDatabase,
    /**
     * Async pool seam over the same primary db. When present,
     * getRelevantKnowledge loads corpus, relevance prefilter and
     * embeddings through asyncDb.query and never touches the sync
     * bridge (whose blocking round-trips stall the event loop for
     * every concurrent chat); it also warms chunkCache/dumpCache so
     * the sync getBusinessKnowledge/hasOwnKnowledge calls that follow
     * in a turn hit cache. Null/absent keeps the sync path exactly.
     */
    private asyncDb?: AsyncSqlDatabase | null,
  ) {
    this.fallback = fallback || new DefaultKnowledgeBaseProvider();
    providerRegistry.add(this);
    // security97: tenant deletion must drop this tenant's cached
    // corpus too, not only a knowledge rescan/deletion.
    registerTenantDeletionCacheClearer((tenantId) => this.clearTenant(tenantId));
  }

  clearTenant(tenantId: string): void {
    this.loadGeneration.set(tenantId, (this.loadGeneration.get(tenantId) || 0) + 1);
    this.chunkCache.delete(tenantId);
    this.topicCache.delete(tenantId);
    this.dumpCache.delete(tenantId);
    this.emptyLoadAt.delete(tenantId);
    this.lastLoadFailed.delete(tenantId);
    // Do not let the next turn join a load that started before the
    // invalidation; its completion is generation-guarded below.
    this.inflightLoads.delete(tenantId);
    this.evictRelevantChunks(tenantId);
  }

  private evictRelevantChunks(tenantId: string): void {
    for (const key of this.relevantChunkCache.keys()) {
      if (key.startsWith(`${tenantId}\n`)) this.relevantChunkCache.delete(key);
    }
  }

  /** Authoritative empty corpus: evict every derived cache so deleted
   *  knowledge cannot resurrect through dump/relevant/async getters. */
  private evictTenantCorpus(tenantId: string): void {
    this.chunkCache.delete(tenantId);
    this.dumpCache.delete(tenantId);
    this.evictRelevantChunks(tenantId);
  }

  /** Primary kb_chunks db; falls back to the snapshot db for old wiring. */
  private get chunkDb(): SqlDatabase | undefined {
    return this.pgDb || this.db;
  }

  // ── Tenant-own knowledge ────────────────────────────────────────

  /** Count of the tenant's own kb_chunks (0 when the table is absent). */
  private ownChunkCount(tenantId: string): number {
    const db = this.chunkDb;
    if (!db) return 0;
    try {
      const row = db.prepare(OWN_CHUNK_COUNT_SQL).get(tenantId) as any;
      return Number(row?.c || 0);
    } catch {
      return 0;
    }
  }

  /** Async-pool twin of ownChunkCount (same SQL/params). */
  private async ownChunkCountAsync(tenantId: string): Promise<number> {
    if (!this.asyncDb) return 0;
    try {
      const rows = await this.asyncDb.query(OWN_CHUNK_COUNT_SQL, [tenantId], { timeoutMs: 700 });
      return Number(rows[0]?.c || 0);
    } catch {
      return 0;
    }
  }

  /**
   * True only when the tenant has its OWN knowledge: stored chunks from
   * its site/documents, pipeline snapshots, or tenant topic rows.
   * Generic template topics never count.
   */
  /** Topic rows cached 5min, stale-on-error: brain asks several times per turn. */
  private topicRows(tenantId: string): any[] {
    const cached = this.topicCache.get(tenantId);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) return cached.rows;
    // Latency 2026-12-25 (Team 3): with the async pool present this
    // was the last sync-bridge read in the chat turn — repo
    // findByTenant blocks the event loop on Atomics.wait (3.5s
    // watchdog + worker respawn on a dropped Neon connection,
    // freezing every timer). Cache-only here, like
    // hasOwnKnowledge/getBusinessKnowledge; ensureWarm refreshes
    // the rows through the pool before the sync getters run.
    if (this.asyncDb) return cached?.rows || [];
    try {
      const rows = this.repo.findByTenant(tenantId) as any[];
      this.setCapped(this.topicCache, tenantId, { rows, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS * 5);
      return rows;
    } catch {
      return cached?.rows || [];
    }
  }

  /** Async-pool twin of topicRows load (same SQL/order as repo). */
  private async loadTopicRowsAsync(tenantId: string): Promise<void> {
    if (!this.asyncDb) return;
    const cached = this.topicCache.get(tenantId);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) return;
    try {
      const rows = await this.asyncDb.query(
        'SELECT * FROM topic_response_templates WHERE tenant_id = ? ORDER BY topic, depth',
        [tenantId], { timeoutMs: 700 },
      ) as any[];
      const mapped = rows.map((r: any) => ({
        id: r.id, tenantId: r.tenant_id, topic: r.topic, depth: r.depth,
        answer: r.answer, sources: r.sources,
        createdAt: r.created_at, updatedAt: r.updated_at,
      }));
      this.setCapped(this.topicCache, tenantId, { rows: mapped, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS * 5);
    } catch {
      // Stale-on-error: keep serving the cached rows (topicRows).
    }
  }

  hasOwnKnowledge(tenantId: string): boolean {
    const cachedChunks = this.chunkCache.get(tenantId);
    // Async pool present: sync getters are cache-only. The brain
    // warms via ensureWarm() first; falling through to the sync
    // bridge here froze the event loop on cold cache (watchdog +
    // worker respawn ~9s) and every concurrent turn inherited it.
    if (this.asyncDb) {
      if (cachedChunks && cachedChunks.chunks.length > 0) return true;
      const dump = this.dumpCache.get(tenantId);
      if (dump && dump.text) return true;
      const topics = this.topicCache.get(tenantId);
      return !!(topics && topics.rows.length > 0);
    }
    // TTL-checked: an expired entry trusted forever kept reporting
    // own knowledge after every source was deleted.
    if (cachedChunks && cachedChunks.chunks.length > 0
      && Date.now() - cachedChunks.ts < this.CACHE_TTL) return true;
    if (this.topicRows(tenantId).length > 0) return true;
    return this.loadTenantChunks(tenantId).length > 0;
  }

  getTopicResponse(topic: DiscernedTopic, tenantId: string, depth: number): KnowledgeEntry | null {
    const rows = this.topicRows(tenantId).filter((r: any) => r.topic === topic);
    const row = rows.find(r => r.depth === depth) || rows[0];
    if (row) {
      return { answer: row.answer, sources: JSON.parse(row.sources || '[]') };
    }
    // Tenant has its own site/knowledge: never inject generic templates.
    if (this.hasOwnKnowledge(tenantId)) return null;
    return this.fallback.getTopicResponse(topic, tenantId, depth);
  }

  getAvailableTopics(tenantId: string): DiscernedTopic[] {
    const dbTopics = this.topicRows(tenantId).map(r => r.topic as DiscernedTopic);
    if (dbTopics.length > 0 || this.hasOwnKnowledge(tenantId)) {
      return Array.from(new Set(dbTopics)) as DiscernedTopic[];
    }
    return this.fallback.getAvailableTopics(tenantId);
  }

  resolveTopic(rawQuery: string, tenantId: string): DiscernedTopic | null {
    const available = this.getAvailableTopics(tenantId);
    return fuzzyResolveTopic(rawQuery, available);
  }

  // ── Chunk loading ───────────────────────────────────────────────

  private mapSnapshotRows(rows: Array<{ chunk_data: string }>): TenantChunk[] {
    // Newest snapshot per source only: flattening the last 10
    // mixed old and new versions of the same page.
    const all = dedupeSnapshotChunks(rows.map((r) => {
      try { const parsed = JSON.parse(r.chunk_data || '[]'); return Array.isArray(parsed) ? parsed : []; }
      catch { return []; }
    }));
    return all
      .filter((c: any) => c && typeof c.content === 'string' && c.content.trim())
      .map((c: any) => ({
        content: sanitizeCrawledContent(c.content),
        title: c.title || c.metadata?.title || '',
        sourceUrl: c.metadata?.sourceUrl || c.sourceUrl || '',
        // Snapshot vectors have no recorded model (legacy rows
        // may be mock) — never serve them. Durable kb_chunks
        // embeddings are the only vector source.
        embedding: [],
      }));
  }

  /**
   * Shared tail of corpus loading (sync bridge + async pool):
   * stale-on-error, the empty-corpus diagnostic, and the
   * never-cache-empty rules. `ownCount` is computed by callers only
   * in the empty branch, so the diagnostic costs no query otherwise.
   * `warmDump` is set on the async path so the sync
   * getBusinessKnowledge/hasOwnKnowledge calls later in the turn
   * hit warm caches instead of the sync bridge.
   */
  private finishChunkLoad(
    tenantId: string,
    chunks: TenantChunk[],
    loadFailed: boolean,
    cached: { chunks: TenantChunk[]; ts: number } | undefined,
    ownCount: number | undefined,
    warmDump: boolean,
    generation?: number,
  ): TenantChunk[] {
    // Load raced a clearTenant (deletion/rescan): the rows may predate
    // it. Fail closed for this turn and cache nothing; the next load
    // reads the post-invalidation corpus.
    if (generation !== undefined
      && generation !== (this.loadGeneration.get(tenantId) || 0)) {
      return [];
    }
    // DB stall: serve the last good corpus instead of overwriting the
    // cache with empty — chat keeps answering from cached knowledge
    // while Postgres recovers.
    if (loadFailed && chunks.length === 0) {
      if (cached && cached.chunks.length > 0) {
        if (warmDump) {
          // Async path: re-warm both caches from the stale corpus so
          // the sync calls that follow hit cache instead of stalling
          // on the bridge during the outage. The relevance prefilter
          // still retries the pool per question, so fresh relevant
          // rows merge in as soon as it recovers; the base corpus
          // refreshes at TTL or on clearTenant (rescan/deletion).
          this.setCapped(this.chunkCache, tenantId, { chunks: cached.chunks, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS);
          this.warmDumpCache(tenantId, cached.chunks);
        }
        return cached.chunks;
      }
      // Never cache an empty corpus from a failed load — it poisoned
      // answers for the whole TTL after one DB stall.
      return chunks;
    }
    if (chunks.length === 0 && !loadFailed) {
      // Successful empty reload is authoritative (all knowledge
      // deleted), not an error: evict the stale corpus/dump/relevant
      // caches instead of leaving them for the async sync getters,
      // which serve cache without a TTL check.
      this.evictTenantCorpus(tenantId);
      // Diagnostic for the empty-corpus case: distinguishes "never
      // indexed" from a tenant-id mismatch (slug vs id) in prod logs
      // without leaking other tenants' data.
      console.warn(
        `[KnowledgeLookup] tenant=${tenantId} loaded 0 chunks (ownChunkCount=${ownCount ?? 0}); ` +
        'if this tenant was scanned, check kb_chunks.tenant_id matches the resolved tenant id, not the slug',
      );
    }
    // Never cache an empty corpus: a boot reindex / rescan may land
    // chunks seconds later, and a cached empty read kept answering
    // "no details" for the full TTL after knowledge arrived. A
    // snapshot fallback served during a primary-load failure is not
    // cached either — it may be stale, and caching it as fresh hid
    // the primary corpus for the whole TTL after recovery.
    if (chunks.length > 0 && !loadFailed) {
      this.setCapped(this.chunkCache, tenantId, { chunks, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS);
      if (warmDump) this.warmDumpCache(tenantId, chunks);
    }
    return chunks;
  }

  private loadTenantChunks(tenantId: string): TenantChunk[] {
    const cached = this.chunkCache.get(tenantId);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) return cached.chunks;

    let chunks: TenantChunk[] = [];
    let loadFailed = false;
    const db = this.chunkDb;
    if (db) {
      try {
        // Content + metadata only: selecting BYTEA embeddings for the
        // whole corpus made this one sync bridge op megabytes of
        // base64 JSON, stalling past the op watchdog on the pooled
        // connection — load failed, corpus read as empty, and every
        // factual question fell through to a slow LLM decline.
        // Keyword ranking is the live path; vectors are not needed.
        const rows = db.prepare(CORPUS_SQL).all(
          tenantId, DbKnowledgeBaseProvider.MAX_CORPUS_CHUNKS,
        ) as Array<{ id: string; content: string; metadata: string | null }>;
        chunks = this.mapChunkRows(rows);
      } catch (err) {
        loadFailed = true;
        console.error(`[KnowledgeLookup] kb_chunks load error for tenant ${tenantId}:`, err);
      }
    }

    if (chunks.length === 0 && this.db) {
      // Fallback: SQLite pipeline snapshots (warm cache, wiped on deploys).
      try {
        const rows = this.db.prepare(SNAPSHOT_SQL).all(tenantId) as Array<{ chunk_data: string }>;
        chunks = this.mapSnapshotRows(rows);
      } catch {
        // Snapshot table absent (PostgreSQL primary, no knowledge db).
      }
    }

    const ownCount = chunks.length === 0 && !loadFailed ? this.ownChunkCount(tenantId) : undefined;
    return this.finishChunkLoad(tenantId, chunks, loadFailed, cached, ownCount, false);
  }

  /**
   * Async-pool twin of loadTenantChunks: same SQL/params and cache
   * rules, but every read goes through asyncDb.query — the sync
   * bridge is never touched. Also warms dumpCache (via
   * finishChunkLoad / the fresh-cache branch) so sync
   * getBusinessKnowledge and hasOwnKnowledge hit cache afterwards.
   * Caller gates on asyncDb being present.
   */
  /** Warm corpus+dump caches via the async pool (single-flight). */
  async ensureWarm(tenantId: string): Promise<void> {
    if (!this.asyncDb) return;
    // Topic rows too: the sync topic getters are cache-only on the
    // async path, so warm them here or they serve empty/stale.
    const topics = this.loadTopicRowsAsync(tenantId);
    const cached = this.chunkCache.get(tenantId);
    if (cached && cached.chunks.length > 0
      && Date.now() - cached.ts < this.CACHE_TTL) {
      this.warmDumpCache(tenantId, cached.chunks);
      await topics;
      return;
    }
    await Promise.all([this.loadTenantChunksAsync(tenantId), topics]);
  }

  private loadTenantChunksAsync(tenantId: string): Promise<TenantChunk[]> {
    const inflight = this.inflightLoads.get(tenantId);
    if (inflight) return inflight;
    const emptyAt = this.emptyLoadAt.get(tenantId);
    if (emptyAt && Date.now() - emptyAt < DbKnowledgeBaseProvider.NEGATIVE_TTL) {
      // Negative cache means "authoritatively empty": never serve a
      // stale cached corpus inside the window (deleted knowledge
      // alternated [] / stale each cycle).
      return Promise.resolve([]);
    }
    const generation = this.loadGeneration.get(tenantId) || 0;
    const load: Promise<TenantChunk[]> = this.loadTenantChunksAsyncInner(tenantId, generation)
      .then((chunks) => {
        // A failed/timed-out load is not an empty tenant: never
        // negative-cache it, or one slow query poisons the next
        // 10s of priced asks with an empty dump. A generation-raced
        // load is not authoritative either.
        if (chunks.length === 0 && !this.lastLoadFailed.has(tenantId)
          && generation === (this.loadGeneration.get(tenantId) || 0)) {
          this.emptyLoadAt.set(tenantId, Date.now());
        } else this.emptyLoadAt.delete(tenantId);
        return chunks;
      })
      .finally(() => {
        // Only clear our own entry: clearTenant may have dropped it
        // and a fresher load may already be registered.
        if (this.inflightLoads.get(tenantId) === load) this.inflightLoads.delete(tenantId);
      });
    this.inflightLoads.set(tenantId, load);
    return load;
  }

  private async loadTenantChunksAsyncInner(tenantId: string, generation?: number): Promise<TenantChunk[]> {
    const cached = this.chunkCache.get(tenantId);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) {
      // Corpus already warm (possibly via the sync path) — make sure
      // the dump is too, or the sync dump call reloads via bridge.
      if (cached.chunks.length > 0) this.warmDumpCache(tenantId, cached.chunks);
      return cached.chunks;
    }
    const asyncDb = this.asyncDb;
    if (!asyncDb) return [];

    let chunks: TenantChunk[] = [];
    let loadFailed = false;
    try {
      // Content + metadata only, as on the sync path; stored vectors
      // load separately in attachEmbeddingsAsync, capped per question.
      const rows = await asyncDb.query(CORPUS_SQL, [
        tenantId, DbKnowledgeBaseProvider.MAX_CORPUS_CHUNKS,
      ], { timeoutMs: 2_500 });
      chunks = this.mapChunkRows(rows);
    } catch (err) {
      loadFailed = true;
      console.error(`[KnowledgeLookup] kb_chunks load error for tenant ${tenantId}:`, err);
    }
    if (loadFailed) this.lastLoadFailed.add(tenantId);
    else this.lastLoadFailed.delete(tenantId);

    if (chunks.length === 0) {
      // Fallback: pipeline snapshots, same SQL via the pool. In prod
      // the snapshot table lives on the SQLite knowledge db, not the
      // primary, so this read misses/throws there and is caught —
      // kb_chunks on the primary is the durable source either way.
      try {
        const rows = await asyncDb.query(SNAPSHOT_SQL, [tenantId], { timeoutMs: 700 });
        chunks = this.mapSnapshotRows(rows);
      } catch {
        // Snapshot table absent on the primary db.
      }
    }

    const ownCount = chunks.length === 0 && !loadFailed
      ? await this.ownChunkCountAsync(tenantId)
      : undefined;
    return this.finishChunkLoad(tenantId, chunks, loadFailed, cached, ownCount, true, generation);
  }

  private mapChunkRows(rows: Array<{ id?: string; content: string; metadata: string | null }>): TenantChunk[] {
    return rows.map((r) => {
      let title = '';
      let sourceUrl = '';
      try {
        const meta = JSON.parse(r.metadata || '{}');
        title = meta.title || '';
        sourceUrl = meta.sourceUrl || '';
      } catch { /* metadata is best-effort */ }
      return { id: r.id, content: sanitizeCrawledContent(r.content), title, sourceUrl, embedding: [] };
    }).filter((c) => c.content.trim().length > 0);
  }

  /**
   * Corpus for a specific question.
   *
   * loadTenantChunks keeps only the newest MAX_CORPUS_CHUNKS rows, so on
   * a large site the one relevant older page (a product/policy chunk
   * crawled before hundreds of newer generic pages) was excluded before
   * ranking ever saw it. This prefilter asks SQL for the cap-sized set
   * ordered by how many distinct query terms each chunk contains
   * (title/metadata text included via the metadata column), then merges
   * it with the cached newest corpus and dedupes — ranking still runs
   * in-process (BM25) over the merged set. One extra indexed-tenant
   * query per distinct question, cached by tenant+terms for the TTL;
   * any failure falls back to the newest-corpus behaviour.
   */
  private relevantTerms(query: string): string[] {
    return [...new Set(tokenizeForSearch(query))].filter((t) => t.length >= 3).slice(0, 8);
  }

  /** Prefilter score expression + LIKE params for the query terms. */
  private relevantPrefilter(terms: string[]): { scoreExpr: string; likeParams: string[] } {
    // Portable across SQLite/PostgreSQL: LOWER + LIKE + CASE. Terms are
    // [a-z0-9] after tokenizeForSearch, so no LIKE wildcards to escape.
    const scoreExpr = terms
      .map(() => "(CASE WHEN LOWER(kb_chunks.content) LIKE ? OR LOWER(COALESCE(kb_chunks.metadata, '')) LIKE ? THEN 1 ELSE 0 END)")
      .join(' + ');
    // Silent-e stems (price/size) must still prefilter-match
    // pricing/sizing in chunk text; ranking then exact-matches
    // stems, so the broader LIKE needle only affects recall.
    const likeParams = terms.flatMap((t) => {
      const needle = t.endsWith('e') && t.length > 3 ? t.slice(0, -1) : t;
      return [`%${needle}%`, `%${needle}%`];
    });
    return { scoreExpr, likeParams };
  }

  /** Merge prefilter hits ahead of the newest corpus, deduped + cached. */
  private mergeRelevantChunks(
    cacheKey: string,
    rows: Array<{ id?: string; content: string; metadata: string | null; term_hits: number }>,
    base: TenantChunk[],
  ): TenantChunk[] {
    const relevant = this.mapChunkRows(rows.filter((r) => Number(r.term_hits) > 0));
    if (relevant.length === 0) {
      // Cache the miss too: uncached empty prefilters re-ran the
      // LIKE scan on every repeat question.
      if (this.relevantChunkCache.size >= 200) this.relevantChunkCache.clear();
      this.relevantChunkCache.set(cacheKey, { chunks: base, ts: Date.now() });
      return base;
    }
    const seen = new Set<string>();
    const merged: TenantChunk[] = [];
    for (const chunk of [...relevant, ...base]) {
      // lat0653: the content string itself is the dedupe key.
      // SHA-256-hashing every chunk's full content (up to 400
      // relevant + 400 base, ~1200 chars each) per distinct
      // question built a crypto hash + hex digest per chunk just
      // to key this Set, on the chat hot path. First occurrence
      // wins either way; the string key is strictly more exact
      // than a digest, so merged output is bit-identical.
      if (seen.has(chunk.content)) continue;
      seen.add(chunk.content);
      merged.push(chunk);
    }
    // Bound the cache: distinct questions are unbounded over time.
    if (this.relevantChunkCache.size >= 200) this.relevantChunkCache.clear();
    this.relevantChunkCache.set(cacheKey, { chunks: merged, ts: Date.now() });
    return merged;
  }

  private loadRelevantChunks(tenantId: string, query: string): TenantChunk[] {
    const base = this.loadTenantChunks(tenantId);
    // Empty base is authoritative: a fresh relevant-chunk entry holds
    // a merged copy of the deleted corpus and must not resurrect it.
    if (base.length === 0) { this.evictRelevantChunks(tenantId); return base; }
    const terms = this.relevantTerms(query);
    const db = this.chunkDb;
    if (!db || terms.length === 0) return base;

    const cacheKey = `${tenantId}\n${terms.join(' ')}`;
    const cached = this.relevantChunkCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) return cached.chunks;

    try {
      const { scoreExpr, likeParams } = this.relevantPrefilter(terms);
      // Deleted documents must not resurrect through the prefilter:
      // the newest-corpus load already excludes them, this query did
      // not, so a deleted page matching the question came back.
      const rows = db.prepare(relevantChunksSql(scoreExpr)).all(
        ...likeParams, tenantId, DbKnowledgeBaseProvider.MAX_CORPUS_CHUNKS,
      ) as Array<{ id?: string; content: string; metadata: string | null; term_hits: number }>;
      return this.mergeRelevantChunks(cacheKey, rows, base);
    } catch (err) {
      console.error(`[KnowledgeLookup] relevance prefilter failed for tenant ${tenantId}; newest corpus only:`, err);
      return base;
    }
  }

  /**
   * Async-pool twin of loadRelevantChunks: corpus + prefilter via
   * asyncDb.query (same SQL/params), never the sync bridge. Caller
   * gates on asyncDb being present.
   */
  private async loadRelevantChunksAsync(tenantId: string, query: string): Promise<TenantChunk[]> {
    const base = await this.loadTenantChunksAsync(tenantId);
    // Whole corpus already in hand (below the cap): the LIKE
    // prefilter scan can only return chunks we already rank
    // in-process — it was a tenant scan per distinct question.
    if (base.length < DbKnowledgeBaseProvider.MAX_CORPUS_CHUNKS) return base;
    const terms = this.relevantTerms(query);
    const asyncDb = this.asyncDb;
    if (!asyncDb || terms.length === 0) return base;

    const cacheKey = `${tenantId}\n${terms.join(' ')}`;
    const cached = this.relevantChunkCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < this.CACHE_TTL) return cached.chunks;

    try {
      const { scoreExpr, likeParams } = this.relevantPrefilter(terms);
      const rows = await asyncDb.query(relevantChunksSql(scoreExpr), [
        ...likeParams, tenantId, DbKnowledgeBaseProvider.MAX_CORPUS_CHUNKS,
      ], { timeoutMs: 700 });
      return this.mergeRelevantChunks(cacheKey, rows, base);
    } catch (err) {
      console.error(`[KnowledgeLookup] relevance prefilter failed for tenant ${tenantId}; newest corpus only:`, err);
      return base;
    }
  }

  private assemble(parts: string[], budget = DbKnowledgeBaseProvider.KNOWLEDGE_CHAR_BUDGET): string {
    const kept: string[] = [];
    let total = 0;
    for (const part of parts) {
      const partLen = part.length + (kept.length > 0 ? 2 : 0);
      if (total + partLen > budget) break;
      kept.push(part);
      total += partLen;
    }
    return kept.join('\n\n');
  }

  private formatChunk(chunk: TenantChunk, content: string): string {
    const label = chunk.title || chunk.sourceUrl;
    return label ? `[${label}] ${content}` : content;
  }

  /**
   * Query-less knowledge dump (fallback when ranking finds nothing).
   * Each chunk is capped so one oversized legacy page cannot eat the
   * whole budget and crowd out every other page.
   */
  getBusinessKnowledge(tenantId: string): string {
    const cachedDump = this.dumpCache.get(tenantId);
    if (cachedDump && Date.now() - cachedDump.ts < this.CACHE_TTL) return cachedDump.text;
    if (this.asyncDb) {
      // Cache-only (see hasOwnKnowledge): stale dump beats a sync
      // bridge stall; ensureWarm refreshes it asynchronously.
      if (cachedDump?.text) return cachedDump.text;
      const cachedChunks = this.chunkCache.get(tenantId);
      if (cachedChunks && cachedChunks.chunks.length > 0) {
        const text = this.buildDump(cachedChunks.chunks);
        this.setCapped(this.dumpCache, tenantId, { text, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS);
        return text;
      }
      return '';
    }
    const chunks = this.loadTenantChunks(tenantId);
    if (chunks.length === 0) return '';
    const text = this.buildDump(chunks);
    this.setCapped(this.dumpCache, tenantId, { text, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS);
    return text;
  }

  /**
   * Warm dumpCache from an already-loaded corpus (async path), so a
   * following sync getBusinessKnowledge hits cache instead of
   * reloading through the sync bridge. No-op when a fresh dump is
   * already cached or the corpus is empty (empty is never cached —
   * a rescan may land chunks seconds later).
   */
  private warmDumpCache(tenantId: string, chunks: TenantChunk[]): void {
    if (chunks.length === 0) return;
    const cachedDump = this.dumpCache.get(tenantId);
    if (cachedDump && Date.now() - cachedDump.ts < this.CACHE_TTL) return;
    const text = this.buildDump(chunks);
    this.setCapped(this.dumpCache, tenantId, { text, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_CACHED_TENANTS);
  }

  private buildDump(chunks: TenantChunk[]): string {
    const perChunkCap = 2000;
    // Prioritise shipping/returns + labelled product records: the
    // dump is the brain's rescue corpus when ranked retrieval
    // misses, so the decisive facts (single-variant price,
    // shipping scope) must survive its budget on a real catalogue.
    // Live failure (brain9): a generic /policy/ priority put ~17
    // privacy-policy chunks first, then PDP prose (its URL matches
    // /product/ and its copy mentions variants), and the labelled
    // product records — the only chunks carrying Single-variant
    // prices — never reached the 36k dump at all.
    const priority = (c: TenantChunk) => {
      const t = `${c.title} ${c.sourceUrl}`.toLowerCase();
      // Legal boilerplate is never a sales fact: privacy/terms/
      // cookie pages rank last, below even free-tool pages.
      if (/privacy|terms|cookie|legal|accessibility/.test(t)
        && !/ship|deliver|return|exchange|refund/.test(t)) return 7;
      // Free-tool pages (FAQ generator / ROI calculator) rank last:
      // they are marketing utilities, not product knowledge, and
      // crowded real chunks out of the dump budget live.
      if (this.isToolChunk(c)) return 6;
      // Typed sale policy is a decisive fact (live PR233: stale
      // 22 Dec quoted beside 31 Dec record that fell out of the
      // dump budget) — it ranks with shipping/returns.
      if (/^sale policy:/im.test(c.content)) return 0;
      if (/ship|deliver|return|exchange|refund|faq/.test(t)) return 0;
      // Labelled records (feed/JSON-LD "Product:" lines) carry the
      // exact variant prices; PDP prose about the same product
      // does not, so records outrank prose whatever the URL says.
      // Brain188: the typed-record class is every business type,
      // not products only — "Service:"/"Dish:"/"Course:"/
      // "Treatment:"/"Item:" records carry the catalogue the
      // services/menu list answers from, and ranked as generic
      // prose they fell out of the dump (consultant chip listed
      // 2 of 5 services live).
      const labelled = /(^|\n)(Product|Service|Dish|Course|Treatment|Item):\s/i
        .test(c.content);
      // A record split across chunks leaves its priced variant
      // lines in a chunk with no "Product:" head — those lines
      // are the single/pack prices, so they rank with records.
      const pricedVariants = /Variant:[^\n]*\|\s*Price:/i.test(c.content);
      if (pricedVariants
        || (labelled && /\b(2[- ]?pack|variant:|price:)/i.test(c.content))) return 1;
      if (labelled) return 2;
      if (/product|item|service|menu|pricing|plan/.test(t)
        && /\b(2[- ]?pack|variant:)/i.test(c.content)) return 3;
      if (/product|item|service|menu|pricing|plan/.test(t)) return 4;
      return 5;
    };
    const ordered = chunks
      .map((c) => ({ c, p: priority(c) }))
      .sort((a, b) => a.p - b.p);
    // Per-source cap + skip-on-overflow: one long page (privacy,
    // a guide) must not eat the whole budget, and one oversized
    // chunk must not stop smaller decisive chunks behind it from
    // filling the remaining budget.
    // Brain188: the cap is for prose. A single-source catalogue
    // (one manual document / menu page holding every record)
    // lost every typed record after the third chunk, so the
    // services list answered with 2 of 5 services. Typed-record
    // chunks (and priced-variant continuations) get their own
    // per-source allowance; the 36k budget still bounds the
    // total, and legal/tool chunks (priority 6-7) stay capped
    // as prose even if their copy contains a record label.
    const kept: string[] = [];
    const perSource = new Map<string, number>();
    let total = 0;
    // Hunt1653 typed-record index first: compact priced forms
    // of EVERY typed record in the corpus (deduped across
    // duplicate sources, distinct prices kept) before prose
    // fill, so catalogue size can never evict a pack/single
    // price from the deterministic corpus. Bounded at 16k of
    // the 36k budget; legal/tool chunks stay excluded.
    const seenBlocks = new Set<string>();
    for (const { c, p } of ordered) {
      if (p >= 6) continue;
      for (const block of this.compactBlocksFor(c)) {
        const key = block.toLowerCase();
        if (seenBlocks.has(key)) continue;
        seenBlocks.add(key);
        const part = this.formatChunk(c, block);
        const partLen = part.length + (kept.length > 0 ? 2 : 0);
        if (total + partLen > 16_000) continue;
        kept.push(part);
        total += partLen;
      }
    }
    for (const { c, p } of ordered) {
      const source = c.sourceUrl || c.title || '';
      const typedRecord = p < 6
        && (/(^|\n)(Product|Service|Dish|Course|Treatment|Item):\s/i.test(c.content)
          || /Variant:[^\n]*\|\s*Price:/i.test(c.content));
      const capKey = typedRecord ? `${source}\ntyped` : source;
      if ((perSource.get(capKey) || 0) >= (typedRecord ? 16 : 3)) continue;
      const part = this.formatChunk(c, c.content.length > perChunkCap
        ? sliceChunkToBudget(c.content, c.title || '', perChunkCap)
        : c.content);
      const partLen = part.length + (kept.length > 0 ? 2 : 0);
      if (total + partLen > 36_000) continue;
      kept.push(part);
      total += partLen;
      perSource.set(capKey, (perSource.get(capKey) || 0) + 1);
    }
    return kept.join('\n\n');
  }

  private async embedQuery(query: string): Promise<number[] | null> {
    // Key covers exactly what is embedded (8000 chars) + model: a
    // 500-char prefix key made prefix-sharing queries share one
    // vector, and retained raw visitor text as map keys.
    const embeddedText = query.slice(0, 8000);
    const cacheKey = createHash('sha256')
      .update(`${process.env.EMBEDDING_MODEL || ''}\n${embeddedText}`).digest('hex');
    const cached = this.queryEmbeddingCache.get(cacheKey);
    if (cached) {
      const ageMs = Date.now() - cached.ts;
      if (cached.vector && ageMs < this.CACHE_TTL) return cached.vector;
      // lat1153 negative cache: a recent failure for this exact query
      // answers keyword-only immediately instead of every repeat turn
      // paying the full timeout wait while the provider is slow/down.
      // Short window only, so provider recovery is picked up quickly;
      // other queries are unaffected.
      if (!cached.vector && ageMs < DbKnowledgeBaseProvider.QUERY_EMBED_NEGATIVE_TTL_MS) return null;
    }
    const inflight = this.queryEmbeddingInflight.get(cacheKey);
    if (inflight) return inflight;
    const embed = embeddingProviderFromEnv();
    if (!embed) return null;
    const attempt = (async (): Promise<number[] | null> => {
      let vector: number[] | null = null;
      // Query embedding is an enhancement, never a gate: keyword ranking
      // answers alone, so cap the wait at 800ms. The provider fetch has a
      // 30s timeout sized for indexing batches — awaiting it here held
      // the session lock and queued the visitor's next message behind it.
      // lat1153: expiry aborts the fetch itself; the old race only
      // abandoned it, leaving the socket/quota held for 30s per turn
      // with the eventual result discarded uncached.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DbKnowledgeBaseProvider.QUERY_EMBED_TIMEOUT_MS);
      try {
        const [v] = await Promise.race([
          embed([embeddedText], controller.signal),
          new Promise<never>((_resolve, reject) => {
            controller.signal.addEventListener('abort', () => reject(new Error('query embedding timeout')), { once: true });
          }),
        ]);
        vector = Array.isArray(v) && v.length > 0 ? v : null;
      } catch (err) {
        console.error('[KnowledgeLookup] Query embedding failed; keyword ranking only:', err);
      } finally {
        clearTimeout(timer);
      }
      // Cache success for CACHE_TTL and failure for the short negative
      // window (checked above); both bounded by the same cap.
      this.setCapped(this.queryEmbeddingCache, cacheKey, { vector, ts: Date.now() }, DbKnowledgeBaseProvider.MAX_QUERY_EMBEDDINGS);
      return vector;
    })();
    this.queryEmbeddingInflight.set(cacheKey, attempt);
    try {
      return await attempt;
    } finally {
      if (this.queryEmbeddingInflight.get(cacheKey) === attempt) {
        this.queryEmbeddingInflight.delete(cacheKey);
      }
    }
  }

  /**
   * Ranked retrieval: BM25 keyword scoring over the tenant's chunks,
   * blended with embedding cosine when available. Returns '' only when
   * the tenant has no chunks or nothing is relevant, so the caller can
   * fall back to the capped dump.
   */
  /**
   * Load stored embeddings for candidate chunks, tenant-scoped and
   * batched by id. The content corpus deliberately excludes the
   * embedding column (one corpus-wide BYTEA select stalled the PG
   * bridge); 100-row batches keep each bridge op bounded, results
   * mutate the cached chunk objects so repeat questions reuse them,
   * and nothing is fetched at all in keyword-only deployments.
   * Chunks whose metadata records a mock model are never served.
   */
  /** Candidate chunks still missing a stored vector, keyed by id. */
  private missingEmbeddingChunks(chunks: TenantChunk[]): Map<string, TenantChunk> | null {
    if (retrievalMode() !== 'hybrid') return null;
    const missing = chunks
      .filter((c) => c.id && c.embedding.length === 0)
      .slice(0, DbKnowledgeBaseProvider.MAX_VECTOR_CHUNKS);
    if (missing.length === 0) return null;
    return new Map(missing.map((c) => [c.id as string, c]));
  }

  private applyEmbeddingRows(
    byId: Map<string, TenantChunk>,
    rows: Array<{ id: string; embedding: Buffer | Uint8Array | null; metadata: string | null }>,
  ): void {
    for (const row of rows) {
      const chunk = byId.get(row.id);
      if (!chunk) continue;
      try {
        const meta = JSON.parse(row.metadata || '{}');
        if (/^mock/i.test(String(meta.embeddingModel || ''))) continue;
      } catch {
        // Unparseable metadata cannot prove the vector is not a
        // mock — fail closed, keyword ranking still answers.
        continue;
      }
      chunk.embedding = deserializeEmbedding(row.embedding);
    }
  }

  private attachEmbeddings(tenantId: string, chunks: TenantChunk[]): void {
    const byId = this.missingEmbeddingChunks(chunks);
    if (!byId) return;
    const db = this.chunkDb;
    if (!db) return;
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      try {
        const rows = db.prepare(embeddingsSql(batch.length)).all(tenantId, ...batch) as Array<{
          id: string; embedding: Buffer | Uint8Array | null; metadata: string | null;
        }>;
        this.applyEmbeddingRows(byId, rows);
      } catch (err) {
        console.error(`[KnowledgeLookup] embedding load failed for tenant ${tenantId}; keyword ranking only:`, err);
        return;
      }
    }
  }

  /**
   * Async-pool twin of attachEmbeddings: same SQL/params and batching
   * via asyncDb.query, never the sync bridge. Caller gates on asyncDb
   * being present.
   */
  private async attachEmbeddingsAsync(tenantId: string, chunks: TenantChunk[]): Promise<void> {
    const byId = this.missingEmbeddingChunks(chunks);
    if (!byId) return;
    const asyncDb = this.asyncDb;
    if (!asyncDb) return;
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      try {
        const rows = await asyncDb.query(embeddingsSql(batch.length), [tenantId, ...batch], { timeoutMs: 400 });
        this.applyEmbeddingRows(byId, rows);
      } catch (err) {
        console.error(`[KnowledgeLookup] embedding load failed for tenant ${tenantId}; keyword ranking only:`, err);
        return;
      }
    }
  }

  async getRelevantKnowledge(query: string, tenantId: string): Promise<string> {
    // Async pool present: corpus, relevance prefilter and embeddings
    // all load via asyncDb.query — never the sync bridge — and the
    // load warms chunkCache/dumpCache for the sync calls that follow
    // in the turn. Absent/null: the original sync path, unchanged.
    const loaded = this.asyncDb
      ? await this.loadRelevantChunksAsync(tenantId, query)
      : this.loadRelevantChunks(tenantId, query);
    // Free-tool page chunks (FAQ generators, ROI calculators) are
    // excluded from retrieval unless the visitor asked about that
    // tool — shared generic words (automatically, conversion,
    // website, support) made them outrank real product chunks and
    // answer unrelated questions live.
    const chunks = queryAsksAboutTool(query)
      ? loaded
      : loaded.filter((c) => !this.isToolChunk(c));
    if (chunks.length === 0) return '';

    if (this.asyncDb) await this.attachEmbeddingsAsync(tenantId, chunks);
    else this.attachEmbeddings(tenantId, chunks);
    const hasVectors = chunks.some((c) => c.embedding.length > 0);
    const queryEmbedding = hasVectors ? await this.embedQuery(query) : null;
    // Dual search (Claude plan problem 10): a Roman Urdu query
    // ranks poorly against English chunks on its own words
    // (qeemat/wapis/din match nothing), so rank the original AND
    // the English rewrite and merge by reciprocal-rank fusion.
    // The visitor's own product words ride in both legs.
    const rewrite = romanUrduRewrite(query);
    const rankLeg = (q: string) => rankChunks(q, chunks, queryEmbedding)
      .filter((r) => r.keywordScore > 0 || r.vectorScore >= 0.25);
    const ranked = (rewrite
      ? rrfFuse([rankLeg(query), rankLeg(rewrite)], 60,
          (r) => `${r.chunk.title || ''}|${(r.chunk.content || '').slice(0, 120)}`)
      : rankLeg(query)
    ).slice(0, DbKnowledgeBaseProvider.TOP_K);
    if (ranked.length === 0) return '';

    const budget = DbKnowledgeBaseProvider.KNOWLEDGE_CHAR_BUDGET;
    const perChunkBudget = Math.max(1200, Math.floor(budget / Math.max(ranked.length, 1)));
    const parts = ranked.map((r) =>
      this.formatChunk(
        r.chunk,
        r.chunk.content.length > perChunkBudget
          ? sliceChunkToBudget(r.chunk.content, query, perChunkBudget)
          : r.chunk.content,
      ),
    );
    let text = this.assemble(parts);
    // Decisive-fact injection (live PR233 2026-12-26): ranked
    // TOP_K can surface a stale sale chunk / single price while
    // the newest Sale policy record and the pack form sit
    // outside the ranked set — brain precedence/combo logic is
    // correct but never sees them (22 Dec quoted, 3 vests
    // totalled as singles). Scan the loaded corpus and prepend
    // the latest sale-end record and pack-variant lines for
    // the named product when the ranked text lacks them.
    try {
      const saleAsk = /\b(sale|discount|offer|promo|kab khatam|khatam hogi)\b/i.test(query);
      const qtyAsk = /\b(\d+|two|three|four|five|six|do|teen|char|chaar|paanch)\b[^?]{0,40}\b(total|how much|kitna|kitne|price|cost)\b|\b(how much|total|kitna|kitne)\b[^?]{0,40}\b(\d+|two|three|four|five|six|do|teen|char|chaar|paanch)\b/i.test(query)
        || /^how much for \d+/i.test(query.trim());
      // lat0853/lat0953/lat1053: no branch builds the joined
      // corpus (up to 800 chunks, ~0.5MB) any more — quantity
      // reads memoised per-chunk pack lines, sale-date reads
      // memoised per-chunk sale-end matches (the pattern cannot
      // cross a newline, so chunk order = corpus order).
      if (saleAsk) {
        let best: { score: number; sentence: string } | null = null;
        // Corpus-wide Nov/Dec verdict, from the per-chunk memo,
        // probed only when an early-year end needs the wrap.
        let hasNovDec: boolean | null = null;
        for (const c of chunks) {
          for (const end of this.saleEndsFor(c)) {
            let score = end.score;
            if (score < 300) {
              if (hasNovDec === null) hasNovDec = chunks.some((x) => this.saleNovDecFor(x));
              if (hasNovDec) score += 10000;
            }
            if (!best || score > best.score) best = { score, sentence: end.sentence };
          }
        }
        // Answer-time active check (D17): a structured/parsed sale
        // record whose end has passed must not be injected as a
        // running sale; the status line leads so neither the brain
        // nor the LLM presents an ended sale as current.
        const saleChunks = chunks.filter((c) => /sale end/i.test(c.content));
        const picked = saleChunks.length
          ? pickSaleRecord(saleChunks.map((c) => c.content).join('\n'))
          : null;
        if (picked && picked.status === 'ended') {
          text = `Sale status: ended on ${picked.record.endsAt.slice(0, 10)}`
            + `${picked.record.timezone ? ` (${picked.record.timezone})` : ''}. `
            + `Do not present this sale as currently running.\n\n${text}`;
        } else {
          if (best && !text.toLowerCase().includes(best.sentence.toLowerCase().slice(0, 40))) text = `Sale policy: ${best.sentence.replace(/[.\s]+$/, '')}.\n\n${text}`;
          if (picked && picked.status === 'upcoming') {
            text = `Sale status: upcoming, starts ${picked.record.startsAt?.slice(0, 10)}`
              + `${picked.record.timezone ? ` (${picked.record.timezone})` : ''}.\n\n${text}`;
          }
        }
      }
      if (qtyAsk) {
        const terms = query.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2 && !/^(how|much|for|the|total|price|cost|kitna|kitne|two|three|four|five|six|teen|char|chaar|paanch)$/.test(w))
          .map((w) => w.replace(/s$/, ''));
        // Hunt1653: the old gate skipped injection whenever ANY
        // "\d-pack" text was ranked — a bundle chunk naming a
        // bandana 2-Pack suppressed the vest pack record, and
        // the pack-chunk filter required a typed "price:" line
        // a description-priced pack record does not carry.
        // Inject the named product's compact pack record(s)
        // unless that record head is already in the ranked text.
        const packFormRe = /\b(?:\d|two|three|four|five|six)[- ]?pack\b|\bpack of (?:\d|two|three|four|five|six)\b|\b(?:twin|double)[- ]pack\b|\bset of (?:\d|two|three|four|five|six)\b/i;
        const packBlocks: string[] = [];
        const textLower = text.toLowerCase();
        for (const c of chunks) {
          const blocks = this.compactBlocksFor(c);
          const heads = this.compactBlockHeadsFor(c);
          for (let i = 0; i < blocks.length; i++) {
            const head = heads[i];
            if (!packFormRe.test(head)) continue;
            if (!terms.some((term) => head.includes(term))) continue;
            if (textLower.includes(head.slice(0, 60))) continue;
            packBlocks.push(this.formatChunk(c, blocks[i]));
            if (packBlocks.length >= 3) break;
          }
          if (packBlocks.length >= 3) break;
        }
        // lat0953: priced pack lines from the per-chunk memo, in
        // corpus order (chunk order, then line order — the same
        // sequence splitting the joined corpus produced), same
        // first-4 cut; no corpus join/split per quantity ask.
        const packLines: string[] = [];
        for (const c of chunks) {
          for (const { line, lower } of this.packLinesFor(c)) {
            if (!terms.some((term) => lower.includes(term))) continue;
            packLines.push(line);
            if (packLines.length >= 4) break;
          }
          if (packLines.length >= 4) break;
        }
        // Pack variant lines carry no product name; pair them
        // with their record head from the same chunk.
        const packChunks = chunks
          .filter((c) => this.isPackChunk(c)
            && terms.some((term) => this.lowerContentFor(c).includes(term)))
          .slice(0, 2)
          .map((c) => this.formatChunk(c, c.content.slice(0, 1200)));
        const inject = [...packBlocks, ...packChunks, ...packLines].filter(Boolean);
        if (inject.length) text = `${inject.join('\n\n')}\n\n${text}`;
      }
    } catch { /* decisive injection is best-effort */ }
    console.log(
      `[KnowledgeLookup] tenant=${tenantId} ranked ${ranked.length}/${chunks.length} chunks ` +
      `(mode=${queryEmbedding && hasVectors ? 'hybrid' : 'bm25-only'}): ` +
      ranked.map((r) => `[${r.score.toFixed(2)}] ${r.chunk.title || r.chunk.sourceUrl || '(untitled)'}`).join(', '),
    );
    return text;
  }

  /** Immediately clear cached knowledge for a tenant (called on deletion). */
  static clearTenantCache(tenantId: string): void {
    clearTenantKnowledgeCache(tenantId);
  }
}
