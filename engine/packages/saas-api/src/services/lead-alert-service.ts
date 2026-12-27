import { getEmailService, tryConsumeLeadAlertEmail } from './email';
import { tryConsumeOutboundWebhook } from './outbound-webhook-budget';
import { postWebhookJson } from './safe-webhook';
import { sendWithRetry } from './send-retry';
import type { SafeWebhookOptions } from './safe-webhook';

export interface LeadAlertPayload {
  tenantId: string;
  funnelStage?: string | null;
  timestamp: string;
  contact?: { email?: string; phone?: string | null } | null;
  conversationSummary: string;
  topics: string[];
}

/** Per-tenant alert channel configuration (mirrors LeadNotificationConfig). */
export interface LeadAlertConfig {
  slackWebhookUrl?: string;
  /** Generic HTTPS endpoint that receives the alert payload as JSON. */
  customWebhookUrl?: string;
  /** Comma-separated email recipients. */
  alertEmails?: string;
}

export interface MaybeTriggerOptions {
  /** Tenant alert configuration. When absent, no alert is sent. */
  config?: LeadAlertConfig | null;
  /** Test seam for the SSRF-guarded webhook poster. */
  webhookOpts?: SafeWebhookOptions;
  /** Alert retry waits (tests shorten); attempts = delays + 1. */
  retryDelaysMs?: number[];
}

function buildPayload(
  tenantId: string,
  funnelStage: string | undefined | null,
  contact: { email?: string; phone?: string } | null,
  conversationSummary: string,
  topics: string[]
): LeadAlertPayload {
  return {
    tenantId,
    funnelStage,
    timestamp: new Date().toISOString(),
    contact: contact
      ? { email: contact.email ?? undefined, phone: contact.phone ?? null }
      : null,
    conversationSummary,
    topics,
  };
}

function alertEmailRecipients(config: LeadAlertConfig): string[] {
  return [...new Set(
    (config.alertEmails || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  )];
}

async function dispatchWebhook(url: string, payload: LeadAlertPayload, opts?: SafeWebhookOptions): Promise<void> {
  const response = await postWebhookJson(url, payload, opts);
  if (!response.ok) {
    // Throw (with status) instead of only logging: a swallowed non-ok
    // made a dead webhook look delivered and blocked any retry.
    throw Object.assign(
      new Error(`Lead alert webhook returned ${response.status}`),
      { status: response.status });
  }
}

/** Visitor-supplied fields must not break out of Slack mrkdwn:
 *  unescaped, a summary/contact/topic containing <!channel>,
 *  <url|label> or <@user> would ping the tenant's whole channel or
 *  render a spoofed link. Same escape lead-notifier applies on its
 *  Slack path; kept local so this module stays dependency-light.
 *  Only the Slack text is escaped — custom-webhook JSON and email
 *  carry the raw values as data. */
function escapeSlackMrkdwn(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function dispatchToSlack(webhookUrl: string, payload: LeadAlertPayload, opts?: SafeWebhookOptions): Promise<void> {
  const contactLine = [
    payload.contact?.email && `Email: ${escapeSlackMrkdwn(payload.contact.email)}`,
    payload.contact?.phone && `Phone: ${escapeSlackMrkdwn(payload.contact.phone)}`,
  ].filter(Boolean).join(' · ');
  const text = [
    `*Qualified lead alert* (${escapeSlackMrkdwn(payload.funnelStage || 'unknown stage')})`,
    contactLine,
    escapeSlackMrkdwn(payload.conversationSummary),
    payload.topics.length > 0 ? `Topics: ${payload.topics.map(escapeSlackMrkdwn).join(', ')}` : null,
  ].filter(Boolean).join('\n');
  const response = await postWebhookJson(webhookUrl, { text }, opts);
  if (!response.ok) {
    throw Object.assign(
      new Error(`Slack webhook responded with ${response.status}: ${response.bodyText.slice(0, 200)}`),
      { status: response.status });
  }
}

async function dispatchToEmails(recipients: string[], payload: LeadAlertPayload): Promise<void> {
  const contactLine = [
    payload.contact?.email && `Email: ${payload.contact.email}`,
    payload.contact?.phone && `Phone: ${payload.contact.phone}`,
  ].filter(Boolean).join('\n');
  const text = [
    `A qualified lead was captured (stage: ${payload.funnelStage || 'unknown'}).`,
    contactLine,
    `Summary: ${payload.conversationSummary}`,
    payload.topics.length > 0 ? `Topics: ${payload.topics.join(', ')}` : null,
  ].filter(Boolean).join('\n');
  const sent = await getEmailService().send({
    to: recipients.join(', '),
    subject: `Qualified lead alert: ${payload.conversationSummary.slice(0, 80) || payload.tenantId}`,
    text,
    html: `<pre>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`,
    // Same payload object across retries of this trigger, so the key
    // dedupes retries without suppressing a later alert.
    idempotencyKey: `lead-alert:${payload.tenantId}:${payload.timestamp}`,
  });
  if (!sent) throw new Error('Email provider rejected the lead alert');
}

/**
 * Dispatches a qualified lead alert to every channel the tenant configured —
 * Slack, a custom webhook, and alert emails — with non-blocking fallbacks:
 * a failure on one channel never throws and never blocks the chat pipeline.
 * Each channel retries with bounded backoff in the background
 * (send-retry.ts); this resolves immediately so an awaited caller is
 * never held for the whole backoff window.
 * Without tenant config nothing is sent — there is deliberately no global
 * fallback endpoint, which would receive every tenant's lead PII.
 */
export async function maybeTrigger(
  tenantId: string,
  funnelStage: string | undefined | null,
  contact: { email?: string; phone?: string } | null,
  conversationSummary: string,
  topics: string[],
  options?: MaybeTriggerOptions
): Promise<void> {
  const payload = buildPayload(tenantId, funnelStage, contact, conversationSummary, topics);
  const config = options?.config ?? null;

  if (!config) return;

  // Fire-and-forget with background retries: first attempts start
  // synchronously, retries continue on unref'd timers, and this
  // resolves immediately so no caller waits out the backoff window.
  // sendWithRetry logs every failure (URLs redacted) and the final loss.
  // Flood ceilings (security78): per-target + global slots claimed
  // synchronously; past the ceiling only that channel's POST stops.
  if (config.slackWebhookUrl && tryConsumeOutboundWebhook('direct', config.slackWebhookUrl)) {
    void sendWithRetry('slack', undefined,
      () => dispatchToSlack(config.slackWebhookUrl!, payload, options?.webhookOpts), options);
  }
  if (config.customWebhookUrl && tryConsumeOutboundWebhook('direct', config.customWebhookUrl)) {
    void sendWithRetry('custom_webhook', undefined,
      () => dispatchWebhook(config.customWebhookUrl!, payload, options?.webhookOpts), options);
  }
  // This was the one lead-alert email path outside the security76
  // budget; it joins it (claimed list is mailed exactly).
  const recipients = tryConsumeLeadAlertEmail(alertEmailRecipients(config));
  if (recipients.length > 0) {
    void sendWithRetry('email', undefined,
      () => dispatchToEmails(recipients, payload), options);
  }
}