import { GeneratorInput, ProviderConfig, GeneratorOutput, CacheConfig, ModelAdapter } from './types';
import { detectProvider } from './provider';
import { OpenAIAdapter } from './providers/openai';
import { AnthropicAdapter } from './providers/anthropic';
import { OpenRouterAdapter } from './providers/openrouter';
import { LocalModelAdapter } from './providers/local';
import { ResponseCache } from './cache';
import { Telemetry, estimateCost } from './telemetry';
import { guardModelOutput, resolveLlmBaseUrl } from '@conversation-engine/core-types';

export interface GeneratorConfig {
  cache?: CacheConfig;
  fallbackResponse?: string;
  maxRetries?: number;
  llmBaseUrl?: string;
}

export class ResponseGenerator {
  private cache: ResponseCache;
  private telemetry: Telemetry;
  private fallbackResponse: string;
  private maxRetries: number;
  private config: GeneratorConfig;

  constructor(config: GeneratorConfig = {}) {
    this.config = config;
    this.cache = new ResponseCache(config.cache || { enabled: true, ttlMs: 60000, maxEntries: 500 });
    this.telemetry = new Telemetry();
    this.fallbackResponse = config.fallbackResponse || 'I apologize, but I\'m having trouble processing your request right now. Please try again in a moment.';
    this.maxRetries = config.maxRetries ?? 2;
  }

  private resolveAdapter(model: string): ModelAdapter {
    const provider = detectProvider(model);
    switch (provider) {
      case 'anthropic': return new AnthropicAdapter();
      case 'openrouter': return new OpenRouterAdapter();
      case 'local': return new LocalModelAdapter();
      default: return new OpenAIAdapter(this.llmBaseUrl);
    }
  }

  private get llmBaseUrl(): string | undefined {
    return resolveLlmBaseUrl(this.config?.llmBaseUrl, undefined)
      || resolveLlmBaseUrl(process.env.LLM_BASE_URL, undefined)
      || resolveLlmBaseUrl(process.env.OPENAI_BASE_URL, undefined);
  }

  async generate(input: GeneratorInput, signal?: AbortSignal): Promise<GeneratorOutput> {
    const start = performance.now();
    const model = input.tenantConfig?.model || 'gpt-4o-mini';
    const provider = detectProvider(model);

    // Check cache (re-guarded on read: entries are only written
    // post-guard, but a cached reply is still visitor-facing text)
    const cachedRaw = this.cache.get(input);
    const cachedGuard = cachedRaw ? guardModelOutput(cachedRaw.response || '', input.systemPrompt) : null;
    const cached = cachedRaw && cachedGuard && !cachedGuard.blocked && cachedGuard.text.trim()
      ? cachedRaw
      : null;
    if (cached) {
      this.telemetry.record({
        provider, model, latencyMs: 0, promptTokens: 0, completionTokens: 0,
        totalTokens: 0, estimatedCost: 0, success: true, cached: true, retries: 0,
      });
      return cached;
    }

    // Resolve config
    const baseUrl = this.llmBaseUrl;
    const config: ProviderConfig = {
      model,
      temperature: input.tenantConfig?.temperature ?? 0.7,
      maxTokens: input.tenantConfig?.maxTokens ?? 1024,
      ...(baseUrl ? { baseUrl } : {}),
    };

    const adapter = this.resolveAdapter(model);
    let lastError: Error | null = null;
    let retries = 0;

    for (let attempt = 0; attempt <= this.maxRetries + 1; attempt++) {
      if (signal?.aborted) {
        return this.buildFallback(input, 'Request aborted');
      }

      try {
        const rawOutput = await adapter.generate(input, config, signal);
        // Output guard before cache/return: a prompt-leaking reply
        // must never be served, and must never be cached for replay.
        const guarded = guardModelOutput(rawOutput.response || '', input.systemPrompt);
        const output: GeneratorOutput = guarded.blocked || !guarded.text.trim()
          ? {
              ...rawOutput,
              response: guarded.blocked ? guarded.text : this.fallbackResponse,
              confidence: Math.min(rawOutput.confidence ?? 0, 0.1),
              safetyFlags: [...(rawOutput.safetyFlags || []), guarded.blocked ? 'output_guard_blocked' : 'empty_response'],
            }
          : rawOutput;
        const latencyMs = Math.round(performance.now() - start);

        const usage = output.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, provider, model, latencyMs };
        const cost = estimateCost(provider, model, usage.promptTokens, usage.completionTokens);

        this.telemetry.record({
          provider, model, latencyMs,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          totalTokens: usage.totalTokens,
          estimatedCost: cost, success: true, retries, cached: false,
        });

        this.cache.set(input, output);
        return output;
      } catch (err: any) {
        lastError = err;
        retries++;
        const isRetryable = err.code === 'ERR_LLM_OVERLOADED' || err.code === 'ERR_LLM_PROVIDER_UNAVAILABLE';
        if (isRetryable && attempt < this.maxRetries) {
          await sleep(500 * Math.pow(2, attempt));
          continue;
        }
        break;
      }
    }

