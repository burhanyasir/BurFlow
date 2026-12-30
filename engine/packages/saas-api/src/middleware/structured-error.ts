import { Request, Response, NextFunction } from 'express';
import {
  createLogger, createContextLogger, generateRequestId, runWithContext,
  metrics, type RequestContext,
} from '@conversation-engine/logger';
const log = createLogger('saas-api:error');

export interface StructuredError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  statusCode: number;
}

export class AppError extends Error {
  public code: string;
  public statusCode: number;
  public details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode = 400, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    this.name = 'AppError';
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super('NOT_FOUND', `${resource} not found`, 404);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied') {
    super('FORBIDDEN', message, 403);
  }
}

export class ValidationError extends AppError {
  constructor(errors: string[]) {
    super('VALIDATION_ERROR', 'Validation failed', 400, { errors });
  }
}

export class RateLimitError extends AppError {
  constructor(retryAfter?: number) {
    super('RATE_LIMIT_EXCEEDED', 'Too many requests', 429, retryAfter ? { retryAfterSeconds: retryAfter } : undefined);
  }
}

export interface ErrorResponse {
  error: string;
  code?: string;
  details?: Record<string, unknown>;
  requestId?: string;
}

// ─── Request ID / correlation ─────────────────────────────────
// Client-supplied ids are echoed into logs, error bodies and the
// X-Request-Id response header, so only a bounded slug shape is
// accepted; anything else (oversized, whitespace/control characters,
// duplicated headers arriving as an array) is replaced with a fresh
// UUID instead of being reflected verbatim.
const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function resolveRequestId(headerValue: unknown): string {
  return typeof headerValue === 'string' && REQUEST_ID_RE.test(headerValue)
    ? headerValue
    : generateRequestId();
}

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  402: 'PAYMENT_REQUIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  410: 'GONE',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMIT_EXCEEDED',
  500: 'INTERNAL_ERROR',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
  504: 'GATEWAY_TIMEOUT',
};

export function defaultErrorCode(status: number, body: Record<string, unknown>): string {
  // validate.ts reports field errors as { error, details: [...] } —
  // that is the same class AppError ValidationError codes already.
  if (status === 400 && Array.isArray(body.details)) return 'VALIDATION_ERROR';
  return STATUS_CODES[status] || `HTTP_${status}`;
}

const JSON_WRAPPED = Symbol.for('burflow.errorShapeWrapped');

/**
 * Additive error-shape normalization: route handlers across the API
 * mostly reply `{ error: string }` with no code/requestId, while the
 * central handler replies `{ error, code, requestId }`. Rather than
 * rewriting ~800 call sites, fill the missing fields at send time.
 * Existing fields are never overwritten, success bodies are untouched,
 * and non-object / non-string-error bodies (health payloads, exports)
 * pass through unchanged. Clients reading `error` see no change;
 * `code` and `requestId` simply become reliably present on errors.
 */
function normalizeErrorJson(req: Request, res: Response): void {
  if ((res as any)[JSON_WRAPPED]) return;
  (res as any)[JSON_WRAPPED] = true;
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (
      res.statusCode >= 400
      && body !== null
      && typeof body === 'object'
      && !Array.isArray(body)
      && typeof (body as Record<string, unknown>).error === 'string'
    ) {
      const record = body as Record<string, unknown>;
      const requestId = (req as any).requestId as string | undefined;
      // Copy rather than mutate: a handler may reuse or freeze its
      // error object, and mutation must never turn a 4xx into a 500.
      const normalized: Record<string, unknown> = { ...record };
      if (typeof normalized.code !== 'string' || normalized.code.length === 0) {
        normalized.code = defaultErrorCode(res.statusCode, record);
      }
      if ((typeof normalized.requestId !== 'string' || normalized.requestId.length === 0) && requestId) {
        normalized.requestId = requestId;
      }
      return originalJson(normalized);
    }
    return originalJson(body);
  }) as Response['json'];
}

/**
 * Path safe for the access log (security146): the invitation accept
 * route carries its bearer token as a path segment
 * (POST /api/team/invitations/accept/:token), so logging req.path
 * verbatim persisted the live token in the application log on every
 * accept attempt — the log-reader replay surface security20 closed
 * for the method, left open in the log line itself. Redact that
 * segment, plus any value following a token/secret segment, so a
 * future credential-in-path route cannot reintroduce the leak.
 * Ordinary ids (tenant/conversation/booking) stay for correlation.
 */
export function redactSensitivePath(path: string): string {
  if (!path || !path.includes('/')) return path;
  const segments = path.split('/');
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1].toLowerCase();
    const prevPrev = i >= 2 ? segments[i - 2].toLowerCase() : '';
    if (prev === 'token' || prev === 'secret'
      || (prev === 'accept' && prevPrev === 'invitations')) {
      if (segments[i]) segments[i] = '[redacted]';
    }
  }
  return segments.join('/');
}

