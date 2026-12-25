import { EmbeddingProvider } from '../interfaces';
import { OpenAIEmbeddingProvider } from './openai-embedder';
import { UnavailableEmbeddingProvider } from './unavailable-embedder';

/**
 * An embedding key that is only a placeholder (the sk-or-xxxx… shape
 * from .env.example, changeme, your-…) previously installed a real
 * provider and read 'hybrid' while every embed failed provider
 * auth. Shape-only: a real key that was revoked/rotated still
 * cannot be proven from code — that proof is a successful embed.
 * Mirrors isPlaceholderMailKey (saas-api services/email.ts) and the
 * copy in saas-api utils/knowledge-indexing.ts + scripts/
 * validate-env.js — keep the markers in sync.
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

/**
 * An embedding key that cannot authenticate whatever its value: a
 * wrapped paste with internal whitespace, or a value copied with
 * its .env quotes. A real OpenRouter/OpenAI key contains neither.
 * Keep in sync with the mirrors named above.
 */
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

interface ResolvedEmbeddingKey {
  /** Trimmed chosen key (first non-blank, OpenRouter first). */
  key: string;
  /** True when the chosen key is the OpenRouter one. */
  openRouter: boolean;
  /** False for a placeholder/malformed chosen key: it shadows any
   *  real fallback behind it (same rule as the mail key), so the
   *  honest state is no provider until the dashboard value is fixed,
   *  never a silent switch to a different endpoint/model naming. */
  usable: boolean;
}

function resolveEmbeddingKey(explicitKey?: string): ResolvedEmbeddingKey | null {
  const openRouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const fallbackKey = (explicitKey || '').trim()
    || (process.env.OPENAI_API_KEY || '').trim();
  // First NON-BLANK trimmed key wins: a whitespace-only
  // OPENROUTER_API_KEY used to shadow a real OPENAI_API_KEY and
  // send "Bearer    " to OpenRouter (401 per embed, 'hybrid'
  // claimed, preflight green because it trims). Surrounding
  // whitespace on a real key is trimmed, like both mail stacks.
  const key = openRouterKey || fallbackKey;
  if (!key) return null;
  return {
    key,
    openRouter: !!openRouterKey,
    usable: !isPlaceholderEmbeddingKey(key)
      && !isMalformedEmbeddingKey(key, openRouterKey ? 'openrouter' : 'openai'),
  };
}

/**
 * Build the embedding provider from existing configuration.
 *
 * Precedence (same keys the rest of BurFlow already uses):
 *   OPENROUTER_API_KEY  -> OpenRouter embeddings endpoint
 *   explicitKey / OPENAI_API_KEY -> OpenAI embeddings endpoint
 *   EMBEDDING_MODEL     -> optional model override (operator's choice;
 *                          must match the endpoint's naming)
 * No usable key -> UnavailableEmbeddingProvider (keyword/BM25 only,
 * honestly labelled; mock vectors are never substituted).
 */
export function createEmbeddingProviderFromEnv(explicitKey?: string): EmbeddingProvider {
  const resolved = resolveEmbeddingKey(explicitKey);
  if (!resolved || !resolved.usable) return new UnavailableEmbeddingProvider();
  const model = usableEmbeddingModelName(process.env.EMBEDDING_MODEL, '');
  if (resolved.openRouter) {
    return new OpenAIEmbeddingProvider(
      resolved.key,
      model || 'openai/text-embedding-3-small',
      30000,
      'https://openrouter.ai/api/v1/embeddings',
    );
  }
  return new OpenAIEmbeddingProvider(
    resolved.key,
    model || 'text-embedding-3-small',
  );
}

/** 'hybrid' only when a usable provider is configured, else 'bm25-only'. */
export function embeddingRetrievalMode(explicitKey?: string): 'hybrid' | 'bm25-only' {
  const resolved = resolveEmbeddingKey(explicitKey);
  return resolved && resolved.usable ? 'hybrid' : 'bm25-only';
}
