import { Chunk, EmbeddingChunk, EmbeddingConfig } from '../types';
import { EmbeddingProvider } from '../interfaces';

/**
 * Honest no-provider embedder.
 *
 * When no real embedding key is configured (OPENROUTER_API_KEY /
 * OPENAI_API_KEY), retrieval is keyword (BM25) only. This provider
 * returns NO vectors — never fabricated/mock ones — so nothing fake
 * is stored or served, and callers can label the mode truthfully as
 * keyword-only instead of claiming hybrid search.
 */
export class UnavailableEmbeddingProvider implements EmbeddingProvider {
  readonly model = 'none (keyword-only)';
  readonly embeddingVersion = 'none';

  async embed(chunks: Chunk[], _config?: Partial<EmbeddingConfig>): Promise<EmbeddingChunk[]> {
    return chunks.map((chunk) => ({ chunk, embedding: [] }));
  }

  async embedQuery(_query: string, _config?: Partial<EmbeddingConfig>): Promise<number[]> {
    return [];
  }
}

/** True for providers whose vectors must never be stored or served. */
export function isMockEmbeddingModel(model: string | undefined | null): boolean {
  return !!model && /^mock/i.test(model.trim());
}
