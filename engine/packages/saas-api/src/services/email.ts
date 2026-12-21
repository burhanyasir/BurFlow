import { createLogger, createContextLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:email');

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /**
   * Provider dedupe key (Resend Idempotency-Key). Set it on sends that
   * may be retried after an ambiguous failure (timeout, 5xx): the retry
   * then cannot double-deliver if the first attempt actually landed.
   * Must be unique per logical message — reusing one key for a later,
   * different message would suppress that message inside the provider's
   * dedupe window.
   */
  idempotencyKey?: string;
  /**
   * Where a human reply should land. Visitor-facing mail (booking,
   * reminder, follow-up) sets this to the tenant's own inbox and
   * owner alerts set it to the visitor's address; without it replies
   * went to the global BurFlow sender and the tenant never saw them
   * (including "reply STOP" opt-outs no one recorded). Providers fall
   * back to EMAIL_REPLY_TO env when a payload carries none.
   */
  replyTo?: string;
}

const REPLY_TO_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** First syntactically valid single address from candidates (each may
 *  be a comma-separated list, e.g. widget notificationEmail). Header
 *  injection / malformed values are dropped, never forwarded. */
export function firstValidEmail(
  ...candidates: Array<string | string[] | null | undefined>
): string | undefined {
  for (const candidate of candidates) {
    const values = Array.isArray(candidate) ? candidate : [candidate];
    for (const value of values) {
      for (const part of String(value || '').split(',')) {
        const email = part.trim();
        if (REPLY_TO_RE.test(email)) return email;
      }
    }
  }
  return undefined;
}

/** Reply-To resolution: explicit per-tenant/per-message candidates
 *  first, then the operator-wide EMAIL_REPLY_TO env. Undefined means
 *  no honest reply path exists — templates must not invite replies. */
export function resolveReplyTo(
  ...candidates: Array<string | string[] | null | undefined>
): string | undefined {
  return firstValidEmail(...candidates, process.env.EMAIL_REPLY_TO);
}

/**
 * Can the configured sender deliver to arbitrary customers? Resend's
 * onboarding sender (onboarding@resend.dev) only delivers to the
 * Resend account owner, and an unset/malformed EMAIL_FROM falls back
 * to it — so key-configured is NOT customer-deliverable. A non-
 * resend.dev sender still needs its domain verified in Resend
 * (SPF/DKIM, an ops step); this only rules out the known-undeliverable
 * shapes so boot/health can say so instead of failing per-email.
 */
export function isCustomerDeliverableSender(
  from: string | null | undefined = process.env.EMAIL_FROM,
): boolean {
  const value = String(from || '').trim();
  if (!value || /resend\.dev/i.test(value)) return false;
  const match = value.match(/<([^<>]+)>/) || value.match(/^(\S+@\S+)$/);
  return !!match && REPLY_TO_RE.test(match[1].trim());
}

/**
 * Hard bound on one provider send. The Resend SDK call had no timeout:
 * a hung connection stalled the serialised reminder chain for every
 * tenant and left staff booking requests hanging. 10s matches the
 * MailerService Resend transport's AbortSignal.timeout(10000).
 */
export const EMAIL_SEND_TIMEOUT_MS = 10_000;

export class EmailSendTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Email send timed out after ${timeoutMs}ms`);
    this.name = 'EmailSendTimeoutError';
  }
}

/**
 * Race a send against the timeout. The losing promise keeps running in
 * the background (the SDK exposes no AbortSignal), so callers that
 * retry must pass an idempotencyKey; its late rejection is swallowed
 * here so it can never become an unhandled rejection.
 */
export async function withSendTimeout<T>(
  send: () => Promise<T>,
  timeoutMs: number = EMAIL_SEND_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const attempt = Promise.resolve().then(send);
  attempt.catch(() => { /* late failure after a timeout: already reported */ });
  try {
    return await Promise.race([
      attempt,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new EmailSendTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface EmailService {
  /**
   * Resolves true only when the provider accepted the message, false when
   * delivery failed. Callers must not claim an email was sent on false —
   * a silently swallowed provider error previously left users waiting for
   * verification/reset mail that never left the building.
   */
  send(payload: EmailPayload): Promise<boolean>;
}

/**
 * Per-recipient cooldown for auth email (forgot-password / resend
 * verification). The per-IP rate limit alone lets rotating IPs bomb a
 * victim's inbox and repeatedly rotate their token so their own link
 * never works. Tokens carry no issued-at column, but issued-at is
 * expiry minus the token TTL, which is all the cooldown needs — no
 * schema change.
 */
export const EMAIL_RESEND_COOLDOWN_MS = 120_000;

export function tokenIssuedWithinCooldown(
  expiryIso: string | null | undefined,
  ttlMs: number,
  cooldownMs: number = EMAIL_RESEND_COOLDOWN_MS,
  nowMs: number = Date.now(),
): boolean {
  if (!expiryIso) return false;
  const expiryMs = new Date(expiryIso).getTime();
  if (Number.isNaN(expiryMs)) return false;
  const issuedMs = expiryMs - ttlMs;
  return issuedMs <= nowMs && nowMs - issuedMs < cooldownMs;
}

export function sanitizeEmailSubject(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Mask an address for logs: first char + domain only (PII minimisation). */
export function maskEmailForLog(value: string): string {
  const at = typeof value === 'string' ? value.indexOf('@') : -1;
  if (at < 1) return '***';
  return `${value[0]}***@${value.slice(at + 1)}`;
}

export class ConsoleEmailProvider implements EmailService {
  async send(payload: EmailPayload): Promise<boolean> {
    // Never log email bodies: auth emails carry live reset/verification
    // links. Recipient/subject are PII too (lead alerts carry names and
    // phone numbers in the subject) — mask/length only, every environment.
    console.log('=== Email Service (console provider, body not logged) ===');
    console.log(`To: ${maskEmailForLog(payload.to)}`);
    if (payload.replyTo) console.log(`Reply-To: ${maskEmailForLog(payload.replyTo)}`);
    console.log(`Subject: ${payload.subject.length} chars (redacted)`);
    console.log(`Body: ${payload.text.length} chars (redacted)`);
    console.log('=== End Email ===');
    return true;
  }
}

let _instance: EmailService = new ConsoleEmailProvider();
let _wrapped: EmailService | null = null;

export function setEmailProvider(provider: EmailService): void {
  _instance = provider;
  _wrapped = null;
}

/**
 * The installed provider, with every send time-boxed. Wrapping here —
 * instead of at each of the dozen call sites — means auth mail, staff
 * booking notifications, reminders and lead alerts all inherit the
 * bound, including future callers. A timeout or provider throw resolves
 * false per the EmailService contract (callers already report false
 * honestly); it never throws into a request handler.
 */
export function getEmailService(): EmailService {
  if (!_wrapped) {
    const provider = _instance;
    _wrapped = {
      async send(payload: EmailPayload): Promise<boolean> {
        try {
          return await withSendTimeout(() => provider.send(payload));
        } catch (err) {
          createContextLogger(logger).error(
            { err, to: maskEmailForLog(payload.to) },
            'Email send failed or timed out');
          return false;
        }
      },
    };
  }
  return _wrapped;
}

/**
 * True only when a real provider is installed. The console provider
 * resolves true without delivering anything, so scheduled senders
 * (booking reminders) must gate on this and skip honestly instead of
 * recording a reminder as "sent" that never left the building.
 */
export function isEmailConfigured(): boolean {
  return !(_instance instanceof ConsoleEmailProvider);
}