/**
 * Cache fence for credential-bearing responses (security147).
 * Helmet emits no Cache-Control and Express adds only an ETag, so
 * ordinary dashboard JSON reads (leads, conversations, billing,
 * team) and widget-token responses were storable by the browser
 * HTTP cache — tenant PII persisted on disk after logout, and a
 * heuristically caching intermediary could retain a response minted
 * for one tenant's credential. Exports/health already set
 * private/no-store per surface (security31, ops0232); this stamps
 * it once, early, on any request presenting a credential
 * (Authorization, x-api-key, x-widget-token, x-session-id, or the
 * legacy ?token= widget query). Public responses stay cacheable
 * exactly as before, and a handler's own Cache-Control (SSE
 * no-cache, export private/no-store, sitemap public) still wins
 * because handlers run after this and overwrite the header.
 *
 * security148: the public widget token mint is the inverse shape —
 * the request presents no credential, but the GET response carries a
 * freshly minted, origin-bound bearer token, so it was storable by
 * browser/shared caches by default (token persisted in cache storage,
 * one visitor's origin-bound token replayable to another, a cached
 * 404 outliving the tenant). Stamp the mint path too, with the same
 * case/trailing-slash normalization Express routing applies; stamping
 * here also covers the guard's pre-handler 403/404 for the path.
 */
const CREDENTIAL_HEADERS = [
  'authorization', 'x-api-key', 'x-widget-token', 'x-session-id',
] as const;

const TOKEN_MINT_PATH_RE = /^\/api\/widget\/public-token\/?$/i;

export function credentialedNoStore(req: Request, res: Response, next: NextFunction): void {
  const hasCredential = CREDENTIAL_HEADERS.some((name) => {
    const value = req.headers[name];
    return typeof value === 'string' ? value.trim() !== '' : Array.isArray(value) && value.length > 0;
  }) || (typeof req.query?.token === 'string' && req.query.token.trim() !== '');
  const mintsCredential = typeof req.path === 'string' && TOKEN_MINT_PATH_RE.test(req.path);
  if (hasCredential || mintsCredential) res.setHeader('Cache-Control', 'private, no-store');
  next();
}

/**
 * Must be the FIRST middleware: body-parser and rate-limit failures
 * happen before routing, and previously ran before the request-id
 * middleware, so JSON parse errors reported requestId "unknown" and
 * no response ever carried an X-Request-Id header to correlate with.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = resolveRequestId(req.headers['x-request-id']);
  const ctx: RequestContext = {
    requestId,
    ip: req.ip || req.socket?.remoteAddress || 'unknown',
  };
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  normalizeErrorJson(req, res);
  metrics.increment('http.requests');
  runWithContext(ctx, () => next());
}

// ─── 404 / 405 ────────────────────────────────────────────────
// Express' default fallthrough is an HTML error page, which API and
// widget clients cannot parse, and a wrong method on a known path was
// indistinguishable from a missing route (404, no Allow header).

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Match an Express 4 route path pattern against a concrete pathname. */
function routePathMatches(pattern: string, pathname: string): boolean {
  const normalize = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
  const wanted = normalize(pathname);
  const source = normalize(pattern)
    .split('/')
    .map((segment) => {
      if (segment === '*') return '.*';
      if (segment.startsWith(':')) {
        // :id, :id?, :id(\d+) — the capture constraint is ignored; a
        // segment that would fail it still names the same resource,
        // so 405 (not 404) remains the honest answer for other verbs.
        return '[^/]+';
      }
      if (segment.includes(':')) {
        const withoutConstraint = segment.replace(/\([^)]*\)/g, '');
        return escapeRegExp(withoutConstraint).replace(/:[A-Za-z0-9_]+\??/g, '[^/]+');
      }
      return escapeRegExp(segment);
    })
    .join('/');
  try {
    return new RegExp(`^${source}$`, 'i').test(wanted);
  } catch {
    return false;
  }
}

