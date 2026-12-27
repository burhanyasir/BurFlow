import { Lead, MailerService } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { getEmailService, isEmailConfigured, resolveReplyTo, sanitizeEmailSubject, tryConsumeLeadAlertEmail, withSendTimeout } from './email';

const logger = createLogger('saas-api:lead-notifier');
import { sendWithRetry } from './send-retry';
import type { SendRetryOptions } from './send-retry';
import { frontendBaseUrl } from './frontend-url';
import { postWebhookJson } from './safe-webhook';
import { stripConsentInternals } from './webhook-dispatcher';
import { tryConsumeOutboundWebhook } from './outbound-webhook-budget';
import type { SafeWebhookOptions } from './safe-webhook';

export type NotifyThreshold = 'all' | 'sales_qualified_only';

export interface LeadNotificationConfig {
  notificationEmail?: string;
  slackWebhookUrl?: string;
  /** Generic HTTPS endpoint that receives the serialized lead as JSON. */
  customWebhookUrl?: string;
  /** Comma-separated additional email recipients (in addition to notificationEmail). */
  alertEmails?: string;
  notifyThreshold?: NotifyThreshold;
  /**
   * Settings > Notifications toggle. Explicit false suppresses lead
   * alert EMAILS only; Slack/webhook dispatch is unaffected.
   */
  emailLeadAlerts?: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sessionUrl(lead: Lead): string {
  // Human-opened link: same base as reset/invite mail. Raw APP_URL is
  // often the API host (no frontend routes) and unset meant a localhost
  // link in a customer's inbox.
  const base = frontendBaseUrl();
  return lead.conversationId
    ? `${base}/admin/conversations/${encodeURIComponent(lead.conversationId)}`
    : `${base}/admin/dashboard`;
}

/** Visitor-supplied lead fields must not break out of Slack mrkdwn
 *  (<url|label> links, <!channel> broadcasts) or email headers. */
export function escapeSlackMrkdwn(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}


export function buildSlackBlocks(lead: Lead): Record<string, unknown> {
  const qualified = lead.qualificationStatus === 'sales_qualified';
  const fields: { type: string; text: string }[] = [];
  if (lead.name) fields.push({ type: 'mrkdwn', text: `*Name:* ${escapeSlackMrkdwn(lead.name)}` });
  if (lead.email) fields.push({ type: 'mrkdwn', text: `*Email:* ${escapeSlackMrkdwn(lead.email)}` });
  if (lead.phone) fields.push({ type: 'mrkdwn', text: `*Phone:* ${escapeSlackMrkdwn(lead.phone)}` });
  if (lead.company) fields.push({ type: 'mrkdwn', text: `*Company:* ${escapeSlackMrkdwn(lead.company)}` });
  if (typeof lead.leadScore === 'number') fields.push({ type: 'mrkdwn', text: `*Score:* ${lead.leadScore}/100` });
  if (lead.qualificationStatus) fields.push({ type: 'mrkdwn', text: `*Status:* ${lead.qualificationStatus.replace('_', ' ')}` });

  return {
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: qualified ? '🔥 Sales-Qualified Lead' : '🎯 New Lead Captured',
        },
      },
      {
        type: 'section',
        fields,
      },
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: `<${sessionUrl(lead)}|View session>` },
        ],
      },
    ],
  };
}

