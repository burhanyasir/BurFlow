/**
 * Owner-power gates shared by dashboard pages. These mirror the server
 * role gates exactly, so a button is only offered when the API will
 * actually complete the action — never a dead button that 403s.
 *
 * - Bulk leads/conversations export: GET /leads/export and
 *   GET /conversations/export are adminOrOwner (bulk visitor PII).
 * - Team member removal: DELETE /team/members/:id is ownerOnly and
 *   refuses removing yourself or the workspace owner.
 * - Workspace config (business info + connected records): knowledge
 *   documents/monitoring/unanswered reads, document delete/retry,
 *   website scan + schedule, gap convert, knowledge tester, and
 *   data-source create/test/sync/delete are all adminOrOwner, while
 *   /dashboard/knowledge and /dashboard/data-sources open for every
 *   role. Kept separate from the export gate so the two powers can
 *   diverge without silently changing each other.
 */

import {
  visitorSourceLabel, visitorPageLabel, visitorJourneyLabel, visitorDwellLabel,
} from './visitor-labels-core.ts';
import { visitorListCoverageNote } from './visitor-insights-core.ts';


export function canExportDashboardData(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export function canManageWorkspaceConfig(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Widget/chat setup: POST /widget/token, GET /widget/owner-config,
 * PUT/PATCH /widget/config and POST /widget/verify-install all check
 * ['admin','owner'] server-side (routes/widget.ts, DB role via
 * effectiveRole), while /dashboard/widget opens for every role.
 * Mirror the gate so a viewer/support_agent member never gets dead
 * Save / Save domains / Pause buttons or Retry panels that always
 * 403 (dash0432). Kept separate from the workspace-config gate so
 * the two powers can diverge without silently changing each other.
 */
export function canManageWidgetConfig(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Onboarding wizard: every write it makes is owner/admin server-side
 * (PUT /tenants/:id DB-role owner/admin; knowledge upload/faq/crawl
 * adminOrOwner; widget token/config/verify-install ['admin','owner'];
 * PUT /onboarding/progress, complete/skip-step and seed-demo-data
 * adminGate), while /dashboard/onboarding opens for every role.
 * Mirror the gate so a viewer/support_agent member never walks the
 * wizard into 403s — or, with the findByOwner tenants list empty for
 * an invited member, into createWorkspace minting a new workspace
 * and swapping their session token (dash0632). Kept separate from
 * the widget/workspace-config gates so the powers can diverge.
 */
export function canRunOnboarding(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Visitor funnel read: GET /api/analytics/visitor-funnel is
 * staffOrAbove server-side (revenue totals ride the payload,
 * security7), while Home/Results open for every role. Mirror the
 * gate so a viewer member never gets a permanent load-error panel
 * with a Retry button that always 403s (dash0353).
 */
export function canViewVisitorFunnel(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'support_agent';
}

export function canRemoveTeamMember(input: {
  actorRole: string | null | undefined;
  actorId: string | null | undefined;
  memberUserId: string | null | undefined;
  memberRole: string | null | undefined;
}): boolean {
  if (input.actorRole !== 'owner') return false;
  if (input.memberRole === 'owner') return false;
  if (input.actorId && input.memberUserId && input.actorId === input.memberUserId) return false;
  return true;
}

export interface ExportHeaders {
  total?: string | null;
  returned?: string | null;
  truncated?: string | null;
  /** Conversations whose messages hit the per-conversation cap
   *  (dash0453); absent/0 = no message-level cut. */
  messagesTruncated?: string | null;
  messagesPerConversationLimit?: string | null;
}

export interface OwnerVisitorSection {
  title: string;
  rows: { label: string; value: number; display: string }[];
  /** "Showing the top N of M …" when the presentation cut hid
   *  rows (dash0953); null/absent when the list is complete. */
  note?: string | null;
  /** Row labels are page paths/journeys, not prose — the renderer
   *  bidi-isolates them per segment (fe0453). Dwell prose omits it. */
  path?: boolean;
}

/**
 * "Where they came from" rows for the platform owner view — same
 * human source labels the tenant VisitorInsights shows, never the
 * raw bucket ("direct"/"google"). Only recorded, non-zero rows.
 */
export function ownerVisitorSourceRows(visitors: any): { label: string; value: number; display: string }[] {
  if (!visitors || typeof visitors !== 'object') return [];
  return (Array.isArray(visitors.sources) ? visitors.sources : [])
    .filter((s: any) => s && s.sessions > 0)
    .slice(0, 5)
    .map((s: any) => ({
      label: visitorSourceLabel(s.source),
      value: s.sessions,
      display: s.sharePct != null ? `${s.sessions} · ${s.sharePct}%` : String(s.sessions),
    }));
}

/**
 * "Pages they opened most" rows for the platform owner view — the
 * home path reads "Home page" exactly as on the tenant panel.
 * Only recorded, non-zero rows.
 */
export function ownerVisitorTopPathRows(visitors: any): { label: string; value: number; display: string }[] {
  if (!visitors || typeof visitors !== 'object') return [];
  return (Array.isArray(visitors.topPaths) ? visitors.topPaths : [])
    .filter((t: any) => t && t.views > 0)
    .slice(0, 5)
    .map((t: any) => ({
      label: visitorPageLabel(t.path),
      value: t.views,
      display: `${t.views} views · ${t.sessions} visits`,
    }));
}

/** Coverage note for the owner top-paths cut (dash0953). */
export function ownerVisitorTopPathNote(visitors: any): string | null {
  if (!visitors || typeof visitors !== 'object') return null;
  const shipped = (Array.isArray(visitors.topPaths) ? visitors.topPaths : [])
    .filter((t: any) => t && t.views > 0).length;
  return visitorListCoverageNote(
    Math.min(shipped, 5), shipped, visitors.topPathsTotal, 'most-viewed pages',
    visitors.topPathsTruncated === true,
  );
}

/** Coverage note for the owner sources cut (dash0953); the total
 *  is the shipped source-group count, as on the tenant panel. */
export function ownerVisitorSourceNote(visitors: any): string | null {
  if (!visitors || typeof visitors !== 'object') return null;
  const shipped = (Array.isArray(visitors.sources) ? visitors.sources : [])
    .filter((x: any) => x && x.sessions > 0).length;
  return visitorListCoverageNote(
    Math.min(shipped, 5), shipped, visitors.sourcesTotalGroups, 'visitor sources',
  );
}

/**
 * Page-from/to, time-stayed and journey sections for the platform
 * owner visitor view. The owner visitors route returns the same full
 * summary the tenant VisitorInsights renders; these sections keep the
 * platform view at parity instead of dropping those signals. Only
 * recorded, non-zero rows appear — nothing is invented for an empty
 * summary.
 */
export function ownerVisitorDetailSections(visitors: any): OwnerVisitorSection[] {
  if (!visitors || typeof visitors !== 'object') return [];
  const pageRows = (pages: any) => (Array.isArray(pages) ? pages : [])
    .filter((p: any) => p && p.sessions > 0)
    .slice(0, 5)
    .map((p: any) => ({
      label: visitorPageLabel(p.path),
      value: p.sessions,
      display: String(p.sessions),
    }));
  const shippedCount = (pages: any) => (Array.isArray(pages) ? pages : [])
    .filter((x: any) => x && x.sessions > 0).length;
  const noteProp = (note: string | null) => (note ? { note } : {});
  const sections: OwnerVisitorSection[] = [
    {
      title: 'First page they landed on', rows: pageRows(visitors.entryPages), path: true,
      ...noteProp(visitorListCoverageNote(
        Math.min(shippedCount(visitors.entryPages), 5), shippedCount(visitors.entryPages),
        visitors.entryPagesTotal, 'entry pages', visitors.journeysTruncated === true,
      )),
    },
    {
      title: 'How long they stayed on a page',
      rows: (Array.isArray(visitors.dwellBuckets) ? visitors.dwellBuckets : [])
        .filter((d: any) => d && d.exits > 0)
        .map((d: any) => ({
          label: visitorDwellLabel(d.bucket),
          value: d.exits,
          display: d.sharePct != null ? `${d.exits} · ${d.sharePct}%` : String(d.exits),
        })),
    },
    {
      title: 'Last page before leaving', rows: pageRows(visitors.exitPages), path: true,
      ...noteProp(visitorListCoverageNote(
        Math.min(shippedCount(visitors.exitPages), 5), shippedCount(visitors.exitPages),
        visitors.exitPagesTotal, 'exit pages', visitors.journeysTruncated === true,
      )),
    },
    {
      title: 'Common journeys',
      rows: (Array.isArray(visitors.topJourneys) ? visitors.topJourneys : [])
        .filter((j: any) => j && j.sessions > 0)
        .slice(0, 4)
        .map((j: any) => ({ label: visitorJourneyLabel(j.journey), value: j.sessions, display: String(j.sessions) })),
      path: true,
      ...noteProp(visitorListCoverageNote(
        Math.min(shippedCount(visitors.topJourneys), 4), shippedCount(visitors.topJourneys),
        visitors.topJourneysTotal, 'journeys', visitors.journeysTruncated === true,
      )),
    },
  ];
  return sections.filter((s) => s.rows.length > 0);
}

/**
 * Bought disclosure for the platform owner visitor view — the same
 * honesty the tenant VisitorInsights note carries, so an empty order
 * feed never reads as "no sales" and an external checkout staying at
 * zero is explained. Returns null exactly when no Bought row shows
 * (known booking/SaaS summary, or unknown kind with nothing
 * recorded), so the note can never leak a store signal across types.
 */
export function ownerBoughtNote(visitors: any): string | null {
  if (!visitors || typeof visitors !== 'object') return null;
  const feed = visitors.orderFeed;
  if (!feed) return null;
  const purchase = Array.isArray(visitors.engagementFunnel?.stages)
    ? visitors.engagementFunnel.stages.find((s: any) => s?.type === 'purchase')?.count ?? 0
    : 0;
  if (feed.businessKind !== 'store' && !(purchase > 0)) return null;
  const orders = Number(feed.orders) || 0;
  const bought = orders > 0
    ? `“Bought” counts ${orders} order${orders === 1 ? '' : 's'} reported in the last 30 days plus sales recorded on leads.`
    : '“Bought” counts orders the store reports to BurFlow plus sales recorded on leads — no orders were reported in the last 30 days, so real orders may be higher until the store connects its order feed.';
  if (feed.businessKind !== 'store') return bought;
  return 'Cart and checkout are detected only on pages where BurFlow chat is installed. '
    + 'If checkout happens on another site — for example Shopify’s own checkout page — '
    + `BurFlow cannot see it, so “Reached checkout” can stay at zero even when people buy. ${bought}`;
}

/**
 * Coverage note for the owner usage list (dash0553-dec29). The
 * panel requests the 8 businesses closest to their chat limit;
 * GET /owner/usage ships total / nearLimit (>=80%) / overLimit
 * (>=100%) over every business beside that page (dash1753), but
 * the panel dropped all three — past 8 businesses the rows read
 * as the whole platform and businesses already over their limit
 * (agent stopped answering, plan override waiting) were invisible
 * with no sign they exist. Name the cut with the exact shipped
 * counts; a complete list stays silent, and a legacy/corrupt
 * payload invents nothing (unusable near/over counts are omitted,
 * an unproven cut claims nothing).
 */
export function ownerUsageCoverageNote(
  shown: number,
  total: number | null | undefined,
  nearLimit: number | null | undefined,
  overLimit: number | null | undefined,
): string | null {
  if (!Number.isInteger(shown) || shown <= 0) return null;
  if (typeof total !== 'number' || !Number.isInteger(total) || total <= shown) return null;
  const base = `Showing the ${shown} closest to their limit of ${total.toLocaleString('en-US')} businesses.`;
  const countsUsable =
    typeof nearLimit === 'number' && Number.isInteger(nearLimit)
    && typeof overLimit === 'number' && Number.isInteger(overLimit)
    && overLimit >= 0 && nearLimit >= overLimit && nearLimit <= total;
  if (!countsUsable || nearLimit === 0) return base;
  return `${base} ${nearLimit.toLocaleString('en-US')} ${nearLimit === 1 ? 'is' : 'are'} at 80% or more of their chat limit`
    + `${overLimit > 0 ? `, ${overLimit.toLocaleString('en-US')} over the limit` : ''} — businesses past this list are not shown.`;
}

/**
 * Coverage note for Manual Billing's business list
 * (dash1253-dec29). GET /owner/tenants caps limit at 100, newest
 * first, and ships the full total; its ?search= scans every tenant
 * server-side (dash1753). The page used to drop the total and
 * search only the loaded 100 in the browser, so past 100 businesses
 * an older customer was unreachable for a manual plan change and
 * searching for them falsely read as no match. Name the cut with
 * the exact shipped total; a complete list stays silent, and a
 * legacy/corrupt total invents nothing.
 */
export function manualBillingTenantCoverageNote(
  shown: number,
  total: number | null | undefined,
  searching: boolean,
): string | null {
  if (!Number.isInteger(shown) || shown <= 0) return null;
  if (typeof total !== 'number' || !Number.isInteger(total) || total <= shown) return null;
  return searching
    ? `Showing ${shown} of ${total.toLocaleString('en-US')} matching businesses — narrow the search to see the rest.`
    : `Showing the newest ${shown} of ${total.toLocaleString('en-US')} businesses — search by name, email, or tenant ID to reach an older business.`;
}

/**
 * Server query for the main Owner panel's business list
 * (dash1453-dec29). GET /owner/tenants already scans every tenant
 * for ?search=/?plan=/?status=/?sort= (dash1753) and caps the page
 * at 100, but the panel loaded the newest 100 unfiltered and
 * searched/filtered/sorted that page in the browser — past 100
 * businesses an older customer was unreachable for plan
 * override/extend/rename/delete and the Signups deep link read as
 * no match. Blank filters and the default sort stay off the wire so
 * the unfiltered fast path is unchanged.
 */
export interface OwnerTenantListFilters {
  search?: string;
  plan?: string;
  status?: string;
  sort?: string;
}

export function ownerTenantsQuery(filters: OwnerTenantListFilters): string {
  const parts = ['limit=100'];
  const search = (filters.search || '').trim();
  if (search) parts.push(`search=${encodeURIComponent(search)}`);
  if (filters.plan) parts.push(`plan=${encodeURIComponent(filters.plan)}`);
  if (filters.status) parts.push(`status=${encodeURIComponent(filters.status)}`);
  if (filters.sort && filters.sort !== 'newest') parts.push(`sort=${encodeURIComponent(filters.sort)}`);
  return `/tenants?${parts.join('&')}`;
}

/**
 * OwnerPowers picker options (dash2253-dec29): the visitor picker
 * and the unmatched-payment picker run their own server search
 * (ownerTenantsQuery above) instead of inheriting the main list's
 * newest-100/filtered page. A business already chosen in either
 * picker must stay in the options when a later search narrows past
 * it — otherwise the select silently blanks and a payment could be
 * applied to a re-picked business the owner never meant. Fresh
 * options win on name; selected extras append once, blanks dropped.
 */
export interface OwnerPickerTenant { id: string; name: string }

export function mergeOwnerPickerTenants(
  options: OwnerPickerTenant[],
  selected: OwnerPickerTenant[],
): OwnerPickerTenant[] {
  const seen = new Set(options.map((t) => t.id));
  const extras = selected.filter((t) => t.id && !seen.has(t.id));
  return extras.length ? [...options, ...extras] : options;
}

/** True when the list query narrows/sorts beyond the newest page. */
export function ownerTenantListFiltered(filters: OwnerTenantListFilters): boolean {
  return Boolean(
    (filters.search || '').trim() || filters.plan || filters.status
    || (filters.sort && filters.sort !== 'newest'),
  );
}

/**
 * Coverage note for the Owner panel business list (dash1453-dec29):
 * the page caps at 100 rows, so name the exact cut against the
 * shipped total — newest when unfiltered, matching when the server
 * filtered. Complete lists stay silent; legacy/corrupt totals
 * invent nothing.
 */
export function ownerTenantListCoverageNote(
  shown: number,
  total: number | null | undefined,
  filtered: boolean,
): string | null {
  if (!Number.isInteger(shown) || shown <= 0) return null;
  if (typeof total !== 'number' || !Number.isInteger(total) || total <= shown) return null;
  return filtered
    ? `Showing ${shown} of ${total.toLocaleString('en-US')} matching businesses — narrow the search or filters to see the rest.`
    : `Showing the newest ${shown} of ${total.toLocaleString('en-US')} businesses — search or filter to reach an older business.`;
}

/**
 * Coverage note for the owner inbox visitor-chat transcript
 * (dash1353-dec29). GET /support/agent-conversations/:id/messages
 * ships the latest 100 messages plus the exact total; it used to
 * ship the OLDEST 100 with no total, so past 100 messages the owner
 * replying there never saw the visitor's latest message while the
 * header claimed the full count. Name the cut with the exact
 * shipped total; a complete transcript stays silent, and a
 * legacy/corrupt total invents nothing.
 */
export function ownerTranscriptCoverageNote(
  shown: number,
  total: number | null | undefined,
): string | null {
  if (!Number.isInteger(shown) || shown <= 0) return null;
  if (typeof total !== 'number' || !Number.isInteger(total) || total <= shown) return null;
  return `Showing the latest ${shown} of ${total.toLocaleString('en-US')} messages — earlier messages in this chat are not shown here.`;
}

/** Honest completion message from the server's X-Export-* headers. */
export function exportResultMessage(kind: 'leads' | 'conversations', headers: ExportHeaders): string {
  const label = kind === 'leads' ? 'Leads' : 'Conversations';
  const total = Number(headers.total);
  const returned = Number(headers.returned);
  // dash0453: a conversations export can be complete at the record
  // level yet still cut messages past the per-conversation cap
  // (oldest kept, newest dropped) — that cut is named too, and
  // both cuts can apply at once. A missing/garbage count invents
  // nothing; 0 is a measured no-cut and stays silent.
  const cutConversations = Number(headers.messagesTruncated);
  const messageLimit = Number(headers.messagesPerConversationLimit);
  const messageNote = kind === 'conversations'
    && Number.isInteger(cutConversations) && cutConversations > 0
    ? ` ${cutConversations} conversation${cutConversations === 1 ? '' : 's'} had more than ${
      Number.isInteger(messageLimit) && messageLimit > 0 ? messageLimit : 'the per-conversation limit of'
    } messages — only the first ${
      Number.isInteger(messageLimit) && messageLimit > 0 ? messageLimit : 'ones'
    } of each are in this file, so their newest messages are missing.`
    : '';
  if (headers.truncated === 'true' && Number.isFinite(total) && Number.isFinite(returned)) {
    return `${label} export downloaded — ${returned} of ${total} records (export limit reached, oldest records are not in this file).${messageNote}`;
  }
  if (Number.isFinite(returned) && headers.returned != null && headers.returned !== '') {
    return `${label} export downloaded — ${returned} record${returned === 1 ? '' : 's'}.${messageNote}`;
  }
  return `${label} export downloaded.${messageNote}`;
}

export interface CalendarHeaders {
  truncated?: string | null;
  skipped?: string | null;
}

/**
 * Honest completion message from the calendar route's
 * X-Scan-Truncated / X-Calendar-Skipped headers (sup0632): a bulk
 * .ics past the bounded lead scan misses the oldest confirmed
 * bookings/demos, and bookings with no usable date/time are left
 * out of the file — neither may pose as a complete download.
 * Absent headers (single-booking file) claim nothing either way.
 */
export function calendarResultMessage(
  noun: 'bookings' | 'demos',
  headers: CalendarHeaders,
): string {
  const singular = noun === 'demos' ? 'demo' : 'booking';
  const parts = ['Calendar file downloaded.'];
  if (headers.truncated === 'true') {
    parts.push(
      `It covers your newest leads only — older confirmed ${noun} past the scan limit are not included.`,
    );
  }
  const skipped = Number(headers.skipped);
  if (Number.isFinite(skipped) && skipped > 0) {
    parts.push(
      `${skipped} ${skipped === 1 ? singular : noun} without a usable date/time ${skipped === 1 ? 'was' : 'were'} left out of this file.`,
    );
  }
  return parts.join(' ');
}

/**
 * Every lead-score reason, cleaned (dash1653). explainLeadScore
 * always pushes qualification, intent and contact first, then the
 * conditional owner signals (booking/demo requested, recorded
 * revenue, pipeline stage, follow-up overdue, freshness decay) —
 * slicing to the first 3 hid exactly those signals, with no cut
 * disclosure. The list is short (<=8 short phrases), so the honest
 * view is all of it; corrupt/legacy entries drop, nothing invented.
 */
export function leadScoreReasonsView(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  return reasons
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map((r) => r.trim());
}
