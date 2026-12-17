import { getEmailService } from './email';
import { postWebhookJson } from './safe-webhook';
import type { SafeWebhookOptions } from './safe-webhook';

/** Error text with URLs stripped: a Slack/custom webhook URL is a
 * bearer secret and fetch errors can embed the full URL. */
function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/https?:\/\/\S+/gi, '[url redacted]').slice(0, 300);
}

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
    console.error(`Lead alert webhook returned ${response.status}`);
  }
}

async function dispatchToSlack(webhookUrl: string, payload: LeadAlertPayload, opts?: SafeWebhookOptions): Promise<void> {
  const contactLine = [
    payload.contact?.email && `Email: ${payload.contact.email}`,
    payload.contact?.phone && `Phone: ${payload.contact.phone}`,
  ].filter(Boolean).join(' · ');
  const text = [
    `*Qualified lead alert* (${payload.funnelStage || 'unknown stage'})`,
    contactLine,
    payload.conversationSummary,
    payload.topics.length > 0 ? `Topics: ${payload.topics.join(', ')}` : null,
  ].filter(Boolean).join('\n');
  const response = await postWebhookJson(webhookUrl, { text }, opts);
  if (!response.ok) {
    throw new Error(`Slack webhook responded with ${response.status}: ${response.bodyText.slice(0, 200)}`);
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
  });
  if (!sent) throw new Error('Email provider rejected the lead alert');
}

/**
 * Dispatches a qualified lead alert to every channel the tenant configured —
 * Slack, a custom webhook, and alert emails — with non-blocking fallbacks:
 * a failure on one channel never throws and never blocks the chat pipeline.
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

  const dispatches: Promise<void>[] = [];
  if (config.slackWebhookUrl) {
    dispatches.push(dispatchToSlack(config.slackWebhookUrl, payload, options?.webhookOpts).catch((error: unknown) => {
      console.error('Slack lead alert dispatch failed:', safeErrorMessage(error));
    }));
  }
  if (config.customWebhookUrl) {
    dispatches.push(dispatchWebhook(config.customWebhookUrl, payload, options?.webhookOpts).catch((error: unknown) => {
      console.error('Custom webhook lead alert dispatch failed:', safeErrorMessage(error));
    }));
  }
  const recipients = alertEmailRecipients(config);
  if (recipients.length > 0) {
    dispatches.push(dispatchToEmails(recipients, payload).catch((error: unknown) => {
      console.error('Lead alert email dispatch failed:', safeErrorMessage(error));
    }));
  }
  if (dispatches.length > 0) {
    await Promise.allSettled(dispatches);
  }
}