    // All retries exhausted — fallback
    const latencyMs = Math.round(performance.now() - start);
    this.telemetry.record({
      provider, model, latencyMs, promptTokens: 0, completionTokens: 0,
      totalTokens: 0, estimatedCost: 0, success: false,
      error: lastError?.message || 'Unknown error', retries, cached: false,
    });

    return this.buildFallback(input, lastError?.message || 'LLM unavailable');
  }

  async *generateStream(input: GeneratorInput, signal?: AbortSignal): AsyncIterable<GeneratorOutput | StreamChunk> {
    const model = input.tenantConfig?.model || 'gpt-4o-mini';
    const adapter = this.resolveAdapter(model);
    const config: ProviderConfig = {
      model,
      temperature: input.tenantConfig?.temperature ?? 0.7,
      maxTokens: input.tenantConfig?.maxTokens ?? 1024,
    };

    try {
      const stream = adapter.generateStream(input, config, signal);
      // Buffer-verify-then-stream: raw provider chunks are never
      // yielded. The full text is output-guarded first; only the
      // verified text is chunked out, so a leaking/unsafe reply
      // cannot reach a visitor token-by-token before any check runs.
      let fullContent = '';
      for await (const chunk of stream) {
        fullContent += chunk.delta;
      }
      const guarded = guardModelOutput(fullContent, input.systemPrompt);
      const verified = guarded.blocked
        ? guarded.text
        : (guarded.text.trim() ? guarded.text : this.fallbackResponse);
      for (let index = 0; index < verified.length; index += 24) {
        yield { delta: verified.slice(index, index + 24) };
      }
      yield { delta: '', finishReason: 'stop' as const };

      // After stream completes, yield the full output
      yield {
        type: 'complete' as const,
        response: verified,
        cta: { primaryCTA: 'none', label: '', link: '' },
        quickReplies: [],
        confidence: 0.8,
        safetyFlags: [],
        reasoning: { tone: 'neutral', salesPressure: 'low', knowledgeReferenced: [], ctaTiming: 'neutral', followUpSupported: true },
      } as unknown as StreamChunk;
    } catch {
      const fallback = this.buildFallback(input, 'Stream failed');
      yield { delta: fallback.response, finishReason: 'stop' };
    }
  }

  private buildFallback(input: GeneratorInput, reason: string): GeneratorOutput {
    return {
      response: this.fallbackResponse,
      updatedCta: input.currentCta.primaryCTA !== 'none' ? input.currentCta : { primaryCTA: 'none', label: '', link: '' },
      suggestedQuickReplies: input.quickReplies.slice(0, 3),
      confidence: 0.1,
      safetyFlags: ['fallback_triggered'],
      reasoning: {
        tone: 'neutral',
        salesPressure: 'low',
        knowledgeReferenced: [],
        ctaTiming: 'defer',
        followUpSupported: true,
      },
    };
  }

  getTelemetry(): Telemetry {
    return this.telemetry;
  }

  getCacheStats() {
    return this.cache.stats();
  }

  clearCache(): void {
    this.cache.clear();
  }
}

interface StreamChunk {
  delta: string;
  finishReason?: 'stop' | 'length';
  type?: 'complete';
  response?: string;
  cta?: any;
  quickReplies?: any[];
  confidence?: number;
  safetyFlags?: string[];
  reasoning?: any;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
