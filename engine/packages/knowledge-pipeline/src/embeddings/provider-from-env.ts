import { EmbeddingProvider } from '../interfaces';
import { OpenAIEmbeddingProvider } from './openai-embedder';
import { UnavailableEmbeddingProvider } from './unavailable-embedder';

/**
 * Build the embedding provider from existing configuration.
 *
 * Precedence (same keys the rest of BurFlow already uses):
 *   OPENROUTER_API_KEY  -> OpenRouter embeddings endpoint
 *   explicitKey / OPENAI_API_KEY -> OpenAI embeddings endpoint
 *   EMBEDDING_MODEL     -> optional model override (operator's choice;
 *                          must match the endpoint's naming)
 * No key at all -> UnavailableEmbeddingProvider (keyword/BM25 only,
 * honestly labelled; mock vectors are never substituted).
 */
export function createEmbeddingProviderFromEnv(explicitKey?: string): EmbeddingProvider {
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  if (openRouterKey) {
    return new OpenAIEmbeddingProvider(
      openRouterKey,
      process.env.EMBEDDING_MODEL || 'openai/text-embedding-3-small',
      30000,
      'https://openrouter.ai/api/v1/embeddings',
    );
  }
  const apiKey = explicitKey || process.env.OPENAI_API_KEY;
  if (apiKey) {
    return new OpenAIEmbeddingProvider(
      apiKey,
      process.env.EMBEDDING_MODEL || 'text-embedding-3-small',
    );
  }
  return new UnavailableEmbeddingProvider();
}

/** 'hybrid' only when a real provider is configured, else 'bm25-only'. */
export function embeddingRetrievalMode(explicitKey?: string): 'hybrid' | 'bm25-only' {
  return process.env.OPENROUTER_API_KEY || explicitKey || process.env.OPENAI_API_KEY
    ? 'hybrid'
    : 'bm25-only';
}
