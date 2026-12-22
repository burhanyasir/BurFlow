/**
 * Owner-power gates shared by dashboard pages. These mirror the server
 * role gates exactly, so a button is only offered when the API will
 * actually complete the action — never a dead button that 403s.
 *
 * - Bulk leads/conversations export: GET /leads/export and
 *   GET /conversations/export are adminOrOwner (bulk visitor PII).
 * - Team member removal: DELETE /team/members/:id is ownerOnly and
 *   refuses removing yourself or the workspace owner.
 */

import {
  visitorSourceLabel, visitorPageLabel, visitorJourneyLabel, visitorDwellLabel,
} from './visitor-labels-core';


export function canExportDashboardData(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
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
}

export interface OwnerVisitorSection {
  title: string;
  rows: { label: string; value: number; display: string }[];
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
  const sections: OwnerVisitorSection[] = [
    { title: 'First page they landed on', rows: pageRows(visitors.entryPages) },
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
    { title: 'Last page before leaving', rows: pageRows(visitors.exitPages) },
    {
      title: 'Common journeys',
      rows: (Array.isArray(visitors.topJourneys) ? visitors.topJourneys : [])
        .filter((j: any) => j && j.sessions > 0)
        .slice(0, 4)
        .map((j: any) => ({ label: visitorJourneyLabel(j.journey), value: j.sessions, display: String(j.sessions) })),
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

/** Honest completion message from the server's X-Export-* headers. */
export function exportResultMessage(kind: 'leads' | 'conversations', headers: ExportHeaders): string {
  const label = kind === 'leads' ? 'Leads' : 'Conversations';
  const total = Number(headers.total);
  const returned = Number(headers.returned);
  if (headers.truncated === 'true' && Number.isFinite(total) && Number.isFinite(returned)) {
    return `${label} export downloaded — ${returned} of ${total} records (export limit reached, oldest records are not in this file).`;
  }
  if (Number.isFinite(returned) && headers.returned != null && headers.returned !== '') {
    return `${label} export downloaded — ${returned} record${returned === 1 ? '' : 's'}.`;
  }
  return `${label} export downloaded.`;
}
