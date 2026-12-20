import type { Request, Response } from 'express';
import { guardModelOutput } from '@conversation-engine/core-types';

/**
 * SSE streaming chat — buffer-verify-then-stream.
 *
 * The previous handler ran the pipeline only as an auth/safety check
 * (with the LLM key withheld), DISCARDED its verified response, then
 * streamed a second, raw LLM completion built from the tenant system
 * prompt + the raw visitor message. That bypassed everything the JSON
 * path enforces: the crisis intercept (a crisis turn returned 200
 * with CRISIS_RESPONSE, which was thrown away for a sales answer),
 * retrieved-knowledge grounding, the stage-6a grounding verifier /
 * output guardrail / PII redaction, and the empty-bubble guard — and
 * it handed prompt injection in the visitor message a direct line to
 * the model with no instruction hierarchy.
 *
 * Now the stream is the JSON pipeline's verified response, chunked
 * after the fact — the same posture as the saas-api widget route.
 * Nothing reaches the visitor before crisis interception, retrieval,
 * generation and stage-6a safety have all run on it.
 */

export interface ChatStreamPipelineResult {
  statusCode: number;
  response: string;
  turnId: string;
  error?: { code?: string; message?: string };
}

export interface ChatStreamDeps {
  validate: (body: unknown) => { errors: string[] };
  resolveTenant: (headers: Record<string, string>) => Promise<{ tenantId: string } | { forbidden: true } | null>;
  ensureSession: (tenantId: string, providedSessionId: string) => Promise<string>;
  runTurn: (input: {
    message: string;
    tenantId: string;
    sessionId: string;
    headers: Record<string, string>;
    ip: string;
  }) => Promise<ChatStreamPipelineResult>;
  /** Visitor-facing text when the verified response is empty. */
  fallbackResponse?: string;
  onError?: (err: unknown) => void;
}

export const STREAM_FALLBACK_RESPONSE =
  "I couldn't check that just now — please try again in a moment, or message the team via the contact page.";

function chunkText(text: string, size = 24): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks;
}

export function createChatStreamHandler(deps: ChatStreamDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const validation = deps.validate(req.body);
      if (validation.errors.length > 0) {
        res.status(400).json({ error: 'Validation failed', details: validation.errors });
        return;
      }

      const { message, sessionId } = (req.body || {}) as { message: string; sessionId?: string };
      const headers = req.headers as Record<string, string>;

      const resolved = await deps.resolveTenant(headers);
      if (!resolved) {
        res.status(401).json({ error: 'Valid API key required' });
        return;
      }
      if ('forbidden' in resolved) {
        res.status(403).json({ error: 'This API key does not have write permission', code: 'API_KEY_PERMISSION_DENIED' });
        return;
      }
      const resolvedTenant = resolved.tenantId;

      const providedSessionId = sessionId || (req.headers['x-session-id'] as string) || '';
      const effectiveSessionId = await deps.ensureSession(resolvedTenant, providedSessionId);

      // Full pipeline, identical to POST /api/chat: trip-wire crisis
      // intercept, input guardrail + PII, tenant rate limit, knowledge
      // retrieval, generation, stage-6a verifier/guardrail/PII.
      const result = await deps.runTurn({
        message,
        tenantId: resolvedTenant,
        sessionId: effectiveSessionId,
        headers,
        ip: req.ip || '',
      });

      if (result.statusCode !== 200) {
        res.status(result.statusCode).json({
          response: result.response,
          turnId: result.turnId,
          error: result.error
            ? { code: result.error.code, message: result.error.message }
            : undefined,
        });
        return;
      }

      // Final gate before any byte is streamed: prompt-leak guard,
      // and never an empty bubble.
      const guarded = guardModelOutput(result.response || '');
      const verified = guarded.blocked
        ? guarded.text
        : (guarded.text.trim() ? guarded.text : (deps.fallbackResponse || STREAM_FALLBACK_RESPONSE));

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      try {
        for (const chunk of chunkText(verified)) {
          res.write(`data: ${JSON.stringify({ type: 'token', content: chunk })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ type: 'done', finishReason: 'stop' })}\n\n`);
        res.write(`data: ${JSON.stringify({
          type: 'complete',
          turnId: result.turnId || effectiveSessionId,
          fullContent: verified,
        })}\n\n`);
        res.write('data: [DONE]\n\n');
      } catch (writeErr: any) {
        if (writeErr?.code !== 'ERR_STREAM_WRITE_AFTER_END' && writeErr?.name !== 'AbortError') {
          deps.onError?.(writeErr);
        }
      } finally {
        try { res.end(); } catch { /* already closed */ }
      }
    } catch (err: any) {
      deps.onError?.(err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      } else {
        try { res.end(); } catch { /* already closed */ }
      }
    }
  };
}
