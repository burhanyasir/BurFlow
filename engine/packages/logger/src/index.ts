import pino from 'pino';
import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';

// ─── Request Context (AsyncLocalStorage) ──────────────────────
export interface RequestContext {
  requestId: string;
  tenantId?: string;
  userId?: string;
  sessionId?: string;
  ip?: string;
}

const requestContext = new AsyncLocalStorage<RequestContext>();

export function getRequestContext(): RequestContext | undefined {
  return requestContext.getStore();
}

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return requestContext.run(ctx, fn);
}

export function generateRequestId(): string {
  return randomUUID();
}

// ─── Secret Redaction Paths ───────────────────────────────────
// Exported so tests assert against the real list — a copied list in
// the test file drifted and let bearer fields below go uncovered.
export const REDACT_PATHS = [
  'password', 'passwordHash', 'currentPassword', 'newPassword',
  '*.password', '*.passwordHash', '*.currentPassword', '*.newPassword',
  'authorization', '*.authorization',
  'key', 'keyHash', '*.key', '*.keyHash',
  'token', '*.token',
  'apiKey', 'apiKeyHash', '*.apiKey', '*.apiKeyHash',
  'secret', '*.secret',
  'salt', '*.salt',
  // Webhook URLs are bearer secrets (a Slack/custom hook URL alone is
  // enough to post into the customer's channel) — never log them.
  'slackWebhookUrl', '*.slackWebhookUrl',
  'customWebhookUrl', '*.customWebhookUrl',
  'webhookUrl', '*.webhookUrl',
  'signingSecret', '*.signingSecret',
  'webhookSecret', '*.webhookSecret',
  'req.body.slackWebhookUrl', 'req.body.customWebhookUrl',
  'req.body.webhookUrl', 'req.body.url',
  'Authorization',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'headers.authorization',
  'headers["x-api-key"]',
  // Visitor session ids are bearer credentials within a tenant
  // (chat.ts: whoever presents one can read operator messages,
  // subscribe to takeover events and continue the conversation,
  // incl. booking drafts echoing name/contact). They were logged in
  // full via createContextLogger child bindings, agent-chat takeover
  // logs and the crisis log — anyone with log access could hijack
  // the visitor session. Same for the other bearer shapes that only
  // had exact-name coverage ('token' did not cover refreshToken /
  // accessToken / widgetToken) and the headers that carry them.
  'sessionId', '*.sessionId',
  'refreshToken', '*.refreshToken',
  'accessToken', '*.accessToken',
  'widgetToken', '*.widgetToken',
  'cookie', '*.cookie',
  'req.headers.cookie', 'headers.cookie',
  'req.headers["x-widget-token"]', 'headers["x-widget-token"]',
  'req.headers["x-session-id"]', 'headers["x-session-id"]',
];

// ─── Logger Factory ───────────────────────────────────────────
export type Logger = pino.Logger;

const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'];

/** Raw LOG_LEVEL went straight to pino: junk ('banana') or padded
 * (' info ') threw here at import time (crash-loop) while the env
 * preflight stayed green. Normalize trim/case; junk falls back to
 * 'info' (validate-env warns it is ignored). */
export function resolveLogLevel(raw = process.env.LOG_LEVEL): string {
  const v = (raw || '').trim().toLowerCase();
  return LOG_LEVELS.includes(v) ? v : 'info';
}

export function createLogger(name: string): Logger {
  return pino({
    name,
    level: resolveLogLevel(),
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

// ─── Context-Aware Child Logger ───────────────────────────────
export function createContextLogger(
  baseLogger: Logger,
  extra?: Partial<RequestContext>,
): Logger {
  const ctx = getRequestContext();
  return baseLogger.child({
    requestId: ctx?.requestId || extra?.requestId,
    tenantId: ctx?.tenantId || extra?.tenantId,
    userId: ctx?.userId || extra?.userId,
    sessionId: ctx?.sessionId || extra?.sessionId,
  });
}

// ─── Timing Helper ────────────────────────────────────────────
export function startTiming(): { elapsedMs: () => number } {
  const start = performance.now();
  return {
    elapsedMs: () => Math.round(performance.now() - start),
  };
}

// ─── Audit Event Logger ───────────────────────────────────────
export interface AuditEvent {
  event: string;
  success: boolean;
  tenantId?: string;
  userId?: string;
  ip?: string;
  detail?: string;
}

export function logAuditEvent(logger: Logger, event: AuditEvent): void {
  const ctx = getRequestContext();
  logger.info({
    audit: true,
    event: event.event,
    success: event.success,
    tenantId: event.tenantId || ctx?.tenantId,
    userId: event.userId || ctx?.userId,
    ip: event.ip || ctx?.ip,
    detail: event.detail,
  }, `audit: ${event.event} ${event.success ? 'succeeded' : 'failed'}`);
}

// Re-export pino types
export { pino };

// Re-export metrics
export { metrics } from './metrics';
export type { Metrics } from './metrics';
