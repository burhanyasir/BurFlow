import { Resend } from 'resend';
import { EmailPayload, EmailService, maskEmailForLog, resolveReplyTo, sanitizeEmailSubject } from './email';
import { createLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:resend-email');

const DEFAULT_FROM = 'BurFlow <onboarding@resend.dev>';

/**
 * Resend email provider.
 *
 * API key precedence: RESEND_API_KEY, then SENDGRID_API_KEY (legacy fallback
 * so existing deployments keep working — the value is used as the Resend key).
 * The sender address comes from EMAIL_FROM, defaulting to the BurFlow
 * onboarding address on resend.dev.
 *
 * Delivery failures are logged at error level and reported as `false`
 * (never thrown), so a mail outage cannot take down the API process but
 * callers can still tell the user the truth instead of claiming "sent".
 * payload.idempotencyKey is forwarded so a retry after an ambiguous
 * timeout cannot double-deliver.
 */
/** Hard cap on one provider call. Without it a hung Resend request
 *  stalls the serialised reminder chain for every tenant and leaves
 *  staff PATCH requests hanging in the notification await. */
export const RESEND_SEND_TIMEOUT_MS = 10_000;

export class ResendEmailProvider implements EmailService {
  private readonly resend: Resend;
  private readonly from: string;
  readonly fromAddress: string;
  private readonly timeoutMs: number;

  constructor(apiKey: string, timeoutMs: number = RESEND_SEND_TIMEOUT_MS) {
    this.resend = new Resend(apiKey);
    // Trim: a pasted env value with surrounding whitespace/newline is
    // rejected by the provider per-email while boot checks (which trim)
    // report the sender as deliverable.
    this.from = (process.env.EMAIL_FROM || '').trim() || DEFAULT_FROM;
    this.fromAddress = this.from;
    this.timeoutMs = timeoutMs;
  }

  async send(payload: EmailPayload): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      // The Resend SDK takes no AbortSignal, so this is a race: the
      // caller unblocks at the cap and records an honest failure.
      // The underlying request may still complete afterwards; the
      // outcome recorded is "failed" (never a claimed send), and
      // reminder/booking writes are guarded merges, so a late
      // delivery cannot resurrect stale state. Retried sends carry
      // the payload idempotency key, so that late completion plus a
      // retry still delivers once.
      const { data, error } = await Promise.race([
        this.resend.emails.send({
          from: this.from,
          // Per-tenant/per-message Reply-To, else EMAIL_REPLY_TO env;
          // omitted entirely when neither exists (no fake reply path).
          ...(resolveReplyTo(payload.replyTo) ? { replyTo: resolveReplyTo(payload.replyTo) } : {}),
          to: [payload.to],
          subject: sanitizeEmailSubject(payload.subject),
          text: payload.text,
          html: payload.html,
        }, payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : undefined),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Resend send timed out after ${this.timeoutMs}ms`)),
            this.timeoutMs);
          if (timer.unref) timer.unref();
        }),
      ]);
      if (error) {
        logger.error({ err: error, to: maskEmailForLog(payload.to), subjectChars: payload.subject.length }, 'Resend email failed');
        return false;
      }
      logger.info({ to: maskEmailForLog(payload.to), subjectChars: payload.subject.length, id: data?.id }, 'Email sent via Resend');
      return true;
    } catch (err: any) {
      // Never let email delivery bring down the API — but do report it.
      logger.error({ err, to: maskEmailForLog(payload.to), subjectChars: payload.subject.length }, 'Resend email delivery error');
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
