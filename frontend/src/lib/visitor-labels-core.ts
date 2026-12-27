/**
 * Human labels for visitor-behaviour signals, shared by the tenant
 * VisitorInsights panel and the platform OwnerPowers view so the same
 * business never reads differently on the two surfaces ("direct" vs
 * "Typed the address / bookmark", "/" vs "Home page"). Unknown
 * buckets/paths pass through unchanged — a new source is shown as
 * recorded, never renamed into something it is not.
 */

const SOURCE_LABELS: Record<string, string> = {
  direct: 'Typed the address / bookmark',
  google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo',
  facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok',
  youtube: 'YouTube', x: 'X (Twitter)', linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp', email: 'Email', newsletter: 'Newsletter',
  search: 'Search', social: 'Social media', campaign: 'Campaign link',
  referral: 'Another website', unknown: 'Not recorded',
};

const DWELL_LABELS: Record<string, string> = {
  '<10s': 'Under 10 seconds', '10-30s': '10–30 seconds',
  '30-60s': '30–60 seconds', '60-180s': '1–3 minutes', '180s+': 'Over 3 minutes',
};

export function visitorSourceLabel(source: string | null | undefined): string {
  if (!source) return 'Not recorded';
  return SOURCE_LABELS[source] || source;
}

export function visitorPageLabel(path: string | null | undefined): string {
  if (!path || path === '/') return 'Home page';
  return path;
}

/** Journey strings are server-joined paths (" / → /cart"); label each leg. */
export function visitorJourneyLabel(journey: string | null | undefined): string {
  if (!journey) return '';
  return journey.split(' → ').map((leg) => visitorPageLabel(leg.trim())).join(' → ');
}

/**
 * Split a path/journey label into segments and separators, logical
 * order, for bidi-isolated rendering (fe0453). A path is URL-ordered
 * (segment 1 leftmost) even when its slugs are Arabic: rendered as
 * one plain string in the LTR dashboard, the slash/arrow between two
 * RTL runs joins the RTL level and the segments/legs visually swap
 * (/منتجات/السلة reads as the reverse path, an Arabic→Arabic
 * journey runs backwards under a right-pointing arrow). dir="ltr"
 * alone cannot fix that — neutrals between two RTL runs still
 * resolve RTL — so the renderer wraps each non-separator segment in
 * its own <bdi> inside an LTR container: segment order stays URL
 * order, each Arabic segment still reads RTL internally, and the
 * label string itself (title/aria/export) carries no bidi marks.
 */
export function pathLabelSegments(
  label: string,
): { text: string; separator: boolean }[] {
  if (!label) return [];
  return label
    .split(/(\s*→\s*|\/)/)
    .filter((part) => part !== '')
    .map((part) => ({
      text: part,
      separator: part === '/' || /^\s*→\s*$/.test(part),
    }));
}

export function visitorDwellLabel(bucket: string | null | undefined): string {
  if (!bucket) return '';
  return DWELL_LABELS[bucket] || bucket;
}
