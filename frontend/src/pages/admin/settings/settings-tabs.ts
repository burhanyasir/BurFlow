/**
 * Settings tab identity + URL mapping.
 *
 * Tabs are deep-linkable as /dashboard/settings?tab=<slug>. The URL is the
 * source of truth for the active tab (see SettingsPage), so back/forward,
 * pasted links, and in-app navigation to a tab link all land on the same tab.
 * Legacy links that used the raw label (?tab=Team%20Members) still resolve.
 */

export const SETTINGS_TABS = [
  'Workspace', 'Branding', 'Team Members', 'API Keys', 'Webhooks',
  'Billing', 'Security', 'Notifications', 'Accessibility', 'Audit Logs', 'Danger Zone',
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const DEFAULT_SETTINGS_TAB: SettingsTab = 'Workspace';

export function settingsTabSlug(tab: SettingsTab): string {
  return tab.toLowerCase().replace(/\s+/g, '-');
}

/** Resolve a ?tab= value (slug or legacy label, any case) to a tab. */
export function parseSettingsTab(param: string | null | undefined): SettingsTab {
  if (!param) return DEFAULT_SETTINGS_TAB;
  const normalized = param.trim().toLowerCase().replace(/[\s_]+/g, '-');
  for (const tab of SETTINGS_TABS) {
    if (settingsTabSlug(tab) === normalized) return tab;
  }
  return DEFAULT_SETTINGS_TAB;
}

/** True when the param names a real tab (so unknown values can be cleaned). */
export function isKnownSettingsTabParam(param: string | null | undefined): boolean {
  if (!param) return false;
  const normalized = param.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return SETTINGS_TABS.some((tab) => settingsTabSlug(tab) === normalized);
}

/**
 * Owner-facing tab labels and visual grouping. Display only: tab ids,
 * slugs, and ?tab= routes above are unchanged, so existing links and
 * handlers keep working. Everyday settings come first; developer tools
 * sit under "Advanced".
 */
// 'Notifications' keeps its tab id/slug (?tab=notifications) for
// existing links; it only ever controlled lead alerts, so it is
// labelled 'Alert preferences' everywhere the owner sees it.
export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  'Workspace': 'Your business',
  'Branding': 'Appearance',
  'Team Members': 'Team',
  'Notifications': 'Alert preferences',
  'Billing': 'Billing',
  'Security': 'Security',
  'Accessibility': 'Accessibility',
  'API Keys': 'API keys',
  'Webhooks': 'Webhooks',
  'Audit Logs': 'Audit logs',
  'Danger Zone': 'Danger zone',
};

export const SETTINGS_TAB_GROUPS: ReadonlyArray<{
  label: string | null;
  tabs: readonly SettingsTab[];
}> = [
  {
    label: null,
    tabs: ['Workspace', 'Branding', 'Team Members', 'Notifications', 'Billing', 'Security', 'Accessibility'],
  },
  {
    label: 'Advanced',
    tabs: ['API Keys', 'Webhooks', 'Audit Logs', 'Danger Zone'],
  },
];

/** Tabs in the order they are shown (and reached by arrow keys). */
export const SETTINGS_TABS_IN_DISPLAY_ORDER: readonly SettingsTab[] =
  SETTINGS_TAB_GROUPS.flatMap((group) => group.tabs);
