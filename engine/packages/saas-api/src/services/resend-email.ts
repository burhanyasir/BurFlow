import { Resend } from 'resend';
import { EmailPayload, EmailService, sanitizeEmailSubject } from './email';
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
 */
export class ResendEmailProvider implements EmailService {
  private readonly resend: Resend;
  private readonly from: string;

  constructor(apiKey: string) {
    this.resend = new Resend(apiKey);
    this.from = process.env.EMAIL_FROM || DEFAULT_FROM;
  }

  async send(payload: EmailPayload): Promise<boolean> {
    try {
      const { data, error } = await this.resend.emails.send({
        from: this.from,
        to: [payload.to],
        subject: sanitizeEmailSubject(payload.subject),
        text: payload.text,
        html: payload.html,
      });
      if (error) {
        logger.error({ err: error, to: payload.to, subject: payload.subject }, 'Resend email failed');
        return false;
      }
      logger.info({ to: payload.to, subject: payload.subject, id: data?.id }, 'Email sent via Resend');
      return true;
    } catch (err: any) {
      // Never let email delivery bring down the API — but do report it.
      logger.error({ err, to: payload.to, subject: payload.subject }, 'Resend email delivery error');
      return false;
    }
  }
}
