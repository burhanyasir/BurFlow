import type {
  TenantRepository, ApiKeyRepository, TeamMemberRepository,
  InvitationRepository, WebhookRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { revokeKeyInPipeline } from './pipeline-key-sync';

const baseLogger = createLogger('saas-api:prehijack-purge');

export interface PrehijackPurgeDeps {
  tenantRepo: TenantRepository;
  apiKeyRepo: ApiKeyRepository;
  teamMemberRepo: TeamMemberRepository;
  invitationRepo: InvitationRepository;
  webhookRepo: WebhookRepository;
  widgetConfigRepo: WidgetConfigRepository;
}

export interface PrehijackPurgeResult {
  tenants: number;
  apiKeysRevoked: number;
  teamMembersRemoved: number;
  invitationsCancelled: number;
  webhooksDisabled: number;
  roiRecipientsCleared: number;
}

/**
 * Pre-hijack persistence purge. An unverified account may have been
 * registered by an attacker squatting the mailbox owner's email; the
 * signup session is a full owner session, so the squatter can plant
 * persistence that password rotation / session revoke do not touch:
 * API keys (plus their synced pipeline copies), an accomplice team
 * member, pending invites, exfil webhooks, and a scheduled autopilot
 * ROI report emailed to the squatter's inbox (security46: the config
 * route is not behind the verified-persistence guard, and the schedule
 * lives in tenant settings, outside the widget notification targets).
 * When the mailbox owner
 * claims the account — Google sign-in or password reset against a
 * still-unverified account — everything planted in the workspaces the
 * account owns is revoked/removed/disabled before the claim session
 * is issued. Verified accounts never go through this: their keys,
 * team and webhooks are legitimately theirs.
 *
 * Content the squatter created (knowledge base, widget config, leads)
 * is deliberately left in place for the owner to review/delete;
 * destroying workspace content on claim would also destroy a legit
 * unverified user's setup. Access/exfil vectors are the purge scope.
 */
export async function purgePrehijackPersistence(
  deps: PrehijackPurgeDeps,
  userId: string,
  userEmail?: string,
): Promise<PrehijackPurgeResult> {
  const result: PrehijackPurgeResult = {
    tenants: 0, apiKeysRevoked: 0, teamMembersRemoved: 0,
    invitationsCancelled: 0, webhooksDisabled: 0, roiRecipientsCleared: 0,
  };
  const tenants = deps.tenantRepo.findByOwner(userId);
  for (const tenant of tenants) {
    result.tenants += 1;
    const revoked = deps.apiKeyRepo.revokeAllForTenant(tenant.id);
    result.apiKeysRevoked += revoked.length;
    // The pipeline holds synced copies that authenticate independently;
    // revoke each by prefix + id. Best-effort like the delete route:
    // a pipeline outage must not block the owner's claim, and the
    // SaaS-side revocation above is already durable.
    await Promise.all(revoked.map((k) => revokeKeyInPipeline(tenant.id, k.keyPrefix, k.id)));
    result.teamMembersRemoved += deps.teamMemberRepo.removeAllExcept(tenant.id, userId);
    result.invitationsCancelled += deps.invitationRepo.cancelPendingForTenant(tenant.id);
    result.webhooksDisabled += deps.webhookRepo.disableAllForTenant(tenant.id);
    // Lead/alert exfil targets planted in widget config + the tenant
    // notification address: clear/reset to the claiming owner.
    deps.widgetConfigRepo.clearNotificationTargets(tenant.id);
    if (userEmail) deps.tenantRepo.update(tenant.id, { notificationEmail: userEmail });
    // Scheduled ROI report exfil (security46): recipients + enabled
    // schedule planted in tenant settings survive every other purge
    // step, so the claimed workspace would keep emailing its lead/
    // revenue report to the squatter. Clear only the exfil target —
    // the rest of the autopilot config and settings stay for the
    // owner. CAS merge so a concurrent scheduler tick cannot
    // resurrect the planted recipients from a stale read.
    let clearedHere = 0;
    const { applied } = deps.tenantRepo.mergeTenantSettings(tenant.id, (settings) => {
      const autopilot = settings.autopilot;
      const roi = autopilot && typeof autopilot === 'object' ? autopilot.roi : null;
      if (!roi || typeof roi !== 'object') return null;
      const recipients = Array.isArray(roi.recipients) ? roi.recipients : [];
      if (!recipients.length && !roi.enabled) return null;
      clearedHere = recipients.length;
      return {
        ...settings,
        autopilot: {
          ...autopilot,
          roi: { ...roi, recipients: [], enabled: false, nextRunAt: null },
        },
      };
    });
    if (applied) result.roiRecipientsCleared += clearedHere;
  }
  createContextLogger(baseLogger).warn(
    { userId, ...result },
    'Pre-hijack claim: purged persistence planted while account was unverified',
  );
  return result;
}
