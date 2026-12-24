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

const LOCAL_PART_RE = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/;
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TLD_RE = /^(?:[A-Za-z]{2,}|xn--[A-Za-z0-9-]+)$/i;

/** Strict single-address shape the provider will accept: dot-atom
 *  local part (no leading/trailing/double dots), hostname labels
 *  (no underscores, no hyphen edges), alphabetic/punycode TLD. The
 *  old loose regex passed hello..x@, hello@mail_domain and
 *  hello@mail.example.123, which the provider rejects per-email
 *  while boot/health reported the sender customer-deliverable. */
function isStrictEmailAddress(email: string): boolean {
  if (!email || email.length > 254) return false;
  const at = email.lastIndexOf('@');
  if (at < 1 || at !== email.indexOf('@')) return false;
  const local = email.slice(0, at);
  const labels = email.slice(at + 1).split('.');
  return local.length <= 64 && LOCAL_PART_RE.test(local)
    && labels.length >= 2 && labels.every((l) => DOMAIN_LABEL_RE.test(l))
    && TLD_RE.test(labels[labels.length - 1]);
}

/** Parse ONE mailbox: bare address, or `Display Name <address>` /
 *  `"Quoted, Name" <address>` (the EMAIL_FROM form operators copy
 *  into EMAIL_REPLY_TO). Anything beside the angle address —
 *  trailing junk, a second address, CRLF, an unquoted comma or
 *  semicolon in the display name (address separators) — is
 *  malformed, never partially matched. Returns the bare address. */
export function parseMailbox(value: string | null | undefined): string | undefined {
  // Surrounding whitespace (incl. a pasted trailing newline) is
  // trimmed by both mail stacks before sending; CR/LF INSIDE the
  // trimmed value is header injection / junk and stays malformed.
  const text = String(value || '').trim();
  if (/[\r\n]/.test(text)) return undefined;
  if (!text) return undefined;
  if (isStrictEmailAddress(text)) return text;
  const match = text.match(/^([^<>]*)<([^<>]+)>$/);
  if (!match) return undefined;
  const display = match[1].trim();
  const address = match[2].trim();
  if (!isStrictEmailAddress(address)) return undefined;
  if (!display) return address;
  if (/^"(?:[^"\\]|\\.)*"$/.test(display)) return address;
  if (/[,;:"()[\]<>@\\]/.test(display)) return undefined;
  return address;
}

/** First syntactically valid single address from candidates (each may
 *  be a comma-separated list, e.g. widget notificationEmail, or a
 *  display-name mailbox). Header injection / malformed values are
 *  dropped, never forwarded. */
export function firstValidEmail(
  ...candidates: Array<string | string[] | null | undefined>
): string | undefined {
  for (const candidate of candidates) {
    const values = Array.isArray(candidate) ? candidate : [candidate];
    for (const value of values) {
      // Whole value first: a quoted display name may contain commas.
      const whole = parseMailbox(value);
      if (whole) return whole;
      for (const part of String(value || '').split(',')) {
        const email = parseMailbox(part);
        if (email) return email;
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
  // Exactly one well-formed mailbox: the old any-<addr>-anywhere
  // match called "Name <a@b> extra" / two-address / CRLF values
  // deliverable, so the verification-lockout gate trusted a sender
  // the provider rejects on every send. The resend.dev test is on
  // the address domain (exact or subdomain — neither can be a
  // verified customer domain), not a substring: notresend.dev and
  // resend.dev.example.com are verifiable, and a display name
  // mentioning resend.dev must not condemn a real sender.
  const address = parseMailbox(from);
  if (!address) return false;
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return domain !== 'resend.dev' && !domain.endsWith('.resend.dev');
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
  /** Sender this provider actually sends from, when it has one
   *  (captured at construction). Health proves deliverability from
   *  THIS, not the live env: an EMAIL_FROM edited without a restart
   *  otherwise reads deliverable while sends still use the old
   *  onboarding sender. */
  readonly fromAddress?: string;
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

/** Sender of the installed provider, if it exposes one. */
export function installedEmailFrom(): string | undefined {
  return _instance.fromAddress;
}
