import type {
  TenantRepository, ApiKeyRepository, TeamMemberRepository,
  InvitationRepository, WebhookRepository, WidgetConfigRepository,
  SqlDatabase,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { revokeKeyInPipeline } from './pipeline-key-sync';
import { appOriginDomain, invalidateWidgetAuthCache } from '../middleware/auth';

const baseLogger = createLogger('saas-api:prehijack-purge');

export interface PrehijackPurgeDeps {
  tenantRepo: TenantRepository;
  apiKeyRepo: ApiKeyRepository;
  teamMemberRepo: TeamMemberRepository;
  invitationRepo: InvitationRepository;
  webhookRepo: WebhookRepository;
  widgetConfigRepo: WidgetConfigRepository;
  /**
   * Primary DB for the email/tenant-keyed billing tables
   * (payment_confirmations, subscription_requests), the armed
   * website_scans schedules, and queued kb_jobs, which have no
   * repository. Optional so existing callers/tests keep compiling;
   * production wiring (index.ts) always passes it.
   */
  db?: SqlDatabase;
}

export interface PrehijackPurgeResult {
  tenants: number;
  apiKeysRevoked: number;
  teamMembersRemoved: number;
  invitationsCancelled: number;
  webhooksDisabled: number;
  roiRecipientsCleared: number;
  settingsSlackTargetsCleared: number;
  followupSchedulesDisabled: number;
  pendingBillingCancelled: number;
  scanSchedulesDisarmed: number;
  queuedScansCancelled: number;
  bookingRemindersCancelled: number;
  kbJobsCancelled: number;
  embedDomainsCleared: number;
  customDomainsCleared: number;
  websiteSeedsCleared: number;
  foreignMembershipsRemoved: number;
  supportTicketsClosed: number;
}

/** Tables created lazily by their routes / PG migrations may not exist. */
function billingTableExists(db: SqlDatabase, table: string): boolean {
  try {
    if ((db as any).dialect === 'postgres') {
      const row = db.prepare(
        'SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?'
      ).get(table) as any;
      return !!row;
    }
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table) as any;
    return !!row;
  } catch {
    return false;
  }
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
 * lives in tenant settings, outside the widget notification targets),
 * and a Settings-page Slack lead-alert webhook in tenant settings
 * (security47: settings.slackWebhookUrl is the notifier's fallback when
 * the widget store is empty, so clearing only the widget store made a
 * planted settings target the active one after claim), and an armed
 * followup schedule (security48: enabled/autoQueue kept the scheduler
 * queueing follow-ups in the claimed workspace), and pending manual
 * billing rows (security50: a planted pending payment confirmation /
 * plan request survived the claim attributed to the victim's email,
 * and a platform-owner approval afterwards would activate a paid
 * plan nobody paid for), and an armed website-scanner schedule
 * (security51: daily/weekly rescan of a squatter-chosen site kept
 * re-crawling and re-indexing mutable attacker content into the
 * claimed workspace's knowledge base; a queued/crawling planted scan
 * likewise ran after the claim), and queued booking reminders
 * (security52: the booking-decision route is staffOrAbove only, so a
 * squatter could self-book with an arbitrary email, confirm it, and
 * the 5-minute reminder scheduler would email that recipient in the
 * claimed workspace's name after the claim), and a queued KB crawl
 * job (security57: signup and the admin document-retry route enqueue
 * kb_jobs without the verified-persistence guard, so a pending,
 * retry-waiting, or running crawl of a squatter-chosen site survived
 * the claim and the KB worker indexed its mutable content into the
 * claimed workspace; a running job also kept its attempt fence, so
 * its knowledge writes still landed after the claim), and a planted
 * widget embed origin (security138: security49 gated unverified
 * allowedDomains adds on the widget-config route, but the website-
 * seeding twins — signup websiteUrl, tenant create/PUT website,
 * onboarding primaryWebsite — plant the same origin while unverified,
 * so the squatter's site kept embedding the claimed workspace's
 * widget after the claim: impersonation, quota burn, lead capture
 * into the claimed workspace), and a planted agency customDomain
 * (security139: security49 gated new unverified claims, but a domain
 * planted pre-gate — or by a verified accomplice admin — survived
 * the claim on the owned tenant, presenting a squatter-chosen domain
 * in agency/owner surfaces and blocking the domain's legitimate
 * agency owner with the globally-unique 409 until the claiming
 * owner noticed and cleared it by hand), and a stored website seed
 * (security140: the security138 reset leaves the allowlist
 * app-host-only, which is exactly the onboarding reseed condition —
 * a planted onboarding_progress.primary_website reseeded the
 * squatter's origin on any later progress save, even one with an
 * empty/absent website, and a planted settings.business.website
 * was prefilled by the wizard's restore and seeded on save, so the
 * embed purge undid itself; the boot reindex also crawls
 * primary_website into an empty KB), and a seat in someone else's
 * workspace (security141: the purge walks only owned tenants, so a
 * pre-gate invite accept, an accomplice seating the squatter, or
 * ownership transferred away to an accomplice — transfer demotes
 * the previous owner to admin, taking the tenant out of
 * findByOwner — left the claiming owner holding admin access to a
 * third party's leads/conversations, with login tenant resolution
 * able to land them in that workspace; invitation accept requires
 * a verified email and the team router is verified-gated, so no
 * current legit path seats an unverified account abroad).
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
    settingsSlackTargetsCleared: 0, followupSchedulesDisabled: 0,
    pendingBillingCancelled: 0, scanSchedulesDisarmed: 0,
    queuedScansCancelled: 0, bookingRemindersCancelled: 0,
    kbJobsCancelled: 0, embedDomainsCleared: 0, customDomainsCleared: 0,
    websiteSeedsCleared: 0, foreignMembershipsRemoved: 0,
    supportTicketsClosed: 0,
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
    // Embed origins planted while unverified (security138): reset the
    // allowlist to the operator app host only (dashboard preview keeps
    // working) with allowlistRequired=true, so a legacy allow-all row
    // fail-closes instead of opening to every origin. A legit owner
    // re-adds their domain in settings, or an onboarding progress
    // re-save reseeds it from the stored website (app-host-only list
    // meets the reseed condition). No config row = nothing planted
    // through any current creation path; leave it absent rather than
    // inventing branding. Cache invalidation so the planted origin
    // stops minting now, not at the 60s auth-cache TTL.
    const widgetConfig = deps.widgetConfigRepo.get(tenant.id);
    if (widgetConfig) {
      const app = appOriginDomain();
      const keep = app ? [app] : [];
      const current = Array.isArray(widgetConfig.allowedDomains)
        ? widgetConfig.allowedDomains : [];
      const planted = current.filter((d) => !keep.includes(d));
      if (planted.length > 0 || widgetConfig.allowlistRequired !== true
        || current.length !== keep.length) {
        deps.widgetConfigRepo.upsert(tenant.id, {
          allowedDomains: keep,
          allowlistRequired: true,
        });
        invalidateWidgetAuthCache(tenant.id);
        result.embedDomainsCleared += planted.length;
      }
    }
    // Agency customDomain planted while unverified (security139):
    // at purge time the account is still unverified, so no stored
    // domain on an owned tenant has verified-owner provenance.
    // Clear only the unique domain claim — white-label branding
    // content stays for owner review, and a legit owner re-claims
    // in one branding save after verifying.
    if (tenant.customDomain) {
      deps.tenantRepo.updateBranding(tenant.id, { customDomain: null });
      result.customDomainsCleared += 1;
    }
    // Tenant-settings exfil targets survive every other purge step:
    // the scheduled ROI report (security46: recipients + enabled
    // schedule, claimed workspace would keep emailing its lead/revenue
    // report to the squatter) and the Settings-page Slack lead-alert
    // webhook (security47: settings.slackWebhookUrl is the notifier's
    // fallback when the widget store is empty, so clearing only the
    // widget store above made a planted settings target active; a
    // planted emailLeadAlerts=false also silently suppressed the
    // owner's lead-alert email). Clear only the exfil targets — the
    // rest of the autopilot config and settings stay for the owner.
    // One CAS merge so a concurrent scheduler/settings write cannot
    // resurrect a planted target from a stale read.
    let roiClearedHere = 0;
    let slackClearedHere = 0;
    let followupDisabledHere = 0;
    let websiteSeedClearedHere = 0;
    const { applied } = deps.tenantRepo.mergeTenantSettings(tenant.id, (settings) => {
      const autopilot = settings.autopilot;
      const roi = autopilot && typeof autopilot === 'object' ? autopilot.roi : null;
      const recipients = roi && typeof roi === 'object' && Array.isArray(roi.recipients)
        ? roi.recipients : [];
      const roiPlanted = Boolean(roi && typeof roi === 'object' && (recipients.length || roi.enabled));
      const slackPlanted = typeof settings.slackWebhookUrl === 'string'
        && settings.slackWebhookUrl.trim() !== '';
      const emailAlertsSuppressed = settings.emailLeadAlerts === false;
      const followup = autopilot && typeof autopilot === 'object' ? autopilot.followup : null;
      const followupPlanted = Boolean(followup && typeof followup === 'object'
        && (followup.enabled || followup.autoQueue));
      // Stored website seed (security140): settings.business.website
      // is returned by tenant GET, prefilled into the onboarding
      // wizard by restoreWorkspace, and seeded into the embed
      // allowlist by saveWorkspace — a planted value re-arms the
      // security138-purged origin on the owner's first wizard save.
      // Industry and the rest of business stay for owner review.
      const business = settings.business && typeof settings.business === 'object'
        ? settings.business : null;
      const websiteSeedPlanted = Boolean(business
        && typeof business.website === 'string' && business.website.trim() !== '');
      if (!roiPlanted && !slackPlanted && !emailAlertsSuppressed && !followupPlanted
        && !websiteSeedPlanted) return null;
      roiClearedHere = roiPlanted ? recipients.length : 0;
      slackClearedHere = slackPlanted ? 1 : 0;
      followupDisabledHere = followupPlanted ? 1 : 0;
      websiteSeedClearedHere = websiteSeedPlanted ? 1 : 0;
      const next: Record<string, unknown> = { ...settings };
      if (slackPlanted) next.slackWebhookUrl = '';
      if (emailAlertsSuppressed) delete next.emailLeadAlerts;
      if (websiteSeedPlanted) {
        const nextBusiness = { ...business };
        delete nextBusiness.website;
        next.business = nextBusiness;
      }
      if (roiPlanted || followupPlanted) {
        next.autopilot = {
          ...autopilot,
          ...(roiPlanted ? { roi: { ...roi, recipients: [], enabled: false, nextRunAt: null } } : {}),
          // Disarm only: the owner's other followup rules stay for review.
          ...(followupPlanted ? { followup: { ...followup, enabled: false, autoQueue: false } } : {}),
        };
      }
      return next;
    });
    if (applied) {
      result.roiRecipientsCleared += roiClearedHere;
      result.settingsSlackTargetsCleared += slackClearedHere;
      result.followupSchedulesDisabled += followupDisabledHere;
      result.websiteSeedsCleared += websiteSeedClearedHere;
    }
  }
  // Foreign memberships (security141): remove only the claimed
  // user's own seat in tenants they do not own — the foreign
  // workspace, its owner and its other members are untouched, and
  // its owner can re-invite the mailbox owner (accept works once
  // verified). A membership row whose tenant is gone is removed
  // too. Own-tenant rows were handled by removeAllExcept above.
  const ownedIds = new Set(tenants.map((t) => t.id));
  for (const member of deps.teamMemberRepo.findByUser(userId)) {
    if (ownedIds.has(member.tenantId)) continue;
    const tenant = deps.tenantRepo.findById(member.tenantId);
    if (tenant && tenant.ownerId === userId) continue;
    if (deps.teamMemberRepo.remove(member.id, member.tenantId)) {
      result.foreignMembershipsRemoved += 1;
    }
  }
  // Pending manual billing rows (security50): cancel, never delete —
  // the audit trail stays, but neither approve path will act on a
  // non-pending row. Scoped to the owned tenants plus rows filed
  // under the claimed email (a squatter seated as admin elsewhere
  // files under the same address). Settled history is untouched.
  if (deps.db) {
    const tenantIds = tenants.map((t) => t.id);
    const now = new Date().toISOString();
    const note = 'Cancelled: account was claimed by its mailbox owner; re-submit if this was yours.';
    for (const table of ['payment_confirmations', 'subscription_requests']) {
      if (!billingTableExists(deps.db, table)) continue;
      const clauses: string[] = [];
      const args: unknown[] = [];
      if (tenantIds.length) {
        clauses.push(`tenant_id IN (${tenantIds.map(() => '?').join(', ')})`);
        args.push(...tenantIds);
      }
      if (userEmail) {
        clauses.push('lower(user_email) = lower(?)');
        args.push(userEmail);
      }
      if (!clauses.length) continue;
      const res = deps.db.prepare(
        `UPDATE ${table} SET status = 'rejected', owner_notes = ?, updated_at = ? WHERE status = 'pending' AND (${clauses.join(' OR ')})`
      ).run(note, now, ...args) as any;
      result.pendingBillingCancelled += Number(res?.changes ?? 0);
    }
    // Planted support tickets (security142): the third email-keyed
    // table. Ticket creation is authenticated-only, so a squatter
    // files under the victim's email + tenant and the ticket survives
    // the claim as an open item in the platform owner's inbox and the
    // claiming owner's own list — an impersonation channel the owner
    // can act on believing the mailbox owner asked. Close (never
    // delete, same scope as the billing rows) every non-closed ticket;
    // the audit trail stays and a legit user re-files after verifying.
    if (billingTableExists(deps.db, 'support_tickets')) {
      const clauses: string[] = [];
      const args: unknown[] = [];
      if (tenantIds.length) {
        clauses.push(`tenant_id IN (${tenantIds.map(() => '?').join(', ')})`);
        args.push(...tenantIds);
      }
      if (userEmail) {
        clauses.push('lower(user_email) = lower(?)');
        args.push(userEmail);
      }
      if (clauses.length) {
        const res = deps.db.prepare(
          `UPDATE support_tickets SET status = 'closed', updated_at = ?
           WHERE status <> 'closed' AND (${clauses.join(' OR ')})`
        ).run(now, ...args) as any;
        result.supportTicketsClosed += Number(res?.changes ?? 0);
      }
    }
    // Armed scanner schedules (security51): disarm, never delete —
    // scan history stays for owner review, but the scheduler must not
    // re-crawl a squatter-chosen site into the claimed workspace, and
    // a queued/crawling planted scan must not run after the claim.
    // A legit unverified user's schedule is one click to re-arm.
    if (tenantIds.length && billingTableExists(deps.db, 'website_scans')) {
      const placeholders = tenantIds.map(() => '?').join(', ');
      const disarmed = deps.db.prepare(
        `UPDATE website_scans SET schedule = 'manual', next_scan_at = NULL, updated_at = ?
         WHERE tenant_id IN (${placeholders})
           AND (schedule IN ('daily', 'weekly') OR next_scan_at IS NOT NULL)`
      ).run(now, ...tenantIds) as any;
      result.scanSchedulesDisarmed += Number(disarmed?.changes ?? 0);
      const cancelled = deps.db.prepare(
        `UPDATE website_scans SET status = 'cancelled', updated_at = ?
         WHERE tenant_id IN (${placeholders}) AND status IN ('queued', 'crawling')`
      ).run(now, ...tenantIds) as any;
      result.queuedScansCancelled += Number(cancelled?.changes ?? 0);
    }
    // Queued booking reminders (security52): cancel, never delete —
    // the booking itself is content for owner review (reopen +
    // re-confirm re-arms reminders), but the scheduler must not email
    // a squatter-chosen recipient from the claimed workspace. Every
    // stored copy (metadata.booking + bookingRequests[]) is stood
    // down; sent/failed/expired history is untouched. CAS on the
    // exact metadata read so a concurrent write is never clobbered.
    if (tenantIds.length && billingTableExists(deps.db, 'leads')) {
      const placeholders = tenantIds.map(() => '?').join(', ');
      const rows = deps.db.prepare(
        `SELECT id, metadata FROM leads WHERE tenant_id IN (${placeholders}) AND metadata LIKE '%reminders%'`
      ).all(...tenantIds) as any[];
      for (const row of rows) {
        let metadata: any;
        try { metadata = JSON.parse(row.metadata || '{}'); } catch { continue; }
        if (!metadata || typeof metadata !== 'object') continue;
        const copies: any[] = [];
        if (metadata.booking && typeof metadata.booking === 'object') copies.push(metadata.booking);
        if (Array.isArray(metadata.bookingRequests)) {
          for (const b of metadata.bookingRequests) {
            if (b && typeof b === 'object') copies.push(b);
          }
        }
        const cancelledIds = new Set<string>();
        for (const copy of copies) {
          if (!Array.isArray(copy.reminders)) continue;
          copy.reminders = copy.reminders.map((r: any) => {
            if (r && (r.status === 'queued' || r.status === 'awaiting_timezone')) {
              cancelledIds.add(String(r.id || `${copy.id}:${r.offsetMinutes}`));
              return { ...r, status: 'cancelled' };
            }
            return r;
          });
        }
        if (!cancelledIds.size) continue;
        const res = deps.db.prepare(
          'UPDATE leads SET metadata = ?, updated_at = ? WHERE id = ? AND metadata = ?'
        ).run(JSON.stringify(metadata), now, row.id, row.metadata) as any;
        if (Number(res?.changes ?? 0) > 0) {
          result.bookingRemindersCancelled += cancelledIds.size;
        }
      }
    }
    // Queued KB crawl jobs (security57): cancel, never delete — job
    // history stays for owner review, but the worker must not crawl
    // a squatter-chosen site into the claimed workspace after the
    // claim. 'failed' is the queue's own terminal state (retention
    // cleanup and stats already handle it); clearing next_retry_at
    // and leaving 'running' also kills the running attempt's fence,
    // so its knowledge writes cannot land. A legit unverified user
    // re-enqueues in one click.
    if (tenantIds.length && billingTableExists(deps.db, 'kb_jobs')) {
      const placeholders = tenantIds.map(() => '?').join(', ');
      const cancelled = deps.db.prepare(
        `UPDATE kb_jobs
         SET status = 'failed', error_message = ?, next_retry_at = NULL,
             completed_at = ?, updated_at = ?
         WHERE tenant_id IN (${placeholders}) AND status IN ('pending', 'running')`
      ).run(
        'Cancelled: account was claimed by its mailbox owner; re-run indexing if this was yours.',
        now, now, ...tenantIds,
      ) as any;
      result.kbJobsCancelled += Number(cancelled?.changes ?? 0);
    }
    // Stored onboarding website seed (security140): clear, never
    // delete the progress row — steps/business type stay for owner
    // review, but PUT /onboarding/progress must not reseed the
    // embed allowlist from a squatter-planted primary_website (the
    // security138 app-host-only reset is exactly its reseed
    // condition), and the boot reindex must not crawl that site
    // into an empty KB. A legit owner re-enters their website once.
    if (tenantIds.length && billingTableExists(deps.db, 'onboarding_progress')) {
      const placeholders = tenantIds.map(() => '?').join(', ');
      const cleared = deps.db.prepare(
        `UPDATE onboarding_progress SET primary_website = NULL, updated_at = ?
         WHERE tenant_id IN (${placeholders})
           AND primary_website IS NOT NULL AND TRIM(primary_website) <> ''`
      ).run(now, ...tenantIds) as any;
      result.websiteSeedsCleared += Number(cleared?.changes ?? 0);
    }
  }
  createContextLogger(baseLogger).warn(
    { userId, ...result },
    'Pre-hijack claim: purged persistence planted while account was unverified',
  );
  return result;
}