/** Recover a static mount prefix from an Express 4 router layer regexp. */
function mountPrefix(layer: any): string | null {
  const source: string | undefined = layer?.regexp?.source;
  if (!source) return null;
  if (source === '^\\/?(?=\\/|$)' || source === '^\\/?$') return '';
  const match = source.match(/^\^((?:\\\/[A-Za-z0-9._~-]+)+)\\\/\?\(\?=/);
  if (!match) return null; // parameterized mount — cannot resolve safely
  return match[1].replace(/\\\//g, '/');
}

function collectAllowedMethods(stack: any[], pathname: string, allowed: Set<string>): void {
  for (const layer of stack) {
    if (!layer) continue;
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      if (paths.some((p: unknown) => typeof p === 'string' && routePathMatches(p, pathname))) {
        for (const method of Object.keys(layer.route.methods || {})) {
          if (layer.route.methods[method]) allowed.add(method.toUpperCase());
        }
      }
    } else if (layer.name === 'router' && Array.isArray(layer.handle?.stack)) {
      const prefix = mountPrefix(layer);
      if (prefix === null) continue;
      if (prefix === '' || pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        collectAllowedMethods(layer.handle.stack, pathname.slice(prefix.length) || '/', allowed);
      }
    }
  }
}

/**
 * Allowed methods for a pathname from the app's own route table.
 * Uses Express 4 internals defensively: any unexpected shape yields
 * an empty list and the caller falls back to a plain JSON 404.
 */
export function allowedMethodsForPath(app: unknown, pathname: string): string[] {
  const allowed = new Set<string>();
  try {
    const stack = (app as any)?._router?.stack;
    if (Array.isArray(stack)) collectAllowedMethods(stack, pathname, allowed);
  } catch {
    return [];
  }
  if (allowed.has('GET')) allowed.add('HEAD');
  if (allowed.size > 0) allowed.add('OPTIONS');
  const order = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  return [...allowed].sort((a, b) => {
    const ai = order.indexOf(a); const bi = order.indexOf(b);
    return (ai === -1 ? order.length : ai) - (bi === -1 ? order.length : bi) || a.localeCompare(b);
  });
}

export function createNotFoundHandler(app: unknown) {
  return (req: Request, res: Response): void => {
    const allowed = allowedMethodsForPath(app, req.path);
    const method = req.method.toUpperCase();
    // A router.all handler that called next() fell through on
    // purpose; that is a 404, not a method mismatch.
    if (allowed.includes('_ALL')) {
      res.status(404).json({
        error: 'Route not found',
        code: 'NOT_FOUND',
        requestId: (req as any).requestId,
      } as ErrorResponse);
      return;
    }
    if (method === 'OPTIONS' && allowed.length > 0) {
      // CORS preflight is answered earlier; a plain OPTIONS on a
      // known path still deserves the Allow list, not a 404.
      res.setHeader('Allow', allowed.join(', '));
      res.status(204).end();
      return;
    }
    if (allowed.length > 0 && !allowed.includes(method)) {
      res.setHeader('Allow', allowed.join(', '));
      res.status(405).json({
        error: `Method ${method} not allowed for ${req.path}`,
        code: 'METHOD_NOT_ALLOWED',
        requestId: (req as any).requestId,
      } as ErrorResponse);
      return;
    }
    res.status(404).json({
      error: 'Route not found',
      code: 'NOT_FOUND',
      requestId: (req as any).requestId,
    } as ErrorResponse);
  };
}

// ─── Central error handler ────────────────────────────────────
// body-parser failures carry a `type` and an HTTP status; only
// parse/size were mapped before, so e.g. an unsupported charset or a
// malformed URL parameter (URIError, status 400) surfaced as a 500.
const BODY_PARSER_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  'entity.parse.failed': { status: 400, code: 'INVALID_JSON', message: 'Invalid JSON in request body' },
  'entity.too.large': {
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Request body too large. Inline base64 image payloads must be under the allowed limit.',
  },
  'entity.verify.failed': { status: 403, code: 'BODY_VERIFY_FAILED', message: 'Request body verification failed' },
  'charset.unsupported': { status: 415, code: 'UNSUPPORTED_CHARSET', message: 'Unsupported charset in request body' },
  'encoding.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', message: 'Unsupported content encoding' },
  'request.aborted': { status: 400, code: 'REQUEST_ABORTED', message: 'Request aborted' },
  'request.size.invalid': { status: 400, code: 'INVALID_CONTENT_LENGTH', message: 'Invalid content length' },
};

export function errorHandler(err: Error, req: Request, res: Response, next: NextFunction): void {
  const requestId = (req as any).requestId || resolveRequestId(req.headers?.['x-request-id']);
  (req as any).requestId = requestId;

  // A streaming (SSE) handler that throws after headers are sent
  // cannot receive a JSON error body; attempting one throws
  // ERR_HTTP_HEADERS_SENT inside the error handler itself. Delegate
  // to Express' final handler, which closes the connection.
  if (res.headersSent) {
    createContextLogger(log).error({ err, requestId }, 'Error after response headers sent');
    next(err);
    return;
  }
  if (!res.getHeader('X-Request-Id')) res.setHeader('X-Request-Id', requestId);

  if (err instanceof AppError) {
    const status = Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode <= 599
      ? err.statusCode
      : 500;
    res.status(status).json({
      error: status === err.statusCode ? err.message : 'Internal server error',
      code: status === err.statusCode ? err.code : 'INTERNAL_ERROR',
      ...(err.details ? { details: err.details } : {}),
      requestId,
    } as ErrorResponse);
    return;
  }

  const parserError = BODY_PARSER_ERRORS[(err as any).type as string];
  if (parserError) {
    res.status(parserError.status).json({
      error: parserError.message,
      code: parserError.code,
      requestId,
    } as ErrorResponse);
    return;
  }

  // http-errors style 4xx (e.g. Express' malformed-param URIError):
  // honour the status without echoing the internal message.
  const errStatus = (err as any).status ?? (err as any).statusCode;
  if (Number.isInteger(errStatus) && errStatus >= 400 && errStatus <= 499) {
    res.status(errStatus).json({
      error: errStatus === 400 ? 'Malformed request' : 'Request could not be processed',
      code: defaultErrorCode(errStatus, {}),
      requestId,
    } as ErrorResponse);
    return;
  }

  // Unknown errors - log and don't leak details
  createContextLogger(log).error({ err, requestId }, 'Unhandled error');

  res.status(500).json({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
    requestId,
  } as ErrorResponse);
}
