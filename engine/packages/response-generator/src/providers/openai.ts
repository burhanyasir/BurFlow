import { ModelAdapter } from '../provider';
import { GeneratorInput, ProviderConfig, GeneratorOutput, StreamChunk } from '../types';
import { buildPromptMessages } from '../prompt-builder';
import { resolveLlmBaseUrl } from '@conversation-engine/core-types';

function parseOutput(content: string, fallbackResponse: string): GeneratorOutput {
  const fallback: GeneratorOutput = {
    response: content || fallbackResponse,
    updatedCta: { primaryCTA: 'none', label: '', link: '' },
    suggestedQuickReplies: [],
    confidence: 0.5,
    safetyFlags: [],
    reasoning: { tone: 'neutral', salesPressure: 'low', knowledgeReferenced: [], ctaTiming: 'neutral', followUpSupported: true },
  };
  try {
    const parsed = JSON.parse(content);
    if (!parsed.response) return fallback;
    return {
      response: parsed.response,
      updatedCta: parsed.cta || { primaryCTA: 'none', label: '', link: '' },
      suggestedQuickReplies: parsed.quickReplies || [],
      confidence: parsed.confidence ?? 0.8,
      safetyFlags: parsed.safetyFlags || [],
      reasoning: {
        tone: parsed.reasoning?.tone || 'neutral',
        salesPressure: parsed.reasoning?.salesPressure || 'low',
        objectionHandled: parsed.reasoning?.objectionHandled,
        knowledgeReferenced: parsed.reasoning?.knowledgeReferenced || [],
        ctaTiming: parsed.reasoning?.ctaTiming || 'neutral',
        followUpSupported: parsed.reasoning?.followUpSupported ?? true,
      },
    };
  } catch {}
  return fallback;
}

export class OpenAIAdapter implements ModelAdapter {
  private baseUrl: string;
  constructor(baseUrl?: string) {
    this.baseUrl = resolveLlmBaseUrl(baseUrl ?? process.env.OPENAI_BASE_URL, 'https://api.openai.com/v1')!;
  }

  async generate(input: GeneratorInput, config: ProviderConfig, signal?: AbortSignal): Promise<GeneratorOutput> {
    const messages = buildPromptMessages(input);
    const apiKey = config.apiKey || process.env.LLM_API_KEY || '';
    const baseUrl = resolveLlmBaseUrl(config.baseUrl, this.baseUrl)!;

    // No adapter-level retry (lat1353): ResponseGenerator owns retry
    // with backoff, exactly as it does for the Anthropic/OpenRouter/
    // Local adapters, which all fail fast. This adapter previously
    // retried 429/5xx up to 3 more times with ZERO backoff (the
    // `continue` branches bypassed the sleep in the catch) inside the
    // generator's own retry loop — up to 12 fetches hammering an
    // already-overloaded provider before the honest fallback served.
    // Fail fast with the retryable code and let the one owning layer
    // decide whether/when to re-ask.
    if (signal?.aborted) throw Object.assign(new Error('Request aborted'), { code: 'ERR_LLM_TIMEOUT' });
    const start = performance.now();
    const body = { model: config.model, messages, temperature: config.temperature, max_tokens: config.maxTokens };
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
    const latencyMs = Math.round(performance.now() - start);

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      if (response.status === 429) throw Object.assign(new Error(`Rate limited: ${errorBody}`), { code: 'ERR_LLM_OVERLOADED' });
      if (response.status >= 500) throw Object.assign(new Error(`Server error: ${errorBody}`), { code: 'ERR_LLM_PROVIDER_UNAVAILABLE' });
      throw Object.assign(new Error(`Request failed: ${errorBody}`), { code: 'ERR_LLM_INFERENCE_FAILURE' });
    }

    const data = await response.json() as any;
    const choice = data.choices?.[0];
    if (!choice) throw Object.assign(new Error('No choices in response'), { code: 'ERR_LLM_INFERENCE_FAILURE' });

    const content = choice.message?.content || '';
    const output = parseOutput(content, input.currentCta.primaryCTA || '');

    output.usage = data.usage ? {
      promptTokens: data.usage.prompt_tokens,
      completionTokens: data.usage.completion_tokens,
      totalTokens: data.usage.total_tokens,
      provider: 'openai',
      model: config.model,
      latencyMs,
    } : { promptTokens: 0, completionTokens: 0, totalTokens: 0, provider: 'openai', model: config.model, latencyMs };

    return output;
  }

  async *generateStream(input: GeneratorInput, config: ProviderConfig, signal?: AbortSignal): AsyncIterable<StreamChunk> {
    const messages = buildPromptMessages(input);
    const apiKey = config.apiKey || process.env.LLM_API_KEY || '';

    const body = { model: config.model, messages, temperature: config.temperature, max_tokens: config.maxTokens, stream: true };
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) throw Object.assign(new Error(`Stream request failed: ${response.status}`), { code: 'ERR_LLM_INFERENCE_FAILURE' });
    if (!response.body) throw Object.assign(new Error('No response body'), { code: 'ERR_LLM_INFERENCE_FAILURE' });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6);
          if (data === '[DONE]') return;

          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta?.content || '';
            const finishReason = parsed.choices?.[0]?.finish_reason;
            if (delta || finishReason) yield { delta, finishReason: finishReason === 'stop' ? 'stop' : finishReason === 'length' ? 'length' : undefined };
          } catch {}
        }
      }
    } finally { reader.releaseLock(); }
  }
}

