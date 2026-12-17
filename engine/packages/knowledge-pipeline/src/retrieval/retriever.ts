import { RetrievalQuery, RetrievalResult, VectorSearchResult } from '../types';
import { Retriever, EmbeddingProvider, VectorStore, Reranker } from '../interfaces';

export class KnowledgeRetriever implements Retriever {
  private embedder: EmbeddingProvider;
  private vectorStore: VectorStore;
  private reranker?: Reranker;

  constructor(embedder: EmbeddingProvider, vectorStore: VectorStore, reranker?: Reranker) {
    this.embedder = embedder;
    this.vectorStore = vectorStore;
    this.reranker = reranker;
  }

  async retrieve(query: RetrievalQuery): Promise<RetrievalResult> {
    const startTime = performance.now();
    const sanitizedQuery = query.query.trim();

    if (!sanitizedQuery) {
      return {
        chunks: [],
        query: query.query,
        retrievalTimeMs: performance.now() - startTime,
        totalCandidates: 0,
        usedReranker: query.useReranker || false,
        usedHybridSearch: false,
      };
    }

    // A provider failure (or no provider configured) degrades to
    // honest BM25-only search over stored chunk text — it must never
    // throw the whole retrieval away or substitute mock vectors.
    let queryEmbedding: number[] = [];
    try {
      queryEmbedding = await this.embedder.embedQuery(sanitizedQuery);
    } catch {
      queryEmbedding = [];
    }
    const hasVector = Array.isArray(queryEmbedding) && queryEmbedding.length > 0
      && !/^mock/i.test(this.embedder.model.trim());
    // Hybrid only when a real query vector actually exists.
    const usedHybrid = hasVector && query.useHybridSearch !== false;

    let results = await this.vectorStore.search(
      hasVector ? queryEmbedding : [],
      query.tenantId,
      usedHybrid ? query.topK * 3 : query.topK,
      query.threshold,
      query.metadataFilters,
      // Always pass the text: BM25 is either the fusion partner
      // (hybrid) or the whole ranking (keyword-only).
      sanitizedQuery,
    );

    // Keyword-only: zero BM25 score means no match at all — never
    // return arbitrary chunks as if they were retrieved evidence.
    if (!hasVector) results = results.filter((r) => r.score > 0);
    const totalCandidates = results.length;

    if (query.useReranker && this.reranker && results.length > 0) {
      results = await this.reranker.rerank(sanitizedQuery, results, query.topK);
    } else {
      results = results.slice(0, query.topK);
    }

    const enhancedResults = results.map(r => ({
      ...r,
      confidence: Math.min(1, Math.max(0, r.score)),
    }));

    const retrievalTimeMs = performance.now() - startTime;

    return {
      chunks: enhancedResults,
      query: query.query,
      retrievalTimeMs,
      totalCandidates,
      usedReranker: query.useReranker || false,
      usedHybridSearch: usedHybrid,
    };
  }
}
