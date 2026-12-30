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
// Domains that can NEVER be a verified Resend sending domain:
// RFC 2606/6761 reserved names (example.com/org/net, example.co.uk,
// *.example / *.invalid / *.test / *.localhost / *.local /
// *.internal) and platform subdomains where the operator has no DNS
// control to add SPF/DKIM records (*.onrender.com, *.vercel.app,
// *.netlify.app, *.herokuapp.com, *.github.io, *.pages.dev).
// A sender on one of these — e.g. the hello@mail.example.com copied
// from docs/tests, or the app's own onrender/vercel host — read
// customerDeliverableSender=true and passed the verification-
// lockout gate, while Resend rejects every send (domain not
// verified, and it never can be). Suffix match on label boundaries
// only: notexample.com and example.com.burflow.co stay verifiable.
const NEVER_VERIFIABLE_SUFFIXES = [
  'resend.dev', 'example.com', 'example.org', 'example.net',
  'example.co.uk', 'example', 'invalid', 'test', 'localhost',
  'local', 'internal', 'onrender.com', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'github.io', 'pages.dev',
];

export function isCustomerDeliverableSender(
  from: string | null | undefined = process.env.EMAIL_FROM,
): boolean {
  // Exactly one well-formed mailbox: the old any-<addr>-anywhere
  // match called "Name <a@b> extra" / two-address / CRLF values
  // deliverable, so the verification-lockout gate trusted a sender
  // the provider rejects on every send. The domain test is on the
  // address domain (exact or subdomain), not a substring, and a
  // display name mentioning a blocked domain must not condemn a
  // real sender.
  const address = parseMailbox(from);
  if (!address) return false;
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return !NEVER_VERIFIABLE_SUFFIXES.some(
    (suffix) => domain === suffix || domain.endsWith(`.${suffix}`),
  );
}

const PLACEHOLDER_MAIL_KEY_MARKERS = [
  'changeme', 'change-me', 'change_me', 'placeholder',
  'your-', 'your_', 'replace-me', 'replace_me', 'example-secret',
  'do-not-use-in-production',
];

/**
 * A mail key that is only a placeholder (the re_xxxx… shape from
 * .env.example, changeme, your-…) installs a provider and read
 * emailProviderConfigured=true in health + green in preflight,
 * while every send fails provider auth. Shape-only: a real key
 * that was revoked/rotated still cannot be proven from code —
 * that proof is a delivered test mail.
 */
export function isPlaceholderMailKey(value: string | null | undefined): boolean {
  const key = String(value || '').trim();
  if (!key) return false;
  const lower = key.toLowerCase();
  return PLACEHOLDER_MAIL_KEY_MARKERS.some((m) => lower.includes(m))
    || /x{4,}/.test(lower)
    || /^(.)\1+$/.test(key);
}

/**
 * A mail key that cannot be a usable Resend key whatever its value:
 * a SendGrid-shaped key (SG.…) — the legacy SENDGRID_API_KEY alias
 * invites pasting a real SendGrid key, but boot uses its value AS
 * the Resend key — a wrapped paste with internal whitespace, or a
 * value copied with its .env quotes. All three installed a provider
 * and read emailProviderConfigured=true with green preflight while
 * every send fails provider auth, and passed the verification-
 * lockout gate. Shape-only, like the placeholder check: a real
 * Resend key contains no whitespace or quotes and is not SG.-shaped.
 */
