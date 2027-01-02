import { useState, useEffect, useCallback, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { Badge } from '../../../components/premium/Badge';
import { Skeleton } from '../../../components/premium/Skeleton';
import { PageHead, Panel, DashButton } from '../../../components/dash/ui';
import { AlertTriangle, ClipboardList, KeyRound, Link2, Users } from 'lucide-react';
import { Input } from '../../../components/ui/Input';
import { Select } from '../../../components/ui/Select';
import { Switch } from '../../../components/ui/Switch';
import { apiClient } from '../../../lib/api-client';
import { useToast } from '../../../components/ui/Toast';
import { useAuth } from '../../../lib/auth-context';
import { canRemoveTeamMember } from '../../../lib/owner-powers-core';
import { cn } from '../../../utils/cn';
import { progressAttrs } from '../../../hooks/progressCore';
import { safeHexColor, safeImageUrl } from '../../../lib/branding-safe';
import {
  SETTINGS_LANGUAGE_OPTIONS, settingsLanguageChoice,
  tenantLoadErrorKind, isTransientTenantLoadError, tenantSectionLoadGate,
  type TenantLoadErrorKind,
} from '../../../lib/settings-tenant-core';
import { toCsv } from '../../../lib/csv';
import { AUDIT_SEARCH_DEBOUNCE_MS, isLatestAuditRequest } from '../../../lib/audit-log-search-core';
import {
  SETTINGS_TABS_IN_DISPLAY_ORDER, SETTINGS_TAB_GROUPS, SETTINGS_TAB_LABELS,
  DEFAULT_SETTINGS_TAB, isKnownSettingsTabParam,
  parseSettingsTab, settingsTabSlug, type SettingsTab,
} from './settings-tabs';
import {
  DEFAULT_DISPLAY_PREFERENCES, applyDisplayPreferences, initDisplayPreferences,
  saveDisplayPreferences, updateDisplayPreference, type DisplayPreferences,
} from '../../../lib/display-preferences';

// Shown (and arrow-keyed) in owner order; tab ids/routes are unchanged.
const TABS = SETTINGS_TABS_IN_DISPLAY_ORDER;

// Semantic-token card (bg-surface / text-foreground / border-hairline) used
// across every settings section instead of the old hard-coded dark glass.
function SettingsCard({ children, className = '' }: { children: ReactNode; padding?: string; className?: string }) {
  // Command Centre Panel, same as every other section.
  return <Panel className={className}>{children}</Panel>;
}
function SettingsCardHeader({ children }: { children: ReactNode }) {
  return <div className="mb-4 flex flex-wrap items-center justify-between gap-3">{children}</div>;
}
function SettingsCardTitle({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('text-[15px] font-bold tracking-tight text-foreground', className)}>{children}</h2>;
}
function SettingsCardContent({ children }: { children: ReactNode }) {
  return <div className="min-w-0">{children}</div>;
}
function SettingsEmpty({ icon, title, description, primaryAction }: {
  icon: ReactNode; title: string; description: string;
  primaryAction?: { label: string; onClick: () => void };
}) {
  return (
    <div className="rounded-3xl border border-dashed border-hairline bg-surface-2/50 px-5 py-8 text-center">
      <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-ember-soft text-primary">{icon}</span>
      <h3 className="mt-4 text-base font-semibold text-foreground">{title}</h3>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
      {primaryAction && (
        <div className="mt-4"><DashButton size="sm" onClick={primaryAction.onClick}>{primaryAction.label}</DashButton></div>
      )}
    </div>
  );
}

type Tab = SettingsTab;

// Chat language options are exactly the 26 locales the widget UI ships
// (engine/packages/widget i18n), Arabic/Urdu labelled right-to-left
// (RTL) and listed right after Auto — the same list as the "Chat on
// your website" editor. Settings previously offered a partial
// 8-language list with no RTL label, so the RTL selector read as
// missing. 'en' is stored as the default and means auto: the widget
// follows each visitor's language with English fallback (see
// resolvePublicLocale server-side). Languages the widget cannot
// render (ja/zh/ko were offered here before) are not listed — a
// control that cannot take effect must not be offered.
// There is deliberately no timezone control: nothing read the stored
// value (bookings use the visitor's timezone, dashboard dates the
// browser's), so the select was removed rather than kept as decoration.
const LANGUAGES = SETTINGS_LANGUAGE_OPTIONS;

// Category values map to the backend's resourceType filter. Only
// categories the audit log actually records are offered (dash0553):
// the sole writers are the API-key and webhook routes, so a
// Workspace/Team/Billing/Security option could never match a row
// and read as "nothing happened" for events never captured.
const EVENT_TYPE_OPTIONS = [
  { value: 'all', label: 'All Events' },
  { value: 'api_key', label: 'API Keys' },
  { value: 'webhook', label: 'Webhooks' },
];

// Only events the API actually dispatches. The backend still accepts older
// event names on existing webhooks, but they are never emitted, so offering
// them here would promise deliveries that never happen.
const WEBHOOK_EVENTS = ['lead.captured', 'lead.qualified'];

// Labels match what the API actually enforces (2026-12-21): read = chat
// history/events, write = send messages + create data, admin = write plus
// pipeline admin/knowledge APIs. Workspace management itself always
// requires a dashboard login — no API key can do it.
const API_KEY_PERMISSIONS = [
  { value: 'read', label: 'Read — view chat history and events' },
  { value: 'write', label: 'Write — send messages and create data' },
  { value: 'admin', label: 'Admin — write plus admin/knowledge APIs' },
];

interface TeamMember {
  id: string; userId?: string; name: string; email: string; role: string; status: string;
  joinedAt: string;
}

interface ApiKey {
  id: string; name: string; prefix: string; createdAt: string;
  lastUsedAt: string | null; status: string; permissions: string[];
}

interface Webhook {
  id: string; url: string; events: string[]; isActive: boolean;
  createdAt: string; lastSuccessAt?: string | null; lastFailureAt?: string | null;
  consecutiveFailures?: number;
}

interface Invoice {
  // API rows carry paidAt/periodStart, not `date` (rendering `date`
  // showed "Invalid Date").
  id: string; paidAt?: string | null; periodStart?: string; amount: number; currency: string; status: string;
}

interface CurrentPlan {
  // Mirrors GET /billing/current (planId/planName are canonical; name/price/
  // interval are display fields the API also returns).
  planId?: string; planName?: string;
  id?: string; name?: string; price?: number; currency?: string; interval?: string;
  whopMembershipId?: string | null;
  status?: string; currentPeriodEnd?: string | null; cancelledAt?: string | null;
  features: string[];
  conversationsLimit: number; conversationsUsed: number;
  documentsLimit: number; documentsUsed: number;
}

interface AuditLog {
  id: string; timestamp: string; user: string; action: string;
  resource: string; details: string;
}

type TenantSettings = Record<string, any>;

interface TenantRecord {
  id: string; name: string; slug: string; settings: TenantSettings;
}

async function fetchTenant(tenantId: string): Promise<TenantRecord> {
  // One retry on a transient failure only (cold-wake timeout, gateway
  // 502/503, network drop): the first settings load after the API has
  // slept used to fail outright — toast over an empty Appearance form.
  // Access/other errors are never retried; they surface inline with a
  // Retry button (TenantLoadError) instead of an empty editable form.
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await apiClient.get<{ tenant: TenantRecord }>(`/tenants/${encodeURIComponent(tenantId)}`);
      if (!res.tenant || typeof res.tenant !== 'object') {
        throw new Error('Business details response was incomplete');
      }
      const settings = res.tenant.settings;
      return {
        ...res.tenant,
        settings: settings && typeof settings === 'object' && !Array.isArray(settings)
          ? settings : {},
      };
    } catch (err) {
      if (attempt === 0 && isTransientTenantLoadError(err)) {
        await new Promise(r => setTimeout(r, 1200));
        continue;
      }
      throw err;
    }
  }
}

/** Inline load failure for the tenant-backed sections: an honest
 *  error with Retry, never an empty form that looks like lost data.
 *  Access failures say retrying will not help. */