export function buildLeadEmailHtml(lead: Lead): string {
  const rows = [
    lead.name && ['Name', lead.name],
    lead.email && ['Email', lead.email],
    lead.phone && ['Phone', lead.phone],
    lead.company && ['Company', lead.company],
    typeof lead.leadScore === 'number' && ['Lead Score', `${lead.leadScore}/100`],
    lead.qualificationStatus && ['Qualification Status', lead.qualificationStatus.replace('_', ' ')],
  ].filter(Boolean) as [string, string][];

  const rowsHtml = rows.map(([label, value]) => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-weight:600;white-space:nowrap;">${escapeHtml(label)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;">${escapeHtml(value)}</td>
      </tr>`).join('');

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>New Lead Captured</title></head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f3f4f6;padding:24px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
          <tr>
            <td style="background-color:#6366f1;padding:16px 24px;">
              <h1 style="margin:0;color:#ffffff;font-size:18px;">🎯 New Lead Captured</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 16px;color:#374151;font-size:14px;">A visitor just shared their contact information:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:6px;border-collapse:collapse;">
                ${rowsHtml}
              </table>
              <p style="margin:16px 0 0;font-size:14px;">
                <a href="${escapeHtml(sessionUrl(lead))}" style="background-color:#6366f1;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;display:inline-block;">View Session</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendSlackNotification(webhookUrl: string, lead: Lead, opts?: SafeWebhookOptions): Promise<void> {
  const res = await postWebhookJson(webhookUrl, buildSlackBlocks(lead), opts);
  if (!res.ok) {
    // status rides along so the retry layer can tell a terminal 4xx
    // (revoked webhook) from a transient 5xx/429.
    throw Object.assign(
      new Error(`Slack webhook responded with ${res.status}: ${res.bodyText.slice(0, 200)}`),
      { status: res.status });
  }
}

export async function sendEmailNotification(recipientEmail: string, lead: Lead): Promise<void> {
  const subject = sanitizeEmailSubject(lead.qualificationStatus === 'sales_qualified'
    ? `🔥 Sales-Qualified Lead: ${lead.name || lead.email || 'New visitor'}`
    : `🎯 New Lead: ${lead.name || lead.email || 'New visitor'}`);
  const text = [
    'A visitor just shared their contact information:',
    '',
    lead.name && `Name: ${lead.name}`,
    lead.email && `Email: ${lead.email}`,
    lead.phone && `Phone: ${lead.phone}`,
    lead.company && `Company: ${lead.company}`,
    typeof lead.leadScore === 'number' && `Lead Score: ${lead.leadScore}/100`,
    lead.qualificationStatus && `Qualification Status: ${lead.qualificationStatus}`,
    '',
    `View session: ${sessionUrl(lead)}`,
  ].filter(Boolean).join('\n');

  const sent = await getEmailService().send({
    to: recipientEmail,
    // Owner hitting Reply reaches the visitor, not the sender mailbox.
    replyTo: resolveReplyTo(lead.email),
    subject,
    text,
    html: buildLeadEmailHtml(lead),
    // Retries of THIS alert dedupe at the provider; updatedAt keeps a
    // later, genuinely new alert for the same lead deliverable.
    idempotencyKey: `lead-alert:${lead.id}:${recipientEmail}:${lead.updatedAt || ''}`,
  });
  if (!sent) throw new Error('Email provider rejected the lead alert');
}

export function shouldNotifyLead(config: LeadNotificationConfig | null | undefined, lead: Lead): boolean {
  if (!config) return false;
  if (!config.notificationEmail && !config.slackWebhookUrl && !config.customWebhookUrl && !config.alertEmails) return false;
  if (config.notifyThreshold === 'sales_qualified_only' && lead.qualificationStatus !== 'sales_qualified') {
    return false;
  }
  return true;
}

export async function sendCustomWebhookNotification(webhookUrl: string, lead: Lead, opts?: SafeWebhookOptions): Promise<void> {
  const res = await postWebhookJson(
    webhookUrl,
    stripConsentInternals({ ...toLeadAlertData(lead), event: 'lead.alert', timestamp: new Date().toISOString() }),
    opts,
  );
  if (!res.ok) {
    throw Object.assign(
      new Error(`Custom webhook responded with ${res.status}: ${res.bodyText.slice(0, 200)}`),
      { status: res.status });
  }
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** One malformed address must not make the provider reject the whole
 *  alert batch; case variants of one mailbox are one recipient. */
export function cleanRecipients(candidates: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const email = (raw || '').trim();
    if (!EMAIL_RE.test(email)) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(email);
  }
  return out;
}

function alertEmailRecipients(config: LeadNotificationConfig): string[] {
  const explicit = (config.notificationEmail || '').split(',');
  const extra = (config.alertEmails || '').split(',');
  return cleanRecipients([...explicit, ...extra]);
}

/** SafeWebhookOptions plus the alert retry seam (tests shorten delays). */
export type LeadDispatchOptions = SafeWebhookOptions & SendRetryOptions;

/**
 * Fire-and-forget for the chat pipeline, but no longer lossy: each
 * channel retries with bounded backoff (send-retry.ts) instead of one
 * attempt whose failure was only a log line. The returned count is
 * channels dispatched, not delivered — delivery is only known async.
 */
export function dispatchLeadNotifications(config: LeadNotificationConfig | null | undefined, lead: Lead, opts?: LeadDispatchOptions): number {
  if (!shouldNotifyLead(config, lead)) return 0;
  let dispatched = 0;
  // Flood ceiling (security78): claim per-target + global slots
  // synchronously; past the ceiling only the POST stops — the lead
  // is captured and alert email below still dispatches.
  if (config!.slackWebhookUrl && tryConsumeOutboundWebhook('direct', config!.slackWebhookUrl)) {
    dispatched += 1;
    void sendWithRetry('slack', lead.id,
      () => sendSlackNotification(config!.slackWebhookUrl!, lead, opts), opts);
  } else if (config!.slackWebhookUrl) {
    createContextLogger(logger).warn(
      { leadId: lead.id, tenantId: lead.tenantId, channel: 'slack' },
      'Lead alert Slack POST suppressed by flood ceiling (security78)');
  }
  if (config!.customWebhookUrl && tryConsumeOutboundWebhook('direct', config!.customWebhookUrl)) {
    dispatched += 1;
    void sendWithRetry('custom_webhook', lead.id,
      () => sendCustomWebhookNotification(config!.customWebhookUrl!, lead, opts), opts);
  } else if (config!.customWebhookUrl) {
    createContextLogger(logger).warn(
      { leadId: lead.id, tenantId: lead.tenantId, channel: 'custom_webhook' },
      'Lead alert custom-webhook POST suppressed by flood ceiling (security78)');
  }
  // Settings > Notifications toggle: explicit false suppresses lead
  // alert emails on EVERY dispatch path (dispatchLeadAlerts already
  // honoured it; this fallback path silently ignored it).
  let recipients = config!.emailLeadAlerts === false ? [] : alertEmailRecipients(config!);
  if (recipients.length > 0 && !isEmailConfigured()) {
    // Console provider resolves true without delivering: counting this
    // as dispatched hid a broken alert path. Visible skip instead.
    createContextLogger(logger).error(
      { leadId: lead.id, tenantId: lead.tenantId, recipients: recipients.length },
      'Lead alert email NOT sent — no real email provider configured (console only)');
    recipients = [];
  }
  if (recipients.length > 0) {
    // Flood ceiling (security76): claim per-recipient + global slots
    // synchronously; past the ceiling only the email stops — the lead
    // is captured and Slack/webhook above still dispatched.
    const allowed = tryConsumeLeadAlertEmail(recipients);
    if (allowed.length < recipients.length) {
      createContextLogger(logger).warn(
        { leadId: lead.id, tenantId: lead.tenantId, suppressed: recipients.length - allowed.length },
        'Lead alert email suppressed by flood ceiling (security76)');
    }
    recipients = allowed;
  }
  for (const recipient of recipients) {
    dispatched += 1;
    void sendWithRetry('email', lead.id,
      () => sendEmailNotification(recipient, lead), opts);
  }
  return dispatched;
}

// ─── MailerService integration ─────────────────────────────

export interface LeadAlertContext {
  tenantName?: string;
  conversationSummary?: string;
  /** Provider dedupe key so an alert retry cannot double-deliver. */
  idempotencyKey?: string;
}

/**
 * Resolves alert recipients: an explicit notification email wins (widget config
 * or tenant.notification_email); otherwise all team member emails are used.
 */
export function resolveLeadNotificationRecipients(opts: {
  notificationEmail?: string;
  alertEmails?: string;
  /** Pre-filtered staff emails (legacy callers). */
  teamEmails?: string[];
  /** Team members with roles: viewers are read-only and must never
   *  receive lead-alert email carrying visitor PII. */
  teamMembers?: Array<{ email: string; role?: string }>;
  /** Workspace owner email: last-resort recipient when the filtered
   *  team fallback is empty (signup owners often have no team row, so
   *  excluding viewers must not silently kill lead alerts). */
  ownerEmail?: string;
}): string[] {
  const explicit = (opts.notificationEmail || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const extra = (opts.alertEmails || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const teamFallback = [
    ...(opts.teamMembers || []).filter(m => m.role !== 'viewer').map(m => m.email),
    ...(opts.teamEmails || []),
  ];
  const fallback = teamFallback.length > 0 ? teamFallback
    : (opts.ownerEmail ? [opts.ownerEmail] : []);
  const candidates = explicit.length > 0 ? [...explicit, ...extra] : [...extra, ...fallback];
  return cleanRecipients(candidates);
}

export function toLeadAlertData(lead: Lead): Record<string, string | number | undefined> {
  return {
    name: lead.name || undefined,
    email: lead.email || undefined,
    phone: lead.phone || undefined,
    company: lead.company || undefined,
    leadScore: lead.leadScore,
    qualificationStatus: lead.qualificationStatus,
    buyingIntent: lead.buyingIntent,
    source: lead.source,
    url: sessionUrl(lead),
  };
}

/** Sends the instant lead-capture alert via the MailerService (SMTP/Resend/console). */
export async function sendLeadAlertEmails(
  mailer: MailerService,
  recipients: string[],
  lead: Lead,
  context: LeadAlertContext = {},
): Promise<void> {
  if (recipients.length === 0) return;
  // Bounded like every other email send: an SMTP hang must not stall
  // the retry loop (or, on the awaited paths, the request) forever.
  await withSendTimeout(() => mailer.sendLeadAlert(recipients, {
    tenantName: context.tenantName || 'Your workspace',
    lead: toLeadAlertData(lead),
    conversationSummary: context.conversationSummary,
    idempotencyKey: context.idempotencyKey
      || `lead-alert:${lead.id}:${recipients.join(',')}:${lead.updatedAt || ''}`,
  }));
}

/**
 * Fire-and-forget dispatch for chat pipeline: email (MailerService) +
 * Slack + custom webhook. Each channel retries with bounded backoff
 * (send-retry.ts); a single provider blip no longer loses the alert.
 */
export function dispatchLeadAlerts(
  mailer: MailerService,
  opts: {
    config?: LeadNotificationConfig | null;
    tenantNotificationEmail?: string;
    teamEmails?: string[];
    teamMembers?: Array<{ email: string; role?: string }>;
    ownerEmail?: string;
    lead: Lead;
    tenantName?: string;
    conversationSummary?: string;
    webhookOpts?: SafeWebhookOptions;
    retryDelaysMs?: number[];
    /**
     * Human-handoff alerts: a visitor explicitly asking for a person
     * must reach the owner even when lead alerts are thresholded to
     * sales-qualified only (the handoff lead has no score/qualification).
     */
    bypassThreshold?: boolean;
  },
): number {
  if (!opts.config || (!opts.bypassThreshold && opts.config.notifyThreshold === 'sales_qualified_only' && opts.lead.qualificationStatus !== 'sales_qualified')) {
    return 0;
  }
  let dispatched = 0;
  const recipients = resolveLeadNotificationRecipients({
    notificationEmail: opts.config.notificationEmail || opts.tenantNotificationEmail,
    alertEmails: opts.config.alertEmails,
    teamEmails: opts.teamEmails,
    teamMembers: opts.teamMembers,
    ownerEmail: opts.ownerEmail,
  });
  if (recipients.length > 0 && opts.config.emailLeadAlerts !== false && mailer.isConfigured === false) {
    // Console mailer resolves success without delivering and the retry
    // layer saw success: the alert vanished with no error anywhere.
    createContextLogger(logger).error(
      { leadId: opts.lead.id, tenantId: opts.lead.tenantId, recipients: recipients.length },
      'Lead alert email NOT sent — mailer not configured (console transport only)');
  } else if (recipients.length > 0 && opts.config.emailLeadAlerts !== false) {
    // Flood ceiling (security76): claim per-recipient + global slots
    // synchronously; past the ceiling only the email stops — the lead
    // is captured and Slack/webhook below still dispatch.
    const allowed = tryConsumeLeadAlertEmail(recipients);
    if (allowed.length < recipients.length) {
      createContextLogger(logger).warn(
        { leadId: opts.lead.id, tenantId: opts.lead.tenantId, suppressed: recipients.length - allowed.length },
        'Lead alert email suppressed by flood ceiling (security76)');
    }
    if (allowed.length > 0) {
      dispatched += allowed.length;
      void sendWithRetry('email', opts.lead.id, () => sendLeadAlertEmails(mailer, allowed, opts.lead, {
        tenantName: opts.tenantName,
        conversationSummary: opts.conversationSummary,
      }), opts);
    }
  }
  // Flood ceiling (security78), same budget as the fallback path.
  if (opts.config.slackWebhookUrl && tryConsumeOutboundWebhook('direct', opts.config.slackWebhookUrl)) {
    dispatched += 1;
    void sendWithRetry('slack', opts.lead.id,
      () => sendSlackNotification(opts.config!.slackWebhookUrl!, opts.lead, opts.webhookOpts), opts);
  } else if (opts.config.slackWebhookUrl) {
    createContextLogger(logger).warn(
      { leadId: opts.lead.id, tenantId: opts.lead.tenantId, channel: 'slack' },
      'Lead alert Slack POST suppressed by flood ceiling (security78)');
  }
  // The custom webhook was silently dropped on this (preferred) path:
  // chat/handoff callers pass customWebhookUrl in the config and the
  // dashboard reports the channel live, but nothing was ever POSTed.
  if (opts.config.customWebhookUrl && tryConsumeOutboundWebhook('direct', opts.config.customWebhookUrl)) {
    dispatched += 1;
    void sendWithRetry('custom_webhook', opts.lead.id,
      () => sendCustomWebhookNotification(opts.config!.customWebhookUrl!, opts.lead, opts.webhookOpts), opts);
  } else if (opts.config.customWebhookUrl) {
    createContextLogger(logger).warn(
      { leadId: opts.lead.id, tenantId: opts.lead.tenantId, channel: 'custom_webhook' },
      'Lead alert custom-webhook POST suppressed by flood ceiling (security78)');
  }
  return dispatched;
}

/**
 * Lead-captured notifier factory (latency-0832). This is the prod
 * notifyLeadCaptured hook: chat/WhatsApp call it synchronously inside
 * the visitor's lead/booking turn, so its four config reads
 * (widget config, tenant, team members, owner) must not run on the
 * sync PG bridge (Atomics.wait; one stalled op = watchdog + respawn
 * init + retry in a single event-loop block, the ~9s lag class).
 * With the async pool present the reads go through it and the hook
 * returns immediately — dispatch is fire-and-forget exactly as
 * dispatchLeadAlerts already is. Without a pool the old synchronous
 * behaviour is preserved tick-for-tick (local SQLite / tests).
 * Recipient and Settings>Notifications semantics are shared by both
 * paths via dispatchResolved below, so they cannot drift.
 */
export interface LeadCapturedNotifierDeps {
  mailer: MailerService;
  asyncDb?: import('@conversation-engine/saas-core').AsyncSqlDatabase | null;
  widgetConfigRepo: Pick<import('@conversation-engine/saas-core').WidgetConfigRepository, 'get' | 'getAsync'>;
  tenantRepo: Pick<import('@conversation-engine/saas-core').TenantRepository, 'findById' | 'findByIdAsync'>;
  teamMemberRepo: Pick<import('@conversation-engine/saas-core').TeamMemberRepository, 'findByTenant' | 'findByTenantAsync'>;
  userRepo: Pick<import('@conversation-engine/saas-core').UserRepository, 'findById' | 'findByIdAsync'>;
}

export function createLeadCapturedNotifier(
  deps: LeadCapturedNotifierDeps,
): (lead: Lead, context: { message: string }) => void {
  const dispatchResolved = (
    lead: Lead,
    context: { message: string },
    widgetConfig: ReturnType<LeadCapturedNotifierDeps['widgetConfigRepo']['get']>,
    tenant: ReturnType<LeadCapturedNotifierDeps['tenantRepo']['findById']>,
    teamMembers: ReturnType<LeadCapturedNotifierDeps['teamMemberRepo']['findByTenant']>,
    ownerEmail: string | undefined,
  ) => {
    // Settings > Notifications is stored on tenant.settings; the email
    // toggle gates lead-alert email, and the Slack URL is a fallback
    // when the widget config has none.
    const tenantSettings: Record<string, unknown> =
      (tenant?.settings && typeof tenant.settings === 'object') ? tenant.settings as any : {};
    const config: LeadNotificationConfig = {
      notificationEmail: widgetConfig?.notificationEmail,
      slackWebhookUrl: widgetConfig?.slackWebhookUrl
        || (typeof tenantSettings.slackWebhookUrl === 'string' && tenantSettings.slackWebhookUrl
          ? tenantSettings.slackWebhookUrl : undefined),
      customWebhookUrl: widgetConfig?.customWebhookUrl,
      alertEmails: widgetConfig?.alertEmails,
      notifyThreshold: widgetConfig?.notifyThreshold,
      emailLeadAlerts: tenantSettings.emailLeadAlerts !== false,
    };
    dispatchLeadAlerts(deps.mailer, {
      config,
      tenantNotificationEmail: tenant?.notificationEmail,
      teamMembers,
      ownerEmail,
      lead,
      tenantName: tenant?.name,
      conversationSummary: context.message.slice(0, 500),
    });
  };

  return (lead, context) => {
    const asyncDb = deps.asyncDb;
    if (!asyncDb) {
      try {
        const widgetConfig = deps.widgetConfigRepo.get(lead.tenantId);
        const tenant = deps.tenantRepo.findById(lead.tenantId);
        const teamMembers = deps.teamMemberRepo.findByTenant(lead.tenantId);
        const ownerEmail = tenant?.ownerId ? deps.userRepo.findById(tenant.ownerId)?.email : undefined;
        dispatchResolved(lead, context, widgetConfig, tenant, teamMembers, ownerEmail);
      } catch (err: any) {
        createContextLogger(logger).error({ err }, 'Lead alert dispatch failed');
      }
      return;
    }
    void (async () => {
      const [widgetConfig, tenant, teamMembers] = await Promise.all([
        deps.widgetConfigRepo.getAsync(asyncDb, lead.tenantId),
        deps.tenantRepo.findByIdAsync(asyncDb, lead.tenantId),
        deps.teamMemberRepo.findByTenantAsync(asyncDb, lead.tenantId),
      ]);
      const ownerEmail = tenant?.ownerId
        ? (await deps.userRepo.findByIdAsync(asyncDb, tenant.ownerId))?.email
        : undefined;
      dispatchResolved(lead, context, widgetConfig, tenant, teamMembers, ownerEmail);
    })().catch((err: any) => {
      createContextLogger(logger).error({ err }, 'Lead alert dispatch failed');
    });
  };
}