export function isMalformedMailKey(value: string | null | undefined): boolean {
  const key = String(value || '').trim();
  if (!key) return false;
  // Known other-provider prefixes (gsk_ Groq, sk- OpenAI/Anthropic/
  // OpenRouter, xai-, AIza/AQ. Gemini, SG. SendGrid): copied from
  // the wrong dashboard row, can never authenticate to Resend, yet
  // read emailProviderConfigured/customerDeliverableSender=true and
  // passed the verification-lockout gate (ops 2232). Unknown-shape
  // values still pass — code cannot prove them wrong.
  return /\s/.test(key) || /^["']/.test(key)
    || /^(?:SG\.|gsk_|sk-|xai-|AIza|AQ\.)/.test(key);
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

/**
 * In-flight claim for auth email sends (security61). The cooldown
 * above reads the persisted token, but the new token is only
 * persisted after the provider accepts the email (a failed send must
 * keep the old link valid) — so while one send is in flight, parallel
 * requests all pass the cooldown check and each sends: a rotating-IP
 * burst bombs the inbox despite the per-recipient cooldown. Claim
 * the per-user slot synchronously before sending; release it once
 * the token is persisted (the cooldown then takes over) or the send
 * has failed (a retry stays possible). A claim older than the
 * cooldown is treated as abandoned (hung provider) so a stuck send
 * can never lock the user out of auth email. In-process, like the
 * other rate limiters; single-instance deployment.
 */
const authEmailSendClaims = new Map<string, number>();

export function tryClaimAuthEmailSend(key: string, nowMs: number = Date.now()): boolean {
  const claimedAt = authEmailSendClaims.get(key);
  if (claimedAt !== undefined && nowMs - claimedAt < EMAIL_RESEND_COOLDOWN_MS) {
    return false;
  }
  authEmailSendClaims.set(key, nowMs);
  return true;
}

export function releaseAuthEmailSend(key: string): void {
  authEmailSendClaims.delete(key);
}

/**
 * Shared global ceiling for auth-email resends (security73). The
 * per-IP mount limiters and the per-recipient cooldown bound one IP
 * and one inbox, but rotating IPs against many distinct registered
 * recipients sent unbounded forgot-password / resend-verification
 * mail — provider quota and sender-reputation burn, one
 * token-rotating mail per victim. Signup verification mail is
 * already bounded by the account-creation ceiling (security71/72),
 * so this budget covers only the resend channels, shared across
 * all of them so alternating forgot/resend cannot double it.
 * Claimed synchronously only when a real send is about to happen:
 * nonexistent/verified addresses and cooldown hits consume nothing,
 * so junk cannot burn the budget and lock out real users. A claimed
 * slot is not refunded on provider failure — the attempt already
 * cost quota, and refunding would reopen the flood. In-process,
 * like the other rate limiters; single-instance deployment.
 */
export const AUTH_EMAIL_GLOBAL_MAX_PER_WINDOW = 120;
export const AUTH_EMAIL_GLOBAL_WINDOW_MS = 900_000;
const authEmailGlobalSentAt: number[] = [];

export function tryConsumeAuthEmailGlobal(nowMs: number = Date.now()): boolean {
  const cutoff = nowMs - AUTH_EMAIL_GLOBAL_WINDOW_MS;
  while (authEmailGlobalSentAt.length > 0 && authEmailGlobalSentAt[0] <= cutoff) {
    authEmailGlobalSentAt.shift();
  }
  if (authEmailGlobalSentAt.length >= AUTH_EMAIL_GLOBAL_MAX_PER_WINDOW) return false;
  authEmailGlobalSentAt.push(nowMs);
  return true;
}

/**
 * Shared global ceiling for team-invite email (security74). The
 * per-recipient (5/hour) and per-tenant (30/hour) buckets
 * (security43) bound one inbox and one workspace, but workspaces
 * are mintable at the account-creation ceiling (120/15min,
 * security71/72), each with a fresh 30/hour tenant bucket — so
 * distinct-recipient invite mail was unbounded in aggregate:
 * provider quota and sender-reputation burn, arbitrary-address
 * spam from BurFlow's domain. Separate budget from auth email so
 * an invite flood cannot lock out password resets (or vice versa).
 * Claimed synchronously only when a real invite email is about to
 * be sent: invalid/duplicate/plan-refused invites consume nothing,
 * so junk cannot burn the budget. A claimed slot is not refunded
 * on provider failure — the attempt already cost quota. When the
 * ceiling is hit the invitation is still created and its token
 * returned once (emailSent:false), so a legit admin shares the
 * accept link manually; only the email stops. In-process, like
 * the other rate limiters; single-instance deployment.
 */
export const INVITE_EMAIL_GLOBAL_MAX_PER_WINDOW = 120;
export const INVITE_EMAIL_GLOBAL_WINDOW_MS = 900_000;
const inviteEmailGlobalSentAt: number[] = [];

export function tryConsumeInviteEmailGlobal(nowMs: number = Date.now()): boolean {
  const cutoff = nowMs - INVITE_EMAIL_GLOBAL_WINDOW_MS;
  while (inviteEmailGlobalSentAt.length > 0 && inviteEmailGlobalSentAt[0] <= cutoff) {
    inviteEmailGlobalSentAt.shift();
  }
  if (inviteEmailGlobalSentAt.length >= INVITE_EMAIL_GLOBAL_MAX_PER_WINDOW) return false;
  inviteEmailGlobalSentAt.push(nowMs);
  return true;
}

/**
 * Flood ceilings for lead-alert email (security76). Lead alerts mail
 * the tenant-configured notificationEmail + alertEmails (up to 20) on
 * every captured lead/handoff, and unlike auth (security61/73),
 * invite (security43/74) and demo-visitor (security62/75) mail this
 * channel had NO bound at all — no per-recipient, per-tenant or
 * global ceiling. Workspaces are mintable at the account-creation
 * ceiling (120/15min, security71/72); pointing a minted tenant's
 * alert recipients at victim inboxes and generating leads on its own
 * widget (distinct fake visitors, rotating IPs; the handoff
 * trigger's 30/min per-tenant budget, security63, multiplies per
 * minted tenant) sent unbounded mail to arbitrary addresses from
 * BurFlow's domain: victim inbox flood, provider quota and
 * sender-reputation burn.
 *
 * Two layers, claimed synchronously together or not at all:
 * per-recipient 30/hour (a legit owner still gets a busy hour of
 * alerts; the lead itself is always captured and visible in the
 * dashboard, and Slack/webhook dispatch is unaffected) and a global
 * 240 recipient-sends/15min counted per recipient (a 21-address
 * alert list costs 21, matching provider quota), separate from the
 * auth/invite budgets so neither flood locks out the other. Only
 * recipients under their per-recipient cap are eligible; if the
 * global budget cannot cover the eligible list whole, nothing is
 * claimed (no per-recipient burn, no arbitrary subset mailed) so a
 * later smaller alert can still fit. Claimed slots are not refunded
 * on provider failure — the attempt already cost quota, and the
 * dispatch retry layer dedupes via idempotency keys. In-process,
 * like the other rate limiters; single-instance deployment.
 */
export const LEAD_ALERT_EMAIL_GLOBAL_MAX_PER_WINDOW = 240;
export const LEAD_ALERT_EMAIL_GLOBAL_WINDOW_MS = 900_000;
export const LEAD_ALERT_EMAIL_PER_RECIPIENT_MAX_PER_HOUR = 30;
export const LEAD_ALERT_EMAIL_PER_RECIPIENT_WINDOW_MS = 3_600_000;
const leadAlertGlobalSentAt: number[] = [];
const leadAlertRecipientSentAt = new Map<string, number[]>();

function pruneSentAt(sentAt: number[], cutoff: number): void {
  while (sentAt.length > 0 && sentAt[0] <= cutoff) sentAt.shift();
}

/** Returns the recipients this alert may mail (possibly empty),
 *  claiming their per-recipient and global slots. Callers mail
 *  exactly the returned list. */
export function tryConsumeLeadAlertEmail(
  recipients: string[],
  nowMs: number = Date.now(),
): string[] {
  pruneSentAt(leadAlertGlobalSentAt, nowMs - LEAD_ALERT_EMAIL_GLOBAL_WINDOW_MS);
  const recipientCutoff = nowMs - LEAD_ALERT_EMAIL_PER_RECIPIENT_WINDOW_MS;
  const seen = new Set<string>();
  const eligible: string[] = [];
  for (const recipient of recipients) {
    const key = recipient.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const sentAt = leadAlertRecipientSentAt.get(key);
    if (sentAt) {
      pruneSentAt(sentAt, recipientCutoff);
      if (sentAt.length === 0) leadAlertRecipientSentAt.delete(key);
      else if (sentAt.length >= LEAD_ALERT_EMAIL_PER_RECIPIENT_MAX_PER_HOUR) continue;
    }
    eligible.push(recipient);
  }
  if (eligible.length === 0) return [];
  if (leadAlertGlobalSentAt.length + eligible.length
    > LEAD_ALERT_EMAIL_GLOBAL_MAX_PER_WINDOW) {
    return [];
  }
  for (const recipient of eligible) {
    const key = recipient.trim().toLowerCase();
    const sentAt = leadAlertRecipientSentAt.get(key) || [];
    sentAt.push(nowMs);
    leadAlertRecipientSentAt.set(key, sentAt);
    leadAlertGlobalSentAt.push(nowMs);
  }
  // Opportunistic sweep so distinct-recipient churn cannot grow the
  // map without bound between claims (claims themselves are already
  // bounded by the global ceiling).
  if (leadAlertRecipientSentAt.size > 4096) {
    for (const [key, sentAt] of leadAlertRecipientSentAt) {
      pruneSentAt(sentAt, recipientCutoff);
      if (sentAt.length === 0) leadAlertRecipientSentAt.delete(key);
    }
  }
  return eligible;
}

/**
 * Flood ceilings for booking-decision visitor email (security76).
 * Staff confirm/decline/cancel/reschedule (and decline-reason churn)
 * emails the booking's visitor-supplied address on every decision
 * flip, bounded only by the global per-IP limiter — so a tenant
 * owner naming a victim as the booking email and flip-flopping
 * confirmed<->requested from rotating IPs sent unbounded mail from
 * BurFlow's domain. Per-recipient 10/hour (a legit visitor's
 * confirm + reschedule + decline sequence is far below this) plus a
 * global 120/15min across distinct recipients, separate from the
 * lead-alert/auth/invite budgets so no flood locks out another
 * channel, claimed synchronously both-or-neither only when a real
 * send is about to happen. Past the ceiling the booking decision
 * still persists; only the visitor email stops and the outcome is
 * recorded honestly as rate_limited. In-process, like the other
 * rate limiters; single-instance deployment.
 */
export const BOOKING_VISITOR_EMAIL_GLOBAL_MAX_PER_WINDOW = 120;
export const BOOKING_VISITOR_EMAIL_GLOBAL_WINDOW_MS = 900_000;
export const BOOKING_VISITOR_EMAIL_PER_RECIPIENT_MAX_PER_HOUR = 10;
export const BOOKING_VISITOR_EMAIL_PER_RECIPIENT_WINDOW_MS = 3_600_000;
const bookingVisitorGlobalSentAt: number[] = [];
const bookingVisitorRecipientSentAt = new Map<string, number[]>();

export function tryConsumeBookingVisitorEmail(
  recipient: string,
  nowMs: number = Date.now(),
): boolean {
  const key = String(recipient || '').trim().toLowerCase();
  if (!key) return false;
  pruneSentAt(bookingVisitorGlobalSentAt, nowMs - BOOKING_VISITOR_EMAIL_GLOBAL_WINDOW_MS);
  const recipientCutoff = nowMs - BOOKING_VISITOR_EMAIL_PER_RECIPIENT_WINDOW_MS;
  const sentAt = bookingVisitorRecipientSentAt.get(key);
  if (sentAt) {
    pruneSentAt(sentAt, recipientCutoff);
    if (sentAt.length === 0) bookingVisitorRecipientSentAt.delete(key);
    else if (sentAt.length >= BOOKING_VISITOR_EMAIL_PER_RECIPIENT_MAX_PER_HOUR) return false;
  }
  if (bookingVisitorGlobalSentAt.length >= BOOKING_VISITOR_EMAIL_GLOBAL_MAX_PER_WINDOW) {
    return false;
  }
  const next = bookingVisitorRecipientSentAt.get(key) || [];
  next.push(nowMs);
  bookingVisitorRecipientSentAt.set(key, next);
  bookingVisitorGlobalSentAt.push(nowMs);
  if (bookingVisitorRecipientSentAt.size > 4096) {
    for (const [k, v] of bookingVisitorRecipientSentAt) {
      pruneSentAt(v, recipientCutoff);
      if (v.length === 0) bookingVisitorRecipientSentAt.delete(k);
    }
  }
  return true;
}

/**
 * Flood ceilings for the remaining mail channels (security77):
 * booking-reminder dispatch, copilot follow-up approve sends, and
 * ROI report sends. security73-76 capped auth/invite/demo-visitor/
 * lead-alert/booking-decision mail; these three were left out.
 *
 * Reminders mail the visitor-supplied booking address, and
 * confirm/reschedule rebuilds the reminder queue fresh — a tenant
 * owner naming a victim and churning the slot re-queues a due
 * reminder every churn (the decision email on the same churn is
 * capped, the reminder was not). Follow-up approves mail each
 * lead's address; one lead is cooldown/maxTouches-bounded, but N
 * leads naming one victim approved in a loop was N emails. ROI
 * reports mail up to 10 admin-chosen recipients per run; manual
 * runs are per-tenant capped (security60) and scheduled runs
 * cadence-gated, but minted tenants (120/15min account ceiling)
 * multiplied both without any per-recipient or global bound.
 *
 * Separate budgets per channel so no flood locks out another,
 * claimed synchronously both-or-neither only when a real send is
 * about to happen; claimed slots are not refunded on provider
 * failure. Past a ceiling only the email stops: reminders stay
 * queued inside their grace window, follow-up drafts stay queued,
 * the ROI run records its failure honestly. In-process, like the
 * other rate limiters; single-instance deployment.
 */
export interface EmailBudgetClaim {
  ok: boolean;
  /** On a rate-limit refusal: exact seconds until enough sliding-
   *  window entries expire to admit this claim (ops0253 — the
   *  follow-up/ROI 429s carried a code but no wait, unlike every
   *  other 429). Absent when waiting cannot help (empty recipient). */
  retryAfterSeconds?: number;
}

function makeRecipientEmailBudget(
  perRecipientMaxPerHour: number,
  globalMaxPerWindow: number,
  globalWindowMs: number,
) {
  const globalSentAt: number[] = [];
  const recipientSentAt = new Map<string, number[]>();
  const perRecipientWindowMs = 3_600_000;
  const sweep = (recipientCutoff: number) => {
    if (recipientSentAt.size <= 4096) return;
    for (const [k, v] of recipientSentAt) {
      pruneSentAt(v, recipientCutoff);
      if (v.length === 0) recipientSentAt.delete(k);
    }
  };
  // Seconds until `sentAt` shrinks to `max - needed` entries, i.e.
  // until the (length - (max - needed))-th oldest entry leaves the
  // window (prune drops entries <= now - window, so an entry sent
  // at T frees its slot at T + window). 0 when already admissible.
  const waitSeconds = (
    sentAt: number[], max: number, needed: number, windowMs: number, nowMs: number,
  ): number => {
    const excess = sentAt.length + needed - max;
    if (excess <= 0) return 0;
    const freesAt = sentAt[excess - 1] + windowMs;
    return Math.max(1, Math.ceil((freesAt - nowMs) / 1000));
  };
  const claim = (recipient: string, nowMs: number = Date.now()): EmailBudgetClaim => {
    const key = String(recipient || '').trim().toLowerCase();
    if (!key) return { ok: false };
    pruneSentAt(globalSentAt, nowMs - globalWindowMs);
    const recipientCutoff = nowMs - perRecipientWindowMs;
    const sentAt = recipientSentAt.get(key);
    let recipientWait = 0;
    if (sentAt) {
      pruneSentAt(sentAt, recipientCutoff);
      if (sentAt.length === 0) recipientSentAt.delete(key);
      else recipientWait = waitSeconds(sentAt, perRecipientMaxPerHour, 1, perRecipientWindowMs, nowMs);
    }
    const globalWait = waitSeconds(globalSentAt, globalMaxPerWindow, 1, globalWindowMs, nowMs);
    const retryAfterSeconds = Math.max(recipientWait, globalWait);
    if (retryAfterSeconds > 0) return { ok: false, retryAfterSeconds };
    const next = recipientSentAt.get(key) || [];
    next.push(nowMs);
    recipientSentAt.set(key, next);
    globalSentAt.push(nowMs);
    sweep(recipientCutoff);
    return { ok: true };
  };
  const claimList = (recipients: string[], nowMs: number = Date.now()): EmailBudgetClaim => {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const recipient of recipients) {
      const key = String(recipient || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
    if (!keys.length) return { ok: false };
    pruneSentAt(globalSentAt, nowMs - globalWindowMs);
    const recipientCutoff = nowMs - perRecipientWindowMs;
    let retryAfterSeconds = waitSeconds(
      globalSentAt, globalMaxPerWindow, keys.length, globalWindowMs, nowMs);
    for (const key of keys) {
      const sentAt = recipientSentAt.get(key);
      if (!sentAt) continue;
      pruneSentAt(sentAt, recipientCutoff);
      if (sentAt.length === 0) recipientSentAt.delete(key);
      else {
        retryAfterSeconds = Math.max(retryAfterSeconds,
          waitSeconds(sentAt, perRecipientMaxPerHour, 1, perRecipientWindowMs, nowMs));
      }
    }
    if (retryAfterSeconds > 0) return { ok: false, retryAfterSeconds };
    for (const key of keys) {
      const sentAt = recipientSentAt.get(key) || [];
      sentAt.push(nowMs);
      recipientSentAt.set(key, sentAt);
      globalSentAt.push(nowMs);
    }
    sweep(recipientCutoff);
    return { ok: true };
  };
  return {
    /** Single-recipient claim (reminder / follow-up). */
    claim,
    tryConsume(recipient: string, nowMs: number = Date.now()): boolean {
      return claim(recipient, nowMs).ok;
    },
    /** All-or-nothing list claim (ROI report): if any recipient is
     *  over their cap or the global budget cannot cover the whole
     *  list, nothing is claimed and no subset is mailed. */
    claimList,
    tryConsumeList(recipients: string[], nowMs: number = Date.now()): boolean {
      return claimList(recipients, nowMs).ok;
    },
  };
}

// A legit visitor gets 2 reminders per booking; 20/hour covers a
// family/group day while stopping slot-churn floods. Global is
// higher than booking-decision: reminders are time-critical and a
// busy clinic legitimately sends many in a quarter hour.
export const REMINDER_EMAIL_PER_RECIPIENT_MAX_PER_HOUR = 20;
export const REMINDER_EMAIL_GLOBAL_MAX_PER_WINDOW = 240;
export const REMINDER_EMAIL_GLOBAL_WINDOW_MS = 900_000;
const reminderEmailBudget = makeRecipientEmailBudget(
  REMINDER_EMAIL_PER_RECIPIENT_MAX_PER_HOUR,
  REMINDER_EMAIL_GLOBAL_MAX_PER_WINDOW,
  REMINDER_EMAIL_GLOBAL_WINDOW_MS,
);
export function tryConsumeReminderEmail(
  recipient: string,
  nowMs: number = Date.now(),
): boolean {
  return reminderEmailBudget.tryConsume(recipient, nowMs);
}

// Follow-ups are admin-approved marketing touches; a legit lead
// sees one touch per cooldown period, so 10/hour to one inbox is
// already far past legitimate.
export const FOLLOWUP_EMAIL_PER_RECIPIENT_MAX_PER_HOUR = 10;
export const FOLLOWUP_EMAIL_GLOBAL_MAX_PER_WINDOW = 120;
export const FOLLOWUP_EMAIL_GLOBAL_WINDOW_MS = 900_000;
const followupEmailBudget = makeRecipientEmailBudget(
  FOLLOWUP_EMAIL_PER_RECIPIENT_MAX_PER_HOUR,
  FOLLOWUP_EMAIL_GLOBAL_MAX_PER_WINDOW,
  FOLLOWUP_EMAIL_GLOBAL_WINDOW_MS,
);
export function tryConsumeFollowupEmail(
  recipient: string,
  nowMs: number = Date.now(),
): boolean {
  return followupEmailBudget.tryConsume(recipient, nowMs);
}
export function claimFollowupEmail(
  recipient: string,
  nowMs: number = Date.now(),
): EmailBudgetClaim {
  return followupEmailBudget.claim(recipient, nowMs);
}

// ROI: manual runs already cap at 10/hour/tenant (security60); a
// legit owner listed on a few workspaces stays under 20/hour to
// one inbox, minted-tenant floods do not.
export const ROI_EMAIL_PER_RECIPIENT_MAX_PER_HOUR = 20;
export const ROI_EMAIL_GLOBAL_MAX_PER_WINDOW = 240;
export const ROI_EMAIL_GLOBAL_WINDOW_MS = 900_000;
const roiEmailBudget = makeRecipientEmailBudget(
  ROI_EMAIL_PER_RECIPIENT_MAX_PER_HOUR,
  ROI_EMAIL_GLOBAL_MAX_PER_WINDOW,
  ROI_EMAIL_GLOBAL_WINDOW_MS,
);
export function tryConsumeRoiEmail(
  recipients: string[],
  nowMs: number = Date.now(),
): boolean {
  return roiEmailBudget.tryConsumeList(recipients, nowMs);
}
export function claimRoiEmail(
  recipients: string[],
  nowMs: number = Date.now(),
): EmailBudgetClaim {
  return roiEmailBudget.claimList(recipients, nowMs);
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