function TenantLoadError({ title, kind, onRetry }: {
  title: string; kind: TenantLoadErrorKind; onRetry: () => void;
}) {
  return (
    <SettingsEmpty
      icon={<AlertTriangle className="size-6" />}
      title={title}
      description={kind === 'access'
        ? 'Your account does not have access to these settings for this workspace, so they cannot be shown or changed here. Nothing was changed — ask the workspace owner if you need access.'
        : kind === 'no-workspace'
          ? 'No workspace is linked to this session, so there are no settings to show or change here. Nothing was changed — reload the page, and sign in again if it keeps happening.'
          : 'This is a loading error, not empty settings — your saved details were not changed. Editing stays paused until they load, so defaults can never overwrite them.'}
      primaryAction={kind === 'access' ? undefined
        : kind === 'no-workspace'
          ? { label: 'Reload page', onClick: () => window.location.reload() }
          : { label: 'Retry', onClick: onRetry }}
    />
  );
}

/**
 * PUT /tenants/:id replaces the whole settings object, so every section save
 * must merge into the freshly-fetched settings — otherwise saving one tab
 * wipes the others (branding, business profile, widget config, ...).
 * `name` is only sent when the caller explicitly passes it (Workspace tab).
 */
async function saveMergedSettings(
  tenantId: string,
  patch: (current: TenantSettings) => TenantSettings,
  name?: string,
): Promise<void> {
  const current = await fetchTenant(tenantId);
  await apiClient.put(`/tenants/${encodeURIComponent(tenantId)}`, {
    ...(name !== undefined ? { name } : {}),
    settings: { ...current.settings, ...patch(current.settings) },
  });
}

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL is the source of truth for the active tab: deriving it (instead
  // of seeding state once) keeps back/forward, pasted deep links, and in-app
  // navigation to ?tab=... in sync while this page stays mounted. The page
  // renders inside DashboardLayout, so sidebar/topbar/logout/mobile nav are
  // always present — settings is not a nav trap.
  const tabParam = searchParams.get('tab');
  const activeTab = parseSettingsTab(tabParam);
  const setActiveTab = (tab: Tab) => {
    if (tab === activeTab) return;
    // Push (not replace) so Back returns to the previous tab; preserve any
    // other query params instead of wiping them.
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (tab === DEFAULT_SETTINGS_TAB) next.delete('tab');
      else next.set('tab', settingsTabSlug(tab));
      return next;
    });
  };
  // Clean an unknown ?tab= value out of the URL without adding history.
  useEffect(() => {
    if (tabParam !== null && !isKnownSettingsTabParam(tabParam)) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('tab');
        return next;
      }, { replace: true });
    }
  }, [tabParam, setSearchParams]);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    setActiveTab(TABS[next]);
    tabRefs.current[next]?.focus();
  };

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl">
        <PageHead title="Settings" sub="Your business details, appearance, team, notifications, billing and security — with advanced tools at the end if you ever need them." />

        <div className="mb-8">
          <div className="flex flex-wrap gap-x-1 gap-y-1 border-b border-hairline pb-px" role="tablist" aria-label="Settings sections">
            {SETTINGS_TAB_GROUPS.map((group) => (
              <div key={group.label ?? 'everyday'} className="flex flex-wrap items-end gap-x-1 gap-y-1">
                {group.label && (
                  <span aria-hidden="true" className="mb-2.5 ml-3 mr-1 border-l border-hairline ps-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {group.label}
                  </span>
                )}
                {group.tabs.map((tab) => {
                  const index = TABS.indexOf(tab);
                  return (
                    <button
                      key={tab}
                      ref={el => { tabRefs.current[index] = el; }}
                      role="tab"
                      id={`settings-tab-${settingsTabSlug(tab)}`}
                      aria-controls="settings-tabpanel"
                      aria-selected={activeTab === tab}
                      tabIndex={activeTab === tab ? 0 : -1}
                      onKeyDown={e => onTabKeyDown(e, index)}
                      onClick={() => setActiveTab(tab)}
                      className={cn(
                        'min-h-11 px-4 py-2.5 text-sm font-medium whitespace-nowrap transition-colors rounded-t-lg',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                        activeTab === tab
                          ? 'text-foreground border-b-2 border-primary'
                          : 'text-muted-foreground hover:text-foreground/85 hover:bg-surface-2/60'
                      )}
                    >
                      {SETTINGS_TAB_LABELS[tab]}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        <div role="tabpanel" id="settings-tabpanel" aria-labelledby={`settings-tab-${settingsTabSlug(activeTab)}`}>
        {activeTab === 'Workspace' && <WorkspaceSection />}
        {activeTab === 'Branding' && <BrandingSection />}
        {activeTab === 'Team Members' && <TeamMembersSection />}
        {activeTab === 'API Keys' && <ApiKeysSection />}
        {activeTab === 'Webhooks' && <WebhooksSection />}
        {activeTab === 'Billing' && <BillingSection />}
        {activeTab === 'Security' && <SecuritySection />}
        {activeTab === 'Notifications' && <NotificationsSection />}
        {activeTab === 'Accessibility' && <AccessibilitySection />}
        {activeTab === 'Audit Logs' && <AuditLogsSection />}
        {activeTab === 'Danger Zone' && <DangerZoneSection />}
        </div>
      </div>
    </DashboardLayout>
  );
}

function WorkspaceSection() {
  const { addToast } = useToast();
  const { tenant, loading: authLoading } = useAuth();
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspaceSlug, setWorkspaceSlug] = useState('');
  const [language, setLanguage] = useState('en');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TenantLoadErrorKind | null>(null);
  const loadFailed = loadError !== null;
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const gate = tenantSectionLoadGate(authLoading, tenant?.id);
    if (gate === 'wait-auth') { setLoading(true); return; }
    if (gate === 'no-workspace' || !tenant?.id) {
      setLoadError('no-workspace'); setLoading(false); return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const t = await fetchTenant(tenant.id);
      setWorkspaceName(t.name || '');
      setWorkspaceSlug(t.slug || '');
      // A stored language the widget cannot render (older options)
      // falls back to auto instead of showing a blank select.
      setLanguage(settingsLanguageChoice(t.settings.language));
    } catch (err) {
      setLoadError(tenantLoadErrorKind(err));
    } finally {
      setLoading(false);
    }
  }, [tenant?.id, authLoading]);

  useEffect(() => { load(); }, [load]);

  const handleSave = async () => {
    if (!tenant?.id || loadFailed) return;
    setSaving(true);
    try {
      await saveMergedSettings(tenant.id, () => ({ language }), workspaceName.trim());
      addToast('Business details saved', 'success');
    } catch {
      addToast('Failed to save business details', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>Your business</SettingsCardTitle>
      </SettingsCardHeader>
      <SettingsCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : loadError ? (
          <TenantLoadError title="Couldn't load your business details" kind={loadError} onRetry={load} />
        ) : (
        <div className="space-y-5 max-w-xl">
          <Input label="Business name" value={workspaceName} onChange={e => setWorkspaceName(e.target.value)} />
          <div>
            <label htmlFor="settings-workspace-slug" className="text-sm font-medium text-foreground">Business ID (used in your install code)</label>
            <p id="settings-workspace-slug" className="mt-1.5 flex min-h-11 items-center break-all rounded-full border border-hairline bg-surface px-4 text-sm text-muted-foreground">
              {workspaceSlug || '—'}
            </p>
          </div>
          <div>
            <Select label="Chat language" options={LANGUAGES} value={language} onChange={e => setLanguage(e.target.value)} />
            <p className="mt-1.5 text-xs text-muted-foreground">Language of the chat window on your website. Auto follows each visitor's browser language. Arabic and Urdu switch the chat to a right-to-left (RTL) layout.</p>
          </div>
          <DashButton onClick={handleSave} loading={saving} disabled={loadFailed || !workspaceName.trim()}>Save Changes</DashButton>
        </div>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function BrandingSection() {
  const { addToast } = useToast();
  const { tenant, loading: authLoading } = useAuth();
  const [companyName, setCompanyName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#A8244B');
  const [secondaryColor, setSecondaryColor] = useState('#C94F72');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TenantLoadErrorKind | null>(null);
  const loadFailed = loadError !== null;
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const gate = tenantSectionLoadGate(authLoading, tenant?.id);
    if (gate === 'wait-auth') { setLoading(true); return; }
    if (gate === 'no-workspace' || !tenant?.id) {
      setLoadError('no-workspace'); setLoading(false); return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const t = await fetchTenant(tenant.id);
      const branding = t.settings.branding || {};
      setCompanyName(branding.companyName || t.settings.companyName || t.name || '');
      setLogoUrl(branding.logoUrl || t.settings.logoUrl || '');
      // Legacy/other-writer rows may hold non-hex colours; only a plain
      // hex value may reach the colour inputs / save payload.
      const storedPrimary = safeHexColor(branding.primaryColor || t.settings.primaryColor);
      if (storedPrimary) setPrimaryColor(storedPrimary);
      const storedSecondary = safeHexColor(branding.secondaryColor || t.settings.secondaryColor);
      if (storedSecondary) setSecondaryColor(storedSecondary);
    } catch (err) {
      setLoadError(tenantLoadErrorKind(err));
    } finally {
      setLoading(false);
    }
  }, [tenant?.id, authLoading]);

  useEffect(() => { load(); }, [load]);

  const handleSave = async () => {
    if (!tenant?.id || loadFailed) return;
    setSaving(true);
    try {
      // Branding must not rename the tenant — company name lives in
      // settings.branding, and the save merges into existing settings.
      await saveMergedSettings(tenant.id, current => ({
        branding: { ...(current.branding || {}), companyName: companyName.trim(), logoUrl, primaryColor, secondaryColor },
        logoUrl, primaryColor, secondaryColor,
      }));
      addToast('Branding settings saved', 'success');
    } catch {
      addToast('Failed to save branding settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>Appearance</SettingsCardTitle>
      </SettingsCardHeader>
      <SettingsCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : loadError ? (
          <TenantLoadError title="Couldn't load your appearance settings" kind={loadError} onRetry={load} />
        ) : (
        <div className="space-y-5 max-w-xl">
          <Input label="Company Name" value={companyName} onChange={e => setCompanyName(e.target.value)} placeholder="Acme Inc." />
          <div>
            <Input label="Company Logo URL" value={logoUrl} onChange={e => setLogoUrl(e.target.value)} placeholder="https://example.com/logo.png" />
            {safeImageUrl(logoUrl) && (
              <div className="mt-3 flex items-center gap-3 p-3 rounded-xl bg-surface-2/60 border border-hairline">
                <img src={safeImageUrl(logoUrl)} alt="Logo preview" loading="lazy" decoding="async" className="h-10 w-10 object-contain rounded" onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                <span className="text-xs text-muted-foreground">Preview</span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="settings-primary-color" className="text-sm font-medium text-foreground">Primary Color</label>
              <div className="flex items-center gap-3 mt-1.5">
                <input id="settings-primary-color" type="color" value={primaryColor} onChange={e => setPrimaryColor(e.target.value)}
                  className="h-10 w-14 rounded-xl border border-hairline bg-transparent cursor-pointer" />
                <span className="text-sm text-muted-foreground font-mono">{primaryColor}</span>
              </div>
            </div>
            <div>
              <label htmlFor="settings-secondary-color" className="text-sm font-medium text-foreground">Secondary Color</label>
              <div className="flex items-center gap-3 mt-1.5">
                <input id="settings-secondary-color" type="color" value={secondaryColor} onChange={e => setSecondaryColor(e.target.value)}
                  className="h-10 w-14 rounded-xl border border-hairline bg-transparent cursor-pointer" />
                <span className="text-sm text-muted-foreground font-mono">{secondaryColor}</span>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Logo and colours show in the chat window on your website. A colour set on the “Chat on your website” page takes priority over the primary colour here; the secondary colour is the chat accent.</p>
          <DashButton onClick={handleSave} loading={saving} disabled={loadFailed}>Save Branding</DashButton>
        </div>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function TeamMembersSection() {
  const { addToast } = useToast();
  const { user } = useAuth();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  // Backend roles: owner/admin/support_agent/viewer — 'member' is not valid.
  const [inviteRole, setInviteRole] = useState('support_agent');
  const [inviting, setInviting] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // The API emails the invitee and returns the invite token once; the link
  // is surfaced here too (it cannot be re-shown) so the admin can share it
  // manually if the email does not land.
  const [inviteLink, setInviteLink] = useState<{ url: string; email: string; expiresAt?: string; emailSent?: boolean } | null>(null);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      // Backend returns a bare array; accept either that or a { members } wrapper.
      const res = await apiClient.get<TeamMember[] | { members: TeamMember[] }>('/team/members');
      const list = Array.isArray(res) ? res : (res.members || []);
      setMembers(list.map(m => ({ ...m, status: m.status || 'active' })));
    } catch {
      setLoadFailed(true);
      addToast('Failed to load team members', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { loadMembers(); }, [loadMembers]);

  const handleInvite = async () => {
    if (!inviteEmail) return;
    setInviting(true);
    try {
      const res = await apiClient.post<{ token?: string; email?: string; expiresAt?: string; emailSent?: boolean }>('/team/invite', { email: inviteEmail, role: inviteRole });
      if (res.token) {
        setInviteLink({
          url: `${window.location.origin}/invite/${encodeURIComponent(res.token)}`,
          email: res.email || inviteEmail,
          expiresAt: res.expiresAt,
          emailSent: res.emailSent,
        });
        addToast(res.emailSent
          ? 'Invitation emailed — you can also copy the link below to share it yourself.'
          : 'Invitation created, but the email could not be sent — copy the link below and share it.', res.emailSent ? 'success' : 'error');
      } else {
        addToast('Invitation created, but no invite link was returned', 'error');
      }
      setInviteEmail('');
      setInviteRole('support_agent');
      setShowInvite(false);
      loadMembers();
    } catch {
      addToast('Failed to create invitation', 'error');
    } finally {
      setInviting(false);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await apiClient.delete(`/team/members/${id}`);
      addToast('Member removed', 'success');
      loadMembers();
    } catch {
      addToast('Failed to remove member', 'error');
    }
  };

  if (loading) {
    return (
      <SettingsCard padding="lg">
        <SettingsCardHeader><SettingsCardTitle>Team</SettingsCardTitle></SettingsCardHeader>
        <SettingsCardContent><div className="space-y-3">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-12" />)}</div></SettingsCardContent>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>Team</SettingsCardTitle>
        <DashButton size="sm" onClick={() => setShowInvite(!showInvite)}>
          {showInvite ? 'Cancel' : 'Invite Member'}
        </DashButton>
      </SettingsCardHeader>
      <SettingsCardContent>
        {showInvite && (
          <div className="mb-6 p-4 rounded-xl bg-surface-2/60 border border-hairline space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input placeholder="colleague@company.com" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} label="Email" />
              <Select label="Role" options={[
                { value: 'admin', label: 'Admin' }, { value: 'support_agent', label: 'Sales agent (own leads & chats only)' }, { value: 'viewer', label: 'Viewer' },
              ]} value={inviteRole} onChange={e => setInviteRole(e.target.value)} />
              <div className="flex items-end">
                <DashButton onClick={handleInvite} loading={inviting} disabled={!inviteEmail}>Create invite link</DashButton>
              </div>
            </div>
          </div>
        )}

        {inviteLink && (
          <div className="mb-6 p-4 rounded-xl bg-success-300/20 border border-success-500/30">
            <p className="text-sm text-success-500 font-medium">Invite link for {inviteLink.email} — copy and share it now. It is shown only once{inviteLink.emailSent ? '; an invitation email was also sent.' : ' and no email was sent.'}</p>
            <p className="mt-1 text-xs text-muted-foreground">The invitee must sign in (or sign up) with that exact email address, then open this link{inviteLink.expiresAt ? ` before ${new Date(inviteLink.expiresAt).toLocaleDateString()}` : ''}.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="flex-1 text-sm text-foreground bg-surface-2 px-3 py-2 rounded font-mono break-all">{inviteLink.url}</code>
              <div className="flex gap-2 shrink-0">
                <DashButton size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(inviteLink.url); addToast('Invite link copied', 'success'); } catch { addToast('Copy failed — select the link and copy it manually', 'error'); } }}>Copy link</DashButton>
                <DashButton size="sm" variant="ghost" onClick={() => setInviteLink(null)}>Dismiss</DashButton>
              </div>
            </div>
          </div>
        )}

        {loadFailed ? (
          <SettingsEmpty icon={<AlertTriangle className="size-6" />} title="Couldn't load team members" description="This is a loading error, not an empty team. Retry before inviting or removing anyone." primaryAction={{ label: 'Retry', onClick: loadMembers }} />
        ) : members.length === 0 ? (
          <SettingsEmpty icon={<Users className="size-6" />} title="No team members" description="Invite your team to collaborate on this workspace." primaryAction={{ label: 'Invite Member', onClick: () => setShowInvite(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm text-foreground" aria-label="Team members">
              <thead>
                <tr className="border-b border-hairline text-start text-muted-foreground text-xs uppercase tracking-wider">
                  <th scope="col" className="py-3 pe-4 font-medium">Name</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Email</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Role</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Status</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Joined</th>
                  <th scope="col" className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map(m => (
                  <tr key={m.id} className="border-b border-hairline hover:bg-surface-2/50 transition-colors">
                    <td className="py-3 pe-4 text-foreground font-medium">{m.name}</td>
                    <td className="py-3 pe-4 text-muted-foreground">{m.email}</td>
                    <td className="py-3 pe-4">
                      <Badge variant={m.role === 'admin' ? 'premium' : m.role === 'viewer' ? 'neutral' : 'info'}>{m.role === 'support_agent' ? 'Sales agent' : m.role}</Badge>
                    </td>
                    <td className="py-3 pe-4">
                      <Badge variant={m.status === 'active' ? 'success' : 'warning'} dot>{m.status}</Badge>
                    </td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{new Date(m.joinedAt).toLocaleDateString()}</td>
                    <td className="py-3">
                      {/* Removal is owner-only server-side and refuses
                          self/owner rows — only offer it where it works. */}
                      {canRemoveTeamMember({
                        actorRole: user?.role, actorId: user?.id,
                        memberUserId: m.userId, memberRole: m.role,
                      }) && (
                        <DashButton size="sm" variant="ghost" onClick={() => handleRemove(m.id)} ariaLabel={`Remove \u2068${m.name}\u2069`}>Remove</DashButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Claude design Team page: permissions by role. Descriptive
            only — these are the enforced rules, not toggles. */}
        <div className="mt-6 rounded-3xl border border-hairline bg-surface-2/50 p-5">
          <h3 className="text-[15px] font-bold tracking-tight">Who sees what</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Each agent signs in separately and sees only their own work.</p>
          <ul className="mt-3 divide-y divide-hairline text-sm">
            {[
              ['Sales agent', 'Only leads and chats assigned to them, their tasks and their results. No billing or settings.'],
              ['Admin', 'Everything in this workspace, including settings, knowledge, team and billing.'],
              ['Viewer', 'Can look around the workspace without changing settings or team.'],
              ['Owner', 'Everything an admin can do, plus removing team members.'],
            ].map(([role, desc]) => (
              <li key={role} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2.5">
                <span className="w-28 shrink-0 font-semibold">{role}</span>
                <span className="min-w-0 flex-1 text-muted-foreground">{desc}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            Invited agents sign in with their own email and land in their own workspace — My day, My leads, My chats, Tasks and My performance.
          </p>
        </div>
      </SettingsCardContent>
    </SettingsCard>
  );
}

function ApiKeysSection() {
  const { addToast } = useToast();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyPerms, setNewKeyPerms] = useState<string[]>(['read']);
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ keys: Array<{ id: string; label: string; keyPrefix: string; role: string; lastUsedAt: string | null; createdAt: string; expiresAt: string | null; permissions: string[] }> }>('/api-keys/');
      // Map the API's label/keyPrefix/role fields onto the UI's name/prefix/status
      // shape; listed keys are never revoked, so status is always active.
      setKeys((res.keys || []).map(k => ({ id: k.id, name: k.label, prefix: k.keyPrefix, status: 'active', createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, permissions: k.permissions })));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
      addToast('Failed to load API keys', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { loadKeys(); }, [loadKeys]);

  const handleCreate = async () => {
    if (!newKeyName) return;
    setCreating(true);
    try {
      // Backend contract: label + role (admin/operator/service/end-user) + permissions.
      const role = newKeyPerms.includes('admin') ? 'admin' : newKeyPerms.includes('write') ? 'operator' : 'service';
      const res = await apiClient.post<{ key: string; id: string }>('/api-keys/', { label: newKeyName, role, permissions: newKeyPerms });
      setGeneratedKey(res.key);
      addToast('API key created — copy it now, it will not be shown again', 'success');
      setNewKeyName('');
      setNewKeyPerms(['read']);
      loadKeys();
    } catch {
      addToast('Failed to create API key', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleRotate = async (id: string) => {
    try {
      const res = await apiClient.put<{ key: string }>(`/api-keys/${id}/rotate`);
      setGeneratedKey(res.key);
      addToast('Key rotated — copy it now', 'success');
      loadKeys();
    } catch {
      addToast('Failed to rotate key', 'error');
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await apiClient.delete(`/api-keys/${id}`);
      addToast('API key revoked', 'success');
      loadKeys();
    } catch {
      addToast('Failed to revoke key', 'error');
    }
  };

  const togglePermission = (perm: string) => {
    setNewKeyPerms(prev =>
      prev.includes(perm) ? prev.filter(p => p !== perm) : [...prev, perm]
    );
  };

  if (loading) {
    return (
      <SettingsCard padding="lg">
        <SettingsCardHeader><SettingsCardTitle>API Keys</SettingsCardTitle></SettingsCardHeader>
        <SettingsCardContent><div className="space-y-3">{[1, 2].map(i => <Skeleton key={i} variant="text" className="!h-16" />)}</div></SettingsCardContent>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>API Keys</SettingsCardTitle>
        <DashButton size="sm" onClick={() => { setShowCreate(!showCreate); setGeneratedKey(null); }}>
          {showCreate ? 'Cancel' : 'Create API Key'}
        </DashButton>
      </SettingsCardHeader>
      <SettingsCardContent>
        {showCreate && (
          <div className="mb-6 p-4 rounded-xl bg-surface-2/60 border border-hairline space-y-4">
            <Input label="Key Name" value={newKeyName} onChange={e => setNewKeyName(e.target.value)} placeholder="Production API Key" />
            <div>
              <span id="settings-api-permissions-label" className="text-sm font-medium text-foreground">Permissions</span>
              <div className="flex flex-col gap-2 mt-2" role="group" aria-labelledby="settings-api-permissions-label">
                {API_KEY_PERMISSIONS.map(p => (
                  <label key={p.value} className="flex min-h-11 cursor-pointer items-center gap-2.5">
                    <input type="checkbox" checked={newKeyPerms.includes(p.value)}
                      onChange={() => togglePermission(p.value)}
                      className="size-5 shrink-0 rounded border-hairline bg-surface accent-primary" />
                    <span className="text-sm text-foreground/80">{p.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <DashButton onClick={handleCreate} loading={creating} disabled={!newKeyName || newKeyPerms.length === 0}>Generate Key</DashButton>

          </div>
        )}


        {generatedKey && (
              <div className="p-3 rounded-xl bg-success-300/20 border border-success-500/30">
                <p className="text-xs text-success-500 font-medium mb-2">Key generated — copy it now. It will not be shown again.</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-sm text-foreground bg-surface-2 px-3 py-2 rounded font-mono break-all">{generatedKey}</code>
                  <DashButton size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(generatedKey); addToast('Copied to clipboard', 'success'); } catch { addToast('Copy failed — select the key and copy it manually', 'error'); } }}>
                    Copy
                  </DashButton>
                </div>
              </div>
        )}

        {loadFailed && keys.length === 0 ? (
          <SettingsEmpty icon={<AlertTriangle className="size-6" />} title="Couldn't load API keys" description="This is a loading error, not an empty list. Retry before creating or revoking keys."
            primaryAction={{ label: 'Retry', onClick: loadKeys }} />
        ) : keys.length === 0 ? (
          <SettingsEmpty icon={<KeyRound className="size-6" />} title="No API keys" description="Create an API key to integrate with external services."
            primaryAction={{ label: 'Create API Key', onClick: () => setShowCreate(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm text-foreground" aria-label="API keys">
              <thead>
                <tr className="border-b border-hairline text-start text-muted-foreground text-xs uppercase tracking-wider">
                  <th scope="col" className="py-3 pe-4 font-medium">Name</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Prefix</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Permissions</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Created</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Last Used</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Status</th>
                  <th scope="col" className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {keys.map(k => (
                  <tr key={k.id} className="border-b border-hairline hover:bg-surface-2/50 transition-colors">
                    <td className="py-3 pe-4 text-foreground">{k.name}</td>
                    <td className="py-3 pe-4 text-muted-foreground font-mono text-xs">{k.prefix}...</td>
                    <td className="py-3 pe-4"><div className="flex gap-1 flex-wrap">{k.permissions.map(p => <Badge key={p} variant="neutral" size="sm">{p}</Badge>)}</div></td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{new Date(k.createdAt).toLocaleDateString()}</td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString() : '—'}</td>
                    <td className="py-3 pe-4"><Badge variant={k.status === 'active' ? 'success' : 'error'} dot size="sm">{k.status}</Badge></td>
                    <td className="py-3"><div className="flex flex-wrap gap-1">
                      <DashButton size="sm" variant="ghost" onClick={() => { if (window.confirm('Rotate this key? The old key stops working immediately.')) handleRotate(k.id); }}>Rotate</DashButton>
                      <DashButton size="sm" variant="ghost" onClick={() => { if (window.confirm('Revoke this key? Integrations using it will stop.')) handleRevoke(k.id); }}>Revoke</DashButton>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function WebhooksSection() {
  const { addToast } = useToast();
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formUrl, setFormUrl] = useState('');
  const [formEvents, setFormEvents] = useState<string[]>([]);
  const [formActive, setFormActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Create/regenerate return the signing secret once; list responses never
  // include it, so it must be captured and shown here or it is lost.
  const [generatedSecret, setGeneratedSecret] = useState<{ secret: string; url: string } | null>(null);

  const loadWebhooks = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await apiClient.get<{ webhooks: Webhook[] }>('/webhooks/');
      setWebhooks(res.webhooks || []);
    } catch {
      setLoadFailed(true);
      addToast('Failed to load webhooks', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { loadWebhooks(); }, [loadWebhooks]);

  const resetForm = () => {
    setFormUrl('');
    setFormEvents([]);
    setFormActive(true);
    setEditingId(null);
    setShowForm(false);
  };

  const openEdit = (wh: Webhook) => {
    setFormUrl(wh.url);
    setFormEvents(wh.events);
    setFormActive(wh.isActive);
    setEditingId(wh.id);
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!formUrl) return;
    setSaving(true);
    try {
      if (editingId) {
        await apiClient.put(`/webhooks/${editingId}`, { url: formUrl, events: formEvents, isActive: formActive });
        addToast('Webhook updated', 'success');
      } else {
        const res = await apiClient.post<{ signingSecret?: string }>('/webhooks/', { url: formUrl, events: formEvents, isActive: formActive });
        if (res.signingSecret) setGeneratedSecret({ secret: res.signingSecret, url: formUrl });
        addToast('Webhook created — copy the signing secret now', 'success');
      }
      resetForm();
      loadWebhooks();
    } catch {
      addToast('Failed to save webhook', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiClient.delete(`/webhooks/${id}`);
      addToast('Webhook deleted', 'success');
      loadWebhooks();
    } catch {
      addToast('Failed to delete webhook', 'error');
    }
  };

  const handleRegenerateSecret = async (wh: Webhook) => {
    if (!window.confirm('Regenerate this signing secret? The old secret stops verifying deliveries immediately.')) return;
    try {
      const res = await apiClient.post<{ signingSecret?: string }>(`/webhooks/${wh.id}/regenerate-secret`);
      if (res.signingSecret) setGeneratedSecret({ secret: res.signingSecret, url: wh.url });
      addToast('Signing secret regenerated — copy it now', 'success');
    } catch {
      addToast('Failed to regenerate signing secret', 'error');
    }
  };

  const toggleEvent = (e: string) => {
    setFormEvents(prev => prev.includes(e) ? prev.filter(x => x !== e) : [...prev, e]);
  };

  if (loading) {
    return (
      <SettingsCard padding="lg">
        <SettingsCardHeader><SettingsCardTitle>Webhooks</SettingsCardTitle></SettingsCardHeader>
        <SettingsCardContent><div className="space-y-3">{[1, 2].map(i => <Skeleton key={i} variant="text" className="!h-16" />)}</div></SettingsCardContent>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>Webhooks</SettingsCardTitle>
        <DashButton size="sm" onClick={() => { if (!showForm) resetForm(); setShowForm(!showForm); }}>
          {showForm ? 'Cancel' : 'Add Webhook'}
        </DashButton>
      </SettingsCardHeader>
      <SettingsCardContent>
        {showForm && (
          <div className="mb-6 p-4 rounded-xl bg-surface-2/60 border border-hairline space-y-4">
            <Input label="Payload URL" value={formUrl} onChange={e => setFormUrl(e.target.value)} placeholder="https://example.com/webhook" />
            <div>
              <span id="settings-webhook-events-label" className="text-sm font-medium text-foreground">Events</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2" role="group" aria-labelledby="settings-webhook-events-label">
                {WEBHOOK_EVENTS.map(ev => (
                  <label key={ev} className="flex min-h-11 cursor-pointer items-center gap-2.5">
                    <input type="checkbox" checked={formEvents.includes(ev)}
                      onChange={() => toggleEvent(ev)}
                      className="size-5 shrink-0 rounded border-hairline bg-surface accent-primary" />
                    <span className="text-sm text-foreground/80">{ev}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-4">
              <Switch checked={formActive} onChange={setFormActive} label="Active" />
              <DashButton onClick={handleSave} loading={saving} disabled={!formUrl || formEvents.length === 0}>
                {editingId ? 'Update Webhook' : 'Create Webhook'}
              </DashButton>
            </div>
          </div>
        )}

        {generatedSecret && (
          <div className="mb-6 p-4 rounded-xl bg-success-300/20 border border-success-500/30">
            <p className="text-sm text-success-500 font-medium">Signing secret for {generatedSecret.url} — copy it now. It will not be shown again.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="flex-1 text-sm text-foreground bg-surface-2 px-3 py-2 rounded font-mono break-all">{generatedSecret.secret}</code>
              <div className="flex gap-2 shrink-0">
                <DashButton size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(generatedSecret.secret); addToast('Signing secret copied', 'success'); } catch { addToast('Copy failed — select the secret and copy it manually', 'error'); } }}>Copy secret</DashButton>
                <DashButton size="sm" variant="ghost" onClick={() => setGeneratedSecret(null)}>Dismiss</DashButton>
              </div>
            </div>
          </div>
        )}

        {loadFailed ? (
          <SettingsEmpty icon={<AlertTriangle className="size-6" />} title="Couldn't load webhooks" description="This is a loading error, not an empty list. Retry before adding or deleting webhooks." primaryAction={{ label: 'Retry', onClick: loadWebhooks }} />
        ) : webhooks.length === 0 ? (
          <SettingsEmpty icon={<Link2 className="size-6" />} title="No webhooks configured" description="Send real-time events to your own endpoints."
            primaryAction={{ label: 'Add Webhook', onClick: () => setShowForm(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm text-foreground" aria-label="Webhooks">
              <thead>
                <tr className="border-b border-hairline text-start text-muted-foreground text-xs uppercase tracking-wider">
                  <th scope="col" className="py-3 pe-4 font-medium">URL</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Events</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Status</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Last Success</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Failures</th>
                  <th scope="col" className="py-3 pe-4 font-medium">Created</th>
                  <th scope="col" className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {webhooks.map(wh => (
                  <tr key={wh.id} className="border-b border-hairline hover:bg-surface-2/50 transition-colors">
                    <td className="py-3 pe-4 text-foreground font-mono text-xs max-w-[200px] truncate">{wh.url}</td>
                    <td className="py-3 pe-4"><div className="flex gap-1 flex-wrap">{wh.events.map(ev => <Badge key={ev} variant="info" size="sm">{ev}</Badge>)}</div></td>
                    <td className="py-3 pe-4"><Badge variant={wh.isActive ? 'success' : 'neutral'} dot size="sm">{wh.isActive ? 'Active' : 'Inactive'}</Badge></td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{wh.lastSuccessAt ? new Date(wh.lastSuccessAt).toLocaleDateString() : '—'}</td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{wh.consecutiveFailures ?? 0}</td>
                    <td className="py-3 pe-4 text-muted-foreground text-xs">{new Date(wh.createdAt).toLocaleDateString()}</td>
                    <td className="py-3"><div className="flex flex-wrap gap-1">
                      <DashButton size="sm" variant="ghost" onClick={() => openEdit(wh)}>Edit</DashButton>
                      <DashButton size="sm" variant="ghost" onClick={() => handleRegenerateSecret(wh)}>New secret</DashButton>
                      <DashButton size="sm" variant="ghost" onClick={() => handleDelete(wh.id)}>Delete</DashButton>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function BillingSection() {
  const { addToast } = useToast();
  const [plan, setPlan] = useState<CurrentPlan | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [planError, setPlanError] = useState<string | null>(null);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [planRes, invRes] = await Promise.allSettled([
        apiClient.get<CurrentPlan>('/billing/current'),
        apiClient.get<{ invoices: Invoice[] }>('/billing/payment-history'),
      ]);
      // allSettled never rejects — surface each failure instead of
      // rendering "No active plan" / "No invoices yet" on an error.
      if (planRes.status === 'fulfilled') { setPlan(planRes.value); setPlanError(null); }
      else setPlanError(planRes.reason?.message || 'Failed to load your current plan');
      if (invRes.status === 'fulfilled') { setInvoices(invRes.value.invoices || []); setInvoicesError(null); }
      else setInvoicesError(invRes.reason?.message || 'Failed to load invoices');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  if (loading) {
    return (
      <SettingsCard padding="lg">
        <SettingsCardHeader><SettingsCardTitle>Billing</SettingsCardTitle></SettingsCardHeader>
        <SettingsCardContent><div className="space-y-4">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" />)}</div></SettingsCardContent>
      </SettingsCard>
    );
  }

  const usagePct = (used: number, limit: number) => limit > 0 ? Math.min(Math.round((used / limit) * 100), 100) : 0;
  const conversationsBar = plan ? progressAttrs(usagePct(plan.conversationsUsed, plan.conversationsLimit), 100, 'Conversations used') : null;
  const documentsBar = plan ? progressAttrs(usagePct(plan.documentsUsed, plan.documentsLimit), 100, 'Documents used') : null;

  // Real subscription management: ask the API for a Whop customer-portal
  // session. Workspaces without a Whop subscription land on the billing
  // page instead of a dead route.
  const handleManageSubscription = async () => {
    try {
      const res = await apiClient.post<{ url?: string }>('/billing/manage', {});
      if (res.url) {
        window.open(res.url, '_blank', 'noopener');
        return;
      }
      throw new Error('No portal URL returned');
    } catch (err: any) {
      // Only a missing subscription (404) means "nothing to manage";
      // permission/server failures must not be misreported as that.
      if (err?.status === 404) {
        addToast('No online subscription to manage yet — opening billing.', 'info');
        window.location.href = '/dashboard/billing';
      } else {
        addToast(err?.message || 'Could not open subscription management. Please try again shortly.', 'error');
      }
    }
  };

  return (
    <div className="space-y-4">
      <SettingsCard padding="lg">
        <SettingsCardHeader>
          <SettingsCardTitle>Current Plan</SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent>
          {plan ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-ember-soft p-4">
                <div>
                  <h3 className="text-xl font-bold text-foreground">{plan.planName || plan.name || 'Free'}</h3>
                  <p className="text-2xl font-bold text-foreground mt-1">
                    {typeof plan.price === 'number' ? `$${plan.price}` : '—'}
                    <span className="text-sm font-normal text-muted-foreground">/{plan.interval || 'month'}</span>
                  </p>
                  <p className="text-sm text-muted-foreground mt-1">Powering your autonomous AI sales agent</p>
                  {plan.status && (
                    <p className="text-sm text-muted-foreground mt-1 capitalize">
                      Status: {plan.status.replace(/_/g, ' ')}
                      {plan.currentPeriodEnd && !Number.isNaN(new Date(plan.currentPeriodEnd).getTime())
                        ? ` · ${plan.status === 'cancelled' || plan.status === 'expired' ? 'period ended' : 'period ends / renews'} ${new Date(plan.currentPeriodEnd).toLocaleDateString()}`
                        : ''}
                    </p>
                  )}
                </div>
                <Badge variant="premium" size="md">Current</Badge>
              </div>

              <div>
                <h4 className="text-sm font-medium text-muted-foreground mb-3">Features</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {plan.features.map((f, i) => (
                    <div key={i} className="flex items-center gap-2 text-sm text-foreground/80">
                      <svg aria-hidden="true" className="h-4 w-4 shrink-0 text-success-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                      {f}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex justify-between text-sm mb-1.5">
                    <span className="text-muted-foreground">Conversations</span>
                    <span className="text-foreground">{plan.conversationsUsed} / {plan.conversationsLimit}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-2" {...conversationsBar?.attrs}>
                    <div className="h-full rounded-full bg-primary motion-safe:transition-all" style={{ width: `${conversationsBar?.pct ?? 0}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-sm mb-1.5">
                    <span className="text-muted-foreground">Documents</span>
                    <span className="text-foreground">{plan.documentsUsed} / {plan.documentsLimit}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-2" {...documentsBar?.attrs}>
                    <div className="h-full rounded-full bg-primary motion-safe:transition-all" style={{ width: `${documentsBar?.pct ?? 0}%` }} />
                  </div>
                </div>
              </div>

              <div className="pt-2">
                <DashButton variant="secondary" size="sm" onClick={handleManageSubscription}>
                  Manage Subscription
                </DashButton>
              </div>
              <div className="pt-2">
                <p className="text-sm text-muted-foreground text-center">
                  {plan.whopMembershipId
                    ? 'Payment details are managed securely in the Whop customer portal.'
                    : 'No payment method on file — you will be asked at checkout when you upgrade.'}
                </p>
              </div>
            </div>
          ) : planError ? (
            <div className="space-y-3">
              <p className="text-muted-foreground text-sm">Couldn’t load your current plan — {planError}</p>
              <DashButton variant="secondary" size="sm" onClick={loadData}>Retry</DashButton>
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">No active plan found.</p>
          )}
        </SettingsCardContent>
      </SettingsCard>

      <SettingsCard padding="lg">
        <SettingsCardHeader>
          <SettingsCardTitle>Payment Method</SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent>
          <p className="text-sm text-muted-foreground">
            {plan?.whopMembershipId
              ? 'Your card is held by Whop, our payment provider — use Manage Subscription above to view or update it. We never store card details.'
              : 'No payment method on file. When you upgrade, checkout is handled securely by Whop.'}
          </p>
        </SettingsCardContent>
      </SettingsCard>

      <SettingsCard padding="lg">
        <SettingsCardHeader>
          <SettingsCardTitle>Invoices</SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent>
          {invoicesError ? (
            <div className="space-y-3">
              <p className="text-muted-foreground text-sm">Couldn’t load invoices — {invoicesError}</p>
              <DashButton variant="secondary" size="sm" onClick={loadData}>Retry</DashButton>
            </div>
          ) : invoices.length === 0 ? (
            <p className="text-muted-foreground text-sm">No invoices yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm text-foreground" aria-label="Invoices">
                <thead>
                  <tr className="border-b border-hairline text-start text-muted-foreground text-xs uppercase tracking-wider">
                    <th scope="col" className="py-3 pe-4 font-medium">Date</th>
                    <th scope="col" className="py-3 pe-4 font-medium">Amount</th>
                    <th scope="col" className="py-3 pe-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map(inv => (
                    <tr key={inv.id} className="border-b border-hairline">
                      <td className="py-3 pe-4 text-foreground">{(() => { const d = new Date(inv.paidAt || inv.periodStart || ''); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(); })()}</td>
                      <td className="py-3 pe-4 text-foreground">{inv.currency} {typeof inv.amount === 'number' ? inv.amount.toFixed(2) : '—'}</td>
                      <td className="py-3 pe-4">
                        <Badge variant={inv.status === 'paid' ? 'success' : inv.status === 'pending' ? 'warning' : 'error'} size="sm">{inv.status}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCardContent>
      </SettingsCard>
    </div>
  );
}

function SecuritySection() {
  const { addToast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  // Session-timeout and IP-allowlist controls used to live here but were
  // never enforced anywhere (values were saved and ignored), so they
  // were removed rather than left as dead toggles. What remains is the
  // real, wired control: changing your password (PUT /auth/password,
  // which also revokes existing refresh tokens server-side).
  const handleChangePassword = async () => {
    if (newPassword.length < 8) {
      addToast('New password must be at least 8 characters', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      addToast('New passwords do not match', 'error');
      return;
    }
    setSaving(true);
    try {
      await apiClient.put('/auth/password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      addToast('Password updated. Other sessions have been signed out.', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Failed to change password', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader><SettingsCardTitle>Security</SettingsCardTitle></SettingsCardHeader>
      <SettingsCardContent>
        <div className="space-y-4 max-w-xl">
          <div>
            <p className="text-sm font-medium text-foreground mb-1">Change Password</p>
            <p className="text-xs text-muted-foreground mb-3">
              Minimum 8 characters. Changing your password signs out other sessions.
            </p>
            <div className="space-y-3">
              <Input label="Current password" type="password" value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)} autoComplete="current-password" />
              <Input label="New password" type="password" value={newPassword}
                onChange={e => setNewPassword(e.target.value)} autoComplete="new-password" />
              <Input label="Confirm new password" type="password" value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)} autoComplete="new-password" />
            </div>
          </div>
          <DashButton onClick={handleChangePassword} loading={saving}
            disabled={!currentPassword || !newPassword || !confirmPassword}>
            Change Password
          </DashButton>
        </div>
      </SettingsCardContent>
    </SettingsCard>
  );
}

function NotificationsSection() {
  const { addToast } = useToast();
  const { tenant, loading: authLoading } = useAuth();
  // Only wired controls remain: the email toggle gates lead-alert email
  // dispatch and the Slack URL is used for lead alerts (see the API's
  // lead notifier). Weekly/monthly/error/billing/in-app toggles were
  // removed — nothing ever sent those notifications.
  const [emailLeadAlerts, setEmailLeadAlerts] = useState(true);
  const [slackWebhookUrl, setSlackWebhookUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TenantLoadErrorKind | null>(null);
  const loadFailed = loadError !== null;
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const gate = tenantSectionLoadGate(authLoading, tenant?.id);
    if (gate === 'wait-auth') { setLoading(true); return; }
    if (gate === 'no-workspace' || !tenant?.id) {
      setLoadError('no-workspace'); setLoading(false); return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const t = await fetchTenant(tenant.id);
      const st = t.settings;
      if (typeof st.emailLeadAlerts === 'boolean') setEmailLeadAlerts(st.emailLeadAlerts);
      if (typeof st.slackWebhookUrl === 'string') setSlackWebhookUrl(st.slackWebhookUrl);
    } catch (err) {
      setLoadError(tenantLoadErrorKind(err));
    } finally {
      setLoading(false);
    }
  }, [tenant?.id, authLoading]);

  useEffect(() => { load(); }, [load]);

  const handleSave = async () => {
    if (!tenant?.id || loadFailed) return;
    if (slackWebhookUrl && !/^https:\/\//i.test(slackWebhookUrl.trim())) {
      addToast('Slack Webhook URL must start with https://', 'error');
      return;
    }
    setSaving(true);
    try {
      await saveMergedSettings(tenant.id, () => ({
        emailLeadAlerts, slackWebhookUrl: slackWebhookUrl.trim(),
      }));
      addToast('Notification settings saved', 'success');
    } catch {
      addToast('Failed to save notification settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader><SettingsCardTitle>Notifications</SettingsCardTitle></SettingsCardHeader>
      <SettingsCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : loadError ? (
          <TenantLoadError title="Couldn't load your notification settings" kind={loadError} onRetry={load} />
        ) : (
        <div className="space-y-4 max-w-xl">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Email lead alerts</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Email the workspace when a new lead is captured. Turning this off
                stops lead-alert email only; Slack alerts below still fire.
              </p>
            </div>
            <Switch checked={emailLeadAlerts} onChange={setEmailLeadAlerts} ariaLabel="Email lead alerts" />
          </div>

          <Input label="Slack Webhook URL (lead alerts)" value={slackWebhookUrl}
            onChange={e => setSlackWebhookUrl(e.target.value)}
            placeholder="https://hooks.slack.com/services/..." />

          <DashButton onClick={handleSave} loading={saving} disabled={loadFailed}>Save Notification Settings</DashButton>
        </div>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

const DISPLAY_PREFERENCE_ROWS: Array<{
  key: keyof DisplayPreferences; title: string; description: string;
}> = [
  { key: 'reduceMotion', title: 'Reduce motion', description: 'Minimise animations and transitions, and turn off smooth scrolling.' },
  { key: 'highContrast', title: 'High contrast', description: 'Darker secondary text and underlined links for easier reading.' },
  { key: 'largeText', title: 'Larger text', description: 'Increase the base text size across the dashboard and public pages.' },
  { key: 'strongFocus', title: 'Strong focus highlight', description: 'Show a thick outline on the element selected with the keyboard.' },
  { key: 'reduceEffects', title: 'Reduce visual effects', description: 'Turn off blur, shadows and filters for smoother scrolling on slower devices.' },
];

function AccessibilitySection() {
  const { addToast } = useToast();
  const [prefs, setPrefs] = useState<DisplayPreferences>(() => initDisplayPreferences());

  const apply = (next: DisplayPreferences) => {
    setPrefs(next);
    saveDisplayPreferences(next);
    applyDisplayPreferences(next);
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader><SettingsCardTitle>Accessibility &amp; Display</SettingsCardTitle></SettingsCardHeader>
      <SettingsCardContent>
        <div className="space-y-4 max-w-xl">
          <p className="text-sm text-muted-foreground">
            These apply immediately and are saved on this browser only, so each
            person can set up their own screen without changing the workspace
            for anyone else.
          </p>
          <div className="space-y-4">
            {DISPLAY_PREFERENCE_ROWS.map(row => (
              <div key={row.key} className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-foreground">{row.title}</p>
                  <p id={`display-pref-${row.key}-desc`} className="text-xs text-muted-foreground mt-0.5">{row.description}</p>
                </div>
                <Switch
                  checked={prefs[row.key]}
                  onChange={value => apply(updateDisplayPreference(prefs, row.key, value))}
                  ariaLabel={row.title}
                  ariaDescribedBy={`display-pref-${row.key}-desc`}
                />
              </div>
            ))}
          </div>
          <DashButton
            onClick={() => { apply({ ...DEFAULT_DISPLAY_PREFERENCES }); addToast('Display preferences reset', 'success'); }}
          >
            Reset to defaults
          </DashButton>
        </div>
      </SettingsCardContent>
    </SettingsCard>
  );
}

function AuditLogsSection() {
  const { addToast } = useToast();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [eventType, setEventType] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const requestSeq = useRef(0);

  // One fetch per typing pause, not per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => { setDebouncedSearch(search); }, AUDIT_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const loadLogs = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '50', page: String(page) });
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (eventType !== 'all') params.set('resourceType', eventType);
      // Backend returns { entries } with createdAt/userName/eventType/resourceType
      // — map onto the UI's timestamp/user/action/resource shape.
      const res = await apiClient.get<{ entries: Array<{ id: string; createdAt: string; userName: string | null; eventType: string; resourceType: string; details: string }>; total: number }>(`/audit?${params}`);
      if (!isLatestAuditRequest(seq, requestSeq.current)) return;
      setLogs((res.entries || []).map(e => ({
        id: e.id,
        timestamp: e.createdAt,
        user: e.userName || '—',
        action: e.eventType,
        resource: e.resourceType,
        details: e.details,
      })));
      setTotalPages(res.total ? Math.ceil(res.total / 50) : 1);
      setLoadFailed(false);
    } catch {
      if (!isLatestAuditRequest(seq, requestSeq.current)) return;
      setLoadFailed(true);
      addToast('Failed to load audit logs', 'error');
    } finally {
      if (isLatestAuditRequest(seq, requestSeq.current)) setLoading(false);
    }
  }, [addToast, debouncedSearch, eventType, page]);

  useEffect(() => { loadLogs(); }, [loadLogs]);

  const handleExport = () => {
    // Shared escaping: user/details are member-controlled and must
    // not execute as spreadsheet formulas on open.
    const csv = toCsv(
      ['Timestamp', 'User', 'Action', 'Resource', 'Details'],
      logs.map(l => [l.timestamp, l.user, l.action, l.resource, l.details]),
    );
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
    addToast(`Exported ${logs.length} log entries from this page`, 'success');
  };

  return (
    <SettingsCard padding="lg">
      <SettingsCardHeader>
        <SettingsCardTitle>Audit Logs</SettingsCardTitle>
        <DashButton size="sm" variant="secondary" onClick={handleExport} disabled={logs.length === 0}>
          CSV Export (this page)
        </DashButton>
      </SettingsCardHeader>
      <SettingsCardContent>
        <div className="flex flex-col sm:flex-row gap-3 mb-5">
          <div className="flex-1">
            <Input placeholder="Search logs..." value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
              aria-label="Search audit logs" />
          </div>
          <div className="w-full sm:w-48">
            <Select aria-label="Filter audit logs by category" options={EVENT_TYPE_OPTIONS} value={eventType} onChange={e => { setEventType(e.target.value); setPage(1); }} />
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">{[1, 2, 3, 4, 5].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : loadFailed && logs.length === 0 ? (
          <SettingsEmpty icon={<AlertTriangle className="size-6" />} title="Couldn't load audit logs" description="This is a loading error, not an empty log. Retry to see workspace activity."
            primaryAction={{ label: 'Retry', onClick: loadLogs }} />
        ) : logs.length === 0 ? (
          <SettingsEmpty icon={<ClipboardList className="size-6" />} title="No audit logs found" description="Actions performed in this workspace will appear here." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm text-foreground" aria-label="Audit logs">
                <thead>
                  <tr className="border-b border-hairline text-start text-muted-foreground text-xs uppercase tracking-wider">
                    <th scope="col" className="py-3 pe-4 font-medium">Timestamp</th>
                    <th scope="col" className="py-3 pe-4 font-medium">User</th>
                    <th scope="col" className="py-3 pe-4 font-medium">Action</th>
                    <th scope="col" className="py-3 pe-4 font-medium">Resource</th>
                    <th scope="col" className="py-3 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map(log => (
                    <tr key={log.id} className="border-b border-hairline hover:bg-surface-2/50 transition-colors">
                      <td className="py-3 pe-4 text-muted-foreground text-xs whitespace-nowrap">{new Date(log.timestamp).toLocaleString()}</td>
                      <td className="py-3 pe-4 text-foreground">{log.user}</td>
                      <td className="py-3 pe-4"><Badge variant="neutral" size="sm">{log.action}</Badge></td>
                      <td className="py-3 pe-4 text-muted-foreground text-xs font-mono">{log.resource}</td>
                      <td className="py-3 text-muted-foreground text-xs max-w-[200px] truncate">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-4 mt-4 border-t border-hairline">
                <span className="text-xs text-muted-foreground">Page {page} of {totalPages}</span>
                <div className="flex gap-2">
                  <DashButton size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</DashButton>
                  <DashButton size="sm" variant="ghost" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Next</DashButton>
                </div>
              </div>
            )}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function DangerZoneSection() {
  const { addToast } = useToast();
  const { tenant, logout } = useAuth();
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [workspaceConfirm, setWorkspaceConfirm] = useState('');
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false);
  const [accountConfirm, setAccountConfirm] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Destructive actions re-authenticate: password accounts must enter
  // their password; Google sign-in accounts without a password type
  // their account email. One input serves both — the server decides
  // which applies to the account, so both fields are sent.
  const confirmationBody = (value: string) => ({
    password: value,
    confirmEmail: value.trim(),
  });

  const handleDeleteAccount = async () => {
    setDeletingAccount(true);
    try {
      await apiClient.delete('/account', confirmationBody(accountConfirm));
      addToast('Account deleted', 'success');
      logout();
      navigate('/login', { replace: true });
    } catch {
      addToast('Failed to delete account — enter your password (Google sign-in without a password: type your account email)', 'error');
      setDeletingAccount(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!tenant?.id) return;
    setDeleting(true);
    try {
      await apiClient.delete(`/tenants/${encodeURIComponent(tenant.id)}`, confirmationBody(workspaceConfirm));
      addToast('Workspace deleted', 'success');
      logout();
      navigate('/login', { replace: true });
    } catch {
      addToast('Failed to delete workspace — enter your password (Google sign-in without a password: type your account email)', 'error');
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <SettingsCard padding="lg" className="border-error-500/40 bg-error-300/10">
        <SettingsCardHeader>
          <SettingsCardTitle className="text-error-500">Danger Zone</SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent>
          <p className="text-sm text-muted-foreground mb-6">
            Destructive actions are irreversible. Proceed with caution.
          </p>

          <div className="p-4 rounded-xl border border-error-500/30 bg-error-300/10">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Delete Workspace</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Permanently delete this workspace and all its data. This action cannot be undone.
                </p>
              </div>
              <div className="shrink-0 sm:ml-4">
                {confirmDelete ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <label htmlFor="settings-delete-workspace-confirm" className="sr-only">Enter your password to confirm workspace deletion (Google sign-in without a password: type your account email)</label>
                    <input
                      id="settings-delete-workspace-confirm"
                      type="password"
                      autoComplete="current-password"
                      value={workspaceConfirm}
                      onChange={(e) => setWorkspaceConfirm(e.target.value)}
                      placeholder="Password (or account email for Google sign-in)"
                      className="min-h-11 w-full min-w-0 rounded-full border border-hairline bg-surface px-4 py-2 text-sm text-foreground placeholder:text-muted-foreground sm:w-64"
                    />
                    <DashButton size="sm" variant="danger" onClick={handleDeleteWorkspace} loading={deleting} disabled={!workspaceConfirm}>Confirm</DashButton>
                    <DashButton size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</DashButton>
                  </div>
                ) : (
                  <DashButton size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>Delete my workspace</DashButton>
                )}
              </div>
            </div>
          </div>
          <div className="p-4 mt-4 rounded-xl border border-error-500/30 bg-error-300/10">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Delete Account</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Permanently delete your account and every workspace you own, including all
                  conversations, leads and knowledge base data. This action cannot be undone.
                </p>
              </div>
              <div className="shrink-0 sm:ml-4">
                {confirmAccountDelete ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <label htmlFor="settings-delete-account-confirm" className="sr-only">Enter your password to confirm account deletion (Google sign-in without a password: type your account email)</label>
                    <input
                      id="settings-delete-account-confirm"
                      type="password"
                      autoComplete="current-password"
                      value={accountConfirm}
                      onChange={(e) => setAccountConfirm(e.target.value)}
                      placeholder="Password (or account email for Google sign-in)"
                      className="min-h-11 w-full min-w-0 rounded-full border border-hairline bg-surface px-4 py-2 text-sm text-foreground placeholder:text-muted-foreground sm:w-64"
                    />
                    <DashButton
                      size="sm"
                      variant="danger"
                      onClick={handleDeleteAccount}
                      loading={deletingAccount}
                      disabled={!accountConfirm}
                    >
                      Confirm
                    </DashButton>
                    <DashButton size="sm" variant="ghost" onClick={() => setConfirmAccountDelete(false)}>Cancel</DashButton>
                  </div>
                ) : (
                  <DashButton size="sm" variant="danger" onClick={() => setConfirmAccountDelete(true)}>Delete my account</DashButton>
                )}
              </div>
            </div>
          </div>
        </SettingsCardContent>
      </SettingsCard>
    </div>
  );
}
