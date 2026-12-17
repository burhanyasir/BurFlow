import { useState, useEffect, useCallback, useRef, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PremiumCard, PremiumCardContent, PremiumCardHeader, PremiumCardTitle } from '../../../components/premium/PremiumCard';
import { Badge } from '../../../components/premium/Badge';
import { Skeleton } from '../../../components/premium/Skeleton';
import { EmptyState } from '../../../components/premium/EmptyState';
import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';
import { Select } from '../../../components/ui/Select';
import { Switch } from '../../../components/ui/Switch';
import { apiClient } from '../../../lib/api-client';
import { useToast } from '../../../components/ui/Toast';
import { useAuth } from '../../../lib/auth-context';
import { cn } from '../../../utils/cn';
import { safeHexColor, safeImageUrl } from '../../../lib/branding-safe';
import {
  SETTINGS_TABS, DEFAULT_SETTINGS_TAB, isKnownSettingsTabParam,
  parseSettingsTab, settingsTabSlug, type SettingsTab,
} from './settings-tabs';
import {
  DEFAULT_DISPLAY_PREFERENCES, applyDisplayPreferences, initDisplayPreferences,
  saveDisplayPreferences, updateDisplayPreference, type DisplayPreferences,
} from '../../../lib/display-preferences';

const TABS = SETTINGS_TABS;

type Tab = SettingsTab;

const TIMEZONES = [
  'UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Asia/Tokyo', 'Asia/Shanghai',
  'Asia/Kolkata', 'Australia/Sydney', 'Pacific/Auckland',
].map(tz => ({ value: tz, label: tz }));

const LANGUAGES = [
  { value: 'en', label: 'English' }, { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' }, { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' }, { value: 'pt', label: 'Portuguese' },
  { value: 'ja', label: 'Japanese' }, { value: 'zh', label: 'Chinese' },
  { value: 'ko', label: 'Korean' }, { value: 'ar', label: 'Arabic' },
];

// Category values map to the backend's resourceType filter.
const EVENT_TYPE_OPTIONS = [
  { value: 'all', label: 'All Events' },
  { value: 'tenant', label: 'Workspace' },
  { value: 'user', label: 'Team' },
  { value: 'billing', label: 'Billing' },
  { value: 'security', label: 'Security' },
  { value: 'api_key', label: 'API' },
  { value: 'webhook', label: 'Webhook' },
];

// Only events the API actually dispatches. The backend still accepts older
// event names on existing webhooks, but they are never emitted, so offering
// them here would promise deliveries that never happen.
const WEBHOOK_EVENTS = ['lead.captured', 'lead.qualified'];

const API_KEY_PERMISSIONS = [
  { value: 'read', label: 'Read — view conversations and analytics' },
  { value: 'write', label: 'Write — send messages and create data' },
  { value: 'admin', label: 'Admin — full workspace management' },
];

interface TeamMember {
  id: string; name: string; email: string; role: string; status: string;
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
  const res = await apiClient.get<{ tenant: TenantRecord }>(`/tenants/${tenantId}`);
  return { ...res.tenant, settings: res.tenant.settings || {} };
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
  await apiClient.put(`/tenants/${tenantId}`, {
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
      <div className="max-w-6xl mx-auto">
        <h1 className="text-2xl font-bold text-white mb-6">Settings</h1>

        <div className="overflow-x-auto mb-8 -mx-4 md:-mx-0 px-4 md:px-0">
          <div className="flex gap-1 min-w-max border-b border-[rgba(255,255,255,0.08)] pb-px" role="tablist" aria-label="Settings sections">
            {TABS.map((tab, index) => (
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
                  'px-4 py-2.5 text-sm font-medium whitespace-nowrap transition-all duration-[var(--motion-functional)] rounded-t-lg',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-600)] focus-visible:ring-offset-2',
                  activeTab === tab
                    ? 'text-white border-b-2 border-[var(--color-accent-600)]'
                    : 'text-[rgba(255,255,255,0.5)] hover:text-[rgba(255,255,255,0.8)] hover:bg-[rgba(255,255,255,0.03)]'
                )}
              >
                {tab}
              </button>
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
  const { tenant } = useAuth();
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspaceSlug, setWorkspaceSlug] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [language, setLanguage] = useState('en');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenant?.id) { setLoading(false); return; }
    let cancelled = false;
    fetchTenant(tenant.id)
      .then(t => {
        if (cancelled) return;
        setWorkspaceName(t.name || '');
        setWorkspaceSlug(t.slug || '');
        if (typeof t.settings.timezone === 'string') setTimezone(t.settings.timezone);
        if (typeof t.settings.language === 'string') setLanguage(t.settings.language);
      })
      .catch(() => { if (!cancelled) { setLoadFailed(true); addToast('Failed to load workspace settings', 'error'); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenant?.id, addToast]);

  const handleSave = async () => {
    if (!tenant?.id || loadFailed) return;
    setSaving(true);
    try {
      await saveMergedSettings(tenant.id, () => ({ timezone, language }), workspaceName.trim());
      addToast('Workspace settings saved', 'success');
    } catch {
      addToast('Failed to save workspace settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>Workspace Settings</PremiumCardTitle>
      </PremiumCardHeader>
      <PremiumCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : (
        <div className="space-y-5 max-w-xl">
          <Input label="Workspace Name" value={workspaceName} onChange={e => setWorkspaceName(e.target.value)} />
          <div>
            <label className="text-sm font-medium text-[var(--color-neutral-700)]">Workspace Slug</label>
            <p className="h-10 flex items-center px-3 mt-1.5 rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.04)] text-sm text-[rgba(255,255,255,0.4)] border border-[rgba(255,255,255,0.06)]">
              {workspaceSlug || '—'}
            </p>
          </div>
          <Select label="Timezone" options={TIMEZONES} value={timezone} onChange={e => setTimezone(e.target.value)} />
          <Select label="Language" options={LANGUAGES} value={language} onChange={e => setLanguage(e.target.value)} />
          <Button onClick={handleSave} loading={saving} disabled={loadFailed || !workspaceName.trim()}>Save Changes</Button>
        </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
  );
}

function BrandingSection() {
  const { addToast } = useToast();
  const { tenant } = useAuth();
  const [companyName, setCompanyName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#A8244B');
  const [secondaryColor, setSecondaryColor] = useState('#C94F72');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenant?.id) { setLoading(false); return; }
    let cancelled = false;
    fetchTenant(tenant.id)
      .then(t => {
        if (cancelled) return;
        const branding = t.settings.branding || {};
        setCompanyName(branding.companyName || t.settings.companyName || t.name || '');
        setLogoUrl(branding.logoUrl || t.settings.logoUrl || '');
        // Legacy/other-writer rows may hold non-hex colours; only a plain
        // hex value may reach the colour inputs / save payload.
        const storedPrimary = safeHexColor(branding.primaryColor || t.settings.primaryColor);
        if (storedPrimary) setPrimaryColor(storedPrimary);
        const storedSecondary = safeHexColor(branding.secondaryColor || t.settings.secondaryColor);
        if (storedSecondary) setSecondaryColor(storedSecondary);
      })
      .catch(() => { if (!cancelled) { setLoadFailed(true); addToast('Failed to load branding settings', 'error'); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenant?.id, addToast]);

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
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>Branding</PremiumCardTitle>
      </PremiumCardHeader>
      <PremiumCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : (
        <div className="space-y-5 max-w-xl">
          <Input label="Company Name" value={companyName} onChange={e => setCompanyName(e.target.value)} placeholder="Acme Inc." />
          <div>
            <Input label="Company Logo URL" value={logoUrl} onChange={e => setLogoUrl(e.target.value)} placeholder="https://example.com/logo.png" />
            {safeImageUrl(logoUrl) && (
              <div className="mt-3 flex items-center gap-3 p-3 rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)]">
                <img src={safeImageUrl(logoUrl)} alt="Logo preview" loading="lazy" decoding="async" className="h-10 w-10 object-contain rounded" onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                <span className="text-xs text-[rgba(255,255,255,0.4)]">Preview</span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-sm font-medium text-[var(--color-neutral-700)]">Primary Color</label>
              <div className="flex items-center gap-3 mt-1.5">
                <input type="color" value={primaryColor} onChange={e => setPrimaryColor(e.target.value)}
                  className="h-10 w-14 rounded-[var(--radius-md)] border border-[rgba(255,255,255,0.1)] bg-transparent cursor-pointer" />
                <span className="text-sm text-[rgba(255,255,255,0.6)] font-mono">{primaryColor}</span>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium text-[var(--color-neutral-700)]">Secondary Color</label>
              <div className="flex items-center gap-3 mt-1.5">
                <input type="color" value={secondaryColor} onChange={e => setSecondaryColor(e.target.value)}
                  className="h-10 w-14 rounded-[var(--radius-md)] border border-[rgba(255,255,255,0.1)] bg-transparent cursor-pointer" />
                <span className="text-sm text-[rgba(255,255,255,0.6)] font-mono">{secondaryColor}</span>
              </div>
            </div>
          </div>
          <Button onClick={handleSave} loading={saving} disabled={loadFailed}>Save Branding</Button>
        </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
  );
}

function TeamMembersSection() {
  const { addToast } = useToast();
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
      <PremiumCard padding="lg">
        <PremiumCardHeader><PremiumCardTitle>Team Members</PremiumCardTitle></PremiumCardHeader>
        <PremiumCardContent><div className="space-y-3">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-12" />)}</div></PremiumCardContent>
      </PremiumCard>
    );
  }

  return (
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>Team Members</PremiumCardTitle>
        <Button size="sm" onClick={() => setShowInvite(!showInvite)}>
          {showInvite ? 'Cancel' : 'Invite Member'}
        </Button>
      </PremiumCardHeader>
      <PremiumCardContent>
        {showInvite && (
          <div className="mb-6 p-4 rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)] space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input placeholder="colleague@company.com" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} label="Email" />
              <Select label="Role" options={[
                { value: 'admin', label: 'Admin' }, { value: 'support_agent', label: 'Member' }, { value: 'viewer', label: 'Viewer' },
              ]} value={inviteRole} onChange={e => setInviteRole(e.target.value)} />
              <div className="flex items-end">
                <Button onClick={handleInvite} loading={inviting} disabled={!inviteEmail}>Create invite link</Button>
              </div>
            </div>
          </div>
        )}

        {inviteLink && (
          <div className="mb-6 p-4 rounded-[var(--radius-md)] bg-[rgba(31,157,107,0.1)] border border-[rgba(31,157,107,0.2)]">
            <p className="text-sm text-[#3DDC97] font-medium">Invite link for {inviteLink.email} — copy and share it now. It is shown only once{inviteLink.emailSent ? '; an invitation email was also sent.' : ' and no email was sent.'}</p>
            <p className="mt-1 text-xs text-[rgba(255,255,255,0.6)]">The invitee must sign in (or sign up) with that exact email address, then open this link{inviteLink.expiresAt ? ` before ${new Date(inviteLink.expiresAt).toLocaleDateString()}` : ''}.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="flex-1 text-sm text-white bg-[rgba(0,0,0,0.3)] px-3 py-2 rounded font-mono break-all">{inviteLink.url}</code>
              <div className="flex gap-2 shrink-0">
                <Button size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(inviteLink.url); addToast('Invite link copied', 'success'); } catch { addToast('Copy failed — select the link and copy it manually', 'error'); } }}>Copy link</Button>
                <Button size="sm" variant="ghost" onClick={() => setInviteLink(null)}>Dismiss</Button>
              </div>
            </div>
          </div>
        )}

        {loadFailed ? (
          <EmptyState icon="⚠️" title="Couldn't load team members" description="This is a loading error, not an empty team. Retry before inviting or removing anyone." primaryAction={{ label: 'Retry', onClick: loadMembers }} />
        ) : members.length === 0 ? (
          <EmptyState icon="👥" title="No team members" description="Invite your team to collaborate on this workspace." primaryAction={{ label: 'Invite Member', onClick: () => setShowInvite(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Team members">
              <thead>
                <tr className="border-b border-[rgba(255,255,255,0.06)] text-left text-[rgba(255,255,255,0.4)] text-xs uppercase tracking-wider">
                  <th className="py-3 pr-4 font-medium">Name</th>
                  <th className="py-3 pr-4 font-medium">Email</th>
                  <th className="py-3 pr-4 font-medium">Role</th>
                  <th className="py-3 pr-4 font-medium">Status</th>
                  <th className="py-3 pr-4 font-medium">Joined</th>
                  <th className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map(m => (
                  <tr key={m.id} className="border-b border-[rgba(255,255,255,0.04)] hover:bg-[rgba(255,255,255,0.02)] transition-colors">
                    <td className="py-3 pr-4 text-white font-medium">{m.name}</td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.6)]">{m.email}</td>
                    <td className="py-3 pr-4">
                      <Badge variant={m.role === 'admin' ? 'premium' : m.role === 'viewer' ? 'neutral' : 'info'}>{m.role}</Badge>
                    </td>
                    <td className="py-3 pr-4">
                      <Badge variant={m.status === 'active' ? 'success' : 'warning'} dot>{m.status}</Badge>
                    </td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{new Date(m.joinedAt).toLocaleDateString()}</td>
                    <td className="py-3">
                      <Button size="sm" variant="ghost" onClick={() => handleRemove(m.id)} aria-label={`Remove ${m.name}`}>Remove</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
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
      <PremiumCard padding="lg">
        <PremiumCardHeader><PremiumCardTitle>API Keys</PremiumCardTitle></PremiumCardHeader>
        <PremiumCardContent><div className="space-y-3">{[1, 2].map(i => <Skeleton key={i} variant="text" className="!h-16" />)}</div></PremiumCardContent>
      </PremiumCard>
    );
  }

  return (
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>API Keys</PremiumCardTitle>
        <Button size="sm" onClick={() => { setShowCreate(!showCreate); setGeneratedKey(null); }}>
          {showCreate ? 'Cancel' : 'Create API Key'}
        </Button>
      </PremiumCardHeader>
      <PremiumCardContent>
        {showCreate && (
          <div className="mb-6 p-4 rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)] space-y-4">
            <Input label="Key Name" value={newKeyName} onChange={e => setNewKeyName(e.target.value)} placeholder="Production API Key" />
            <div>
              <span className="text-sm font-medium text-[var(--color-neutral-700)]">Permissions</span>
              <div className="flex flex-col gap-2 mt-2">
                {API_KEY_PERMISSIONS.map(p => (
                  <label key={p.value} className="flex items-center gap-2.5 cursor-pointer">
                    <input type="checkbox" checked={newKeyPerms.includes(p.value)}
                      onChange={() => togglePermission(p.value)}
                      className="w-4 h-4 rounded border-[rgba(255,255,255,0.2)] bg-transparent accent-[var(--color-accent-600)]" />
                    <span className="text-sm text-[rgba(255,255,255,0.7)]">{p.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <Button onClick={handleCreate} loading={creating} disabled={!newKeyName}>Generate Key</Button>

          </div>
        )}


        {generatedKey && (
              <div className="p-3 rounded-[var(--radius-md)] bg-[rgba(31,157,107,0.1)] border border-[rgba(31,157,107,0.2)]">
                <p className="text-xs text-[#3DDC97] font-medium mb-2">Key generated — copy it now. It will not be shown again.</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-sm text-white bg-[rgba(0,0,0,0.3)] px-3 py-2 rounded font-mono break-all">{generatedKey}</code>
                  <Button size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(generatedKey); addToast('Copied to clipboard', 'success'); } catch { addToast('Copy failed — select the key and copy it manually', 'error'); } }}>
                    Copy
                  </Button>
                </div>
              </div>
        )}

        {loadFailed && keys.length === 0 ? (
          <EmptyState icon="⚠️" title="Couldn't load API keys" description="This is a loading error, not an empty list. Retry before creating or revoking keys."
            primaryAction={{ label: 'Retry', onClick: loadKeys }} />
        ) : keys.length === 0 ? (
          <EmptyState icon="🔑" title="No API keys" description="Create an API key to integrate with external services."
            primaryAction={{ label: 'Create API Key', onClick: () => setShowCreate(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="API keys">
              <thead>
                <tr className="border-b border-[rgba(255,255,255,0.06)] text-left text-[rgba(255,255,255,0.4)] text-xs uppercase tracking-wider">
                  <th className="py-3 pr-4 font-medium">Name</th>
                  <th className="py-3 pr-4 font-medium">Prefix</th>
                  <th className="py-3 pr-4 font-medium">Permissions</th>
                  <th className="py-3 pr-4 font-medium">Created</th>
                  <th className="py-3 pr-4 font-medium">Last Used</th>
                  <th className="py-3 pr-4 font-medium">Status</th>
                  <th className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {keys.map(k => (
                  <tr key={k.id} className="border-b border-[rgba(255,255,255,0.04)] hover:bg-[rgba(255,255,255,0.02)] transition-colors">
                    <td className="py-3 pr-4 text-white">{k.name}</td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] font-mono text-xs">{k.prefix}...</td>
                    <td className="py-3 pr-4"><div className="flex gap-1 flex-wrap">{k.permissions.map(p => <Badge key={p} variant="neutral" size="sm">{p}</Badge>)}</div></td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{new Date(k.createdAt).toLocaleDateString()}</td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString() : '—'}</td>
                    <td className="py-3 pr-4"><Badge variant={k.status === 'active' ? 'success' : 'error'} dot size="sm">{k.status}</Badge></td>
                    <td className="py-3 flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => { if (window.confirm('Rotate this key? The old key stops working immediately.')) handleRotate(k.id); }}>Rotate</Button>
                      <Button size="sm" variant="ghost" onClick={() => { if (window.confirm('Revoke this key? Integrations using it will stop.')) handleRevoke(k.id); }}>Revoke</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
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
      <PremiumCard padding="lg">
        <PremiumCardHeader><PremiumCardTitle>Webhooks</PremiumCardTitle></PremiumCardHeader>
        <PremiumCardContent><div className="space-y-3">{[1, 2].map(i => <Skeleton key={i} variant="text" className="!h-16" />)}</div></PremiumCardContent>
      </PremiumCard>
    );
  }

  return (
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>Webhooks</PremiumCardTitle>
        <Button size="sm" onClick={() => { if (!showForm) resetForm(); setShowForm(!showForm); }}>
          {showForm ? 'Cancel' : 'Add Webhook'}
        </Button>
      </PremiumCardHeader>
      <PremiumCardContent>
        {showForm && (
          <div className="mb-6 p-4 rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)] space-y-4">
            <Input label="Payload URL" value={formUrl} onChange={e => setFormUrl(e.target.value)} placeholder="https://example.com/webhook" />
            <div>
              <span className="text-sm font-medium text-[var(--color-neutral-700)]">Events</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                {WEBHOOK_EVENTS.map(ev => (
                  <label key={ev} className="flex items-center gap-2.5 cursor-pointer">
                    <input type="checkbox" checked={formEvents.includes(ev)}
                      onChange={() => toggleEvent(ev)}
                      className="w-4 h-4 rounded border-[rgba(255,255,255,0.2)] bg-transparent accent-[var(--color-accent-600)]" />
                    <span className="text-sm text-[rgba(255,255,255,0.7)]">{ev}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-4">
              <Switch checked={formActive} onChange={setFormActive} label="Active" />
              <Button onClick={handleSave} loading={saving} disabled={!formUrl || formEvents.length === 0}>
                {editingId ? 'Update Webhook' : 'Create Webhook'}
              </Button>
            </div>
          </div>
        )}

        {generatedSecret && (
          <div className="mb-6 p-4 rounded-[var(--radius-md)] bg-[rgba(31,157,107,0.1)] border border-[rgba(31,157,107,0.2)]">
            <p className="text-sm text-[#3DDC97] font-medium">Signing secret for {generatedSecret.url} — copy it now. It will not be shown again.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="flex-1 text-sm text-white bg-[rgba(0,0,0,0.3)] px-3 py-2 rounded font-mono break-all">{generatedSecret.secret}</code>
              <div className="flex gap-2 shrink-0">
                <Button size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(generatedSecret.secret); addToast('Signing secret copied', 'success'); } catch { addToast('Copy failed — select the secret and copy it manually', 'error'); } }}>Copy secret</Button>
                <Button size="sm" variant="ghost" onClick={() => setGeneratedSecret(null)}>Dismiss</Button>
              </div>
            </div>
          </div>
        )}

        {loadFailed ? (
          <EmptyState icon="⚠️" title="Couldn't load webhooks" description="This is a loading error, not an empty list. Retry before adding or deleting webhooks." primaryAction={{ label: 'Retry', onClick: loadWebhooks }} />
        ) : webhooks.length === 0 ? (
          <EmptyState icon="🔗" title="No webhooks configured" description="Send real-time events to your own endpoints."
            primaryAction={{ label: 'Add Webhook', onClick: () => setShowForm(true) }} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Webhooks">
              <thead>
                <tr className="border-b border-[rgba(255,255,255,0.06)] text-left text-[rgba(255,255,255,0.4)] text-xs uppercase tracking-wider">
                  <th className="py-3 pr-4 font-medium">URL</th>
                  <th className="py-3 pr-4 font-medium">Events</th>
                  <th className="py-3 pr-4 font-medium">Status</th>
                  <th className="py-3 pr-4 font-medium">Last Success</th>
                  <th className="py-3 pr-4 font-medium">Failures</th>
                  <th className="py-3 pr-4 font-medium">Created</th>
                  <th className="py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {webhooks.map(wh => (
                  <tr key={wh.id} className="border-b border-[rgba(255,255,255,0.04)] hover:bg-[rgba(255,255,255,0.02)] transition-colors">
                    <td className="py-3 pr-4 text-white font-mono text-xs max-w-[200px] truncate">{wh.url}</td>
                    <td className="py-3 pr-4"><div className="flex gap-1 flex-wrap">{wh.events.map(ev => <Badge key={ev} variant="info" size="sm">{ev}</Badge>)}</div></td>
                    <td className="py-3 pr-4"><Badge variant={wh.isActive ? 'success' : 'neutral'} dot size="sm">{wh.isActive ? 'Active' : 'Inactive'}</Badge></td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{wh.lastSuccessAt ? new Date(wh.lastSuccessAt).toLocaleDateString() : '—'}</td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{wh.consecutiveFailures ?? 0}</td>
                    <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs">{new Date(wh.createdAt).toLocaleDateString()}</td>
                    <td className="py-3 flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => openEdit(wh)}>Edit</Button>
                      <Button size="sm" variant="ghost" onClick={() => handleRegenerateSecret(wh)}>New secret</Button>
                      <Button size="sm" variant="ghost" onClick={() => handleDelete(wh.id)}>Delete</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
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
      <PremiumCard padding="lg">
        <PremiumCardHeader><PremiumCardTitle>Billing</PremiumCardTitle></PremiumCardHeader>
        <PremiumCardContent><div className="space-y-4">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" />)}</div></PremiumCardContent>
      </PremiumCard>
    );
  }

  const usagePct = (used: number, limit: number) => limit > 0 ? Math.min(Math.round((used / limit) * 100), 100) : 0;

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
    <div className="space-y-6">
      <PremiumCard padding="lg">
        <PremiumCardHeader>
          <PremiumCardTitle>Current Plan</PremiumCardTitle>
        </PremiumCardHeader>
        <PremiumCardContent>
          {plan ? (
            <div className="space-y-5">
              <div className="flex items-center justify-between p-4 rounded-[var(--radius-md)] bg-[rgba(168,36,75,0.08)] border border-[rgba(168,36,75,0.15)]">
                <div>
                  <h3 className="text-xl font-bold text-white">{plan.planName || plan.name || 'Free'}</h3>
                  <p className="text-2xl font-bold text-white mt-1">
                    {typeof plan.price === 'number' ? `$${plan.price}` : '—'}
                    <span className="text-sm font-normal text-[rgba(255,255,255,0.5)]">/{plan.interval || 'month'}</span>
                  </p>
                  <p className="text-sm text-[rgba(255,255,255,0.5)] mt-1">Powering your autonomous AI sales agent</p>
                  {plan.status && (
                    <p className="text-sm text-[rgba(255,255,255,0.5)] mt-1 capitalize">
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
                <h4 className="text-sm font-medium text-[rgba(255,255,255,0.6)] mb-3">Features</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {plan.features.map((f, i) => (
                    <div key={i} className="flex items-center gap-2 text-sm text-[rgba(255,255,255,0.7)]">
                      <svg className="h-4 w-4 text-[#3DDC97] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                      {f}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex justify-between text-sm mb-1.5">
                    <span className="text-[rgba(255,255,255,0.5)]">Conversations</span>
                    <span className="text-white">{plan.conversationsUsed} / {plan.conversationsLimit}</span>
                  </div>
                  <div className="h-2 rounded-full bg-[rgba(255,255,255,0.06)] overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-[var(--color-accent-600)] to-[#C94F72] transition-all" style={{ width: `${usagePct(plan.conversationsUsed, plan.conversationsLimit)}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-sm mb-1.5">
                    <span className="text-[rgba(255,255,255,0.5)]">Documents</span>
                    <span className="text-white">{plan.documentsUsed} / {plan.documentsLimit}</span>
                  </div>
                  <div className="h-2 rounded-full bg-[rgba(255,255,255,0.06)] overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-[var(--color-accent-600)] to-[#C94F72] transition-all" style={{ width: `${usagePct(plan.documentsUsed, plan.documentsLimit)}%` }} />
                  </div>
                </div>
              </div>

              <div className="pt-2">
                <Button variant="secondary" size="sm" onClick={handleManageSubscription}>
                  Manage Subscription
                </Button>
              </div>
              <div className="pt-2">
                <p className="text-sm text-[rgba(255,255,255,0.5)] text-center">
                  {plan.whopMembershipId
                    ? 'Payment details are managed securely in the Whop customer portal.'
                    : 'No payment method on file — you will be asked at checkout when you upgrade.'}
                </p>
              </div>
            </div>
          ) : planError ? (
            <div className="space-y-3">
              <p className="text-[rgba(255,255,255,0.5)] text-sm">Couldn’t load your current plan — {planError}</p>
              <Button variant="secondary" size="sm" onClick={loadData}>Retry</Button>
            </div>
          ) : (
            <p className="text-[rgba(255,255,255,0.5)] text-sm">No active plan found.</p>
          )}
        </PremiumCardContent>
      </PremiumCard>

      <PremiumCard padding="lg">
        <PremiumCardHeader>
          <PremiumCardTitle>Payment Method</PremiumCardTitle>
        </PremiumCardHeader>
        <PremiumCardContent>
          <p className="text-sm text-[rgba(255,255,255,0.5)]">
            {plan?.whopMembershipId
              ? 'Your card is held by Whop, our payment provider — use Manage Subscription above to view or update it. We never store card details.'
              : 'No payment method on file. When you upgrade, checkout is handled securely by Whop.'}
          </p>
        </PremiumCardContent>
      </PremiumCard>

      <PremiumCard padding="lg">
        <PremiumCardHeader>
          <PremiumCardTitle>Invoices</PremiumCardTitle>
        </PremiumCardHeader>
        <PremiumCardContent>
          {invoicesError ? (
            <div className="space-y-3">
              <p className="text-[rgba(255,255,255,0.5)] text-sm">Couldn’t load invoices — {invoicesError}</p>
              <Button variant="secondary" size="sm" onClick={loadData}>Retry</Button>
            </div>
          ) : invoices.length === 0 ? (
            <p className="text-[rgba(255,255,255,0.4)] text-sm">No invoices yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label="Invoices">
                <thead>
                  <tr className="border-b border-[rgba(255,255,255,0.06)] text-left text-[rgba(255,255,255,0.4)] text-xs uppercase tracking-wider">
                    <th className="py-3 pr-4 font-medium">Date</th>
                    <th className="py-3 pr-4 font-medium">Amount</th>
                    <th className="py-3 pr-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map(inv => (
                    <tr key={inv.id} className="border-b border-[rgba(255,255,255,0.04)]">
                      <td className="py-3 pr-4 text-white">{(() => { const d = new Date(inv.paidAt || inv.periodStart || ''); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(); })()}</td>
                      <td className="py-3 pr-4 text-white">{inv.currency} {typeof inv.amount === 'number' ? inv.amount.toFixed(2) : '—'}</td>
                      <td className="py-3 pr-4">
                        <Badge variant={inv.status === 'paid' ? 'success' : inv.status === 'pending' ? 'warning' : 'error'} size="sm">{inv.status}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PremiumCardContent>
      </PremiumCard>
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
    <PremiumCard padding="lg">
      <PremiumCardHeader><PremiumCardTitle>Security Settings</PremiumCardTitle></PremiumCardHeader>
      <PremiumCardContent>
        <div className="space-y-6 max-w-xl">
          <div>
            <p className="text-sm font-medium text-[var(--color-neutral-700)] mb-1">Change Password</p>
            <p className="text-xs text-[rgba(255,255,255,0.4)] mb-3">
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
          <Button onClick={handleChangePassword} loading={saving}
            disabled={!currentPassword || !newPassword || !confirmPassword}>
            Change Password
          </Button>
        </div>
      </PremiumCardContent>
    </PremiumCard>
  );
}

function NotificationsSection() {
  const { addToast } = useToast();
  const { tenant } = useAuth();
  // Only wired controls remain: the email toggle gates lead-alert email
  // dispatch and the Slack URL is used for lead alerts (see the API's
  // lead notifier). Weekly/monthly/error/billing/in-app toggles were
  // removed — nothing ever sent those notifications.
  const [emailLeadAlerts, setEmailLeadAlerts] = useState(true);
  const [slackWebhookUrl, setSlackWebhookUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenant?.id) { setLoading(false); return; }
    let cancelled = false;
    fetchTenant(tenant.id)
      .then(t => {
        if (cancelled) return;
        const st = t.settings;
        if (typeof st.emailLeadAlerts === 'boolean') setEmailLeadAlerts(st.emailLeadAlerts);
        if (typeof st.slackWebhookUrl === 'string') setSlackWebhookUrl(st.slackWebhookUrl);
      })
      .catch(() => { if (!cancelled) { setLoadFailed(true); addToast('Failed to load notification settings', 'error'); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenant?.id, addToast]);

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
    <PremiumCard padding="lg">
      <PremiumCardHeader><PremiumCardTitle>Notification Preferences</PremiumCardTitle></PremiumCardHeader>
      <PremiumCardContent>
        {loading ? (
          <div className="space-y-3 max-w-xl">{[1, 2, 3].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : (
        <div className="space-y-6 max-w-xl">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-white">Email lead alerts</p>
              <p className="text-xs text-[rgba(255,255,255,0.4)] mt-0.5">
                Email the workspace when a new lead is captured. Turning this off
                stops lead-alert email only; Slack alerts below still fire.
              </p>
            </div>
            <Switch checked={emailLeadAlerts} onChange={setEmailLeadAlerts} ariaLabel="Email lead alerts" />
          </div>

          <Input label="Slack Webhook URL (lead alerts)" value={slackWebhookUrl}
            onChange={e => setSlackWebhookUrl(e.target.value)}
            placeholder="https://hooks.slack.com/services/..." />

          <Button onClick={handleSave} loading={saving} disabled={loadFailed}>Save Notification Settings</Button>
        </div>
        )}
      </PremiumCardContent>
    </PremiumCard>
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
    <PremiumCard padding="lg">
      <PremiumCardHeader><PremiumCardTitle>Accessibility &amp; Display</PremiumCardTitle></PremiumCardHeader>
      <PremiumCardContent>
        <div className="space-y-6 max-w-xl">
          <p className="text-sm text-[rgba(255,255,255,0.6)]">
            These apply immediately and are saved on this browser only, so each
            person can set up their own screen without changing the workspace
            for anyone else.
          </p>
          <div className="space-y-4">
            {DISPLAY_PREFERENCE_ROWS.map(row => (
              <div key={row.key} className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-white">{row.title}</p>
                  <p id={`display-pref-${row.key}-desc`} className="text-xs text-[rgba(255,255,255,0.4)] mt-0.5">{row.description}</p>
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
          <Button
            onClick={() => { apply({ ...DEFAULT_DISPLAY_PREFERENCES }); addToast('Display preferences reset', 'success'); }}
          >
            Reset to defaults
          </Button>
        </div>
      </PremiumCardContent>
    </PremiumCard>
  );
}

function AuditLogsSection() {
  const { addToast } = useToast();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [eventType, setEventType] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '50', page: String(page) });
      if (search) params.set('search', search);
      if (eventType !== 'all') params.set('resourceType', eventType);
      // Backend returns { entries } with createdAt/userName/eventType/resourceType
      // — map onto the UI's timestamp/user/action/resource shape.
      const res = await apiClient.get<{ entries: Array<{ id: string; createdAt: string; userName: string | null; eventType: string; resourceType: string; details: string }>; total: number }>(`/audit?${params}`);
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
      setLoadFailed(true);
      addToast('Failed to load audit logs', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast, search, eventType, page]);

  useEffect(() => { loadLogs(); }, [loadLogs]);

  const handleExport = () => {
    const csv = [
      ['Timestamp', 'User', 'Action', 'Resource', 'Details'].join(','),
      ...logs.map(l => [l.timestamp, l.user, l.action, l.resource, `"${l.details.replace(/"/g, '""')}"`].join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
    addToast(`Exported ${logs.length} log entries from this page`, 'success');
  };

  return (
    <PremiumCard padding="lg">
      <PremiumCardHeader>
        <PremiumCardTitle>Audit Logs</PremiumCardTitle>
        <Button size="sm" variant="secondary" onClick={handleExport} disabled={logs.length === 0}>
          CSV Export (this page)
        </Button>
      </PremiumCardHeader>
      <PremiumCardContent>
        <div className="flex flex-col sm:flex-row gap-3 mb-5">
          <div className="flex-1">
            <Input placeholder="Search logs..." value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
              aria-label="Search audit logs" />
          </div>
          <div className="w-full sm:w-48">
            <Select options={EVENT_TYPE_OPTIONS} value={eventType} onChange={e => { setEventType(e.target.value); setPage(1); }} />
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">{[1, 2, 3, 4, 5].map(i => <Skeleton key={i} variant="text" className="!h-10" />)}</div>
        ) : loadFailed && logs.length === 0 ? (
          <EmptyState icon="⚠️" title="Couldn't load audit logs" description="This is a loading error, not an empty log. Retry to see workspace activity."
            primaryAction={{ label: 'Retry', onClick: loadLogs }} />
        ) : logs.length === 0 ? (
          <EmptyState icon="📋" title="No audit logs found" description="Actions performed in this workspace will appear here." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label="Audit logs">
                <thead>
                  <tr className="border-b border-[rgba(255,255,255,0.06)] text-left text-[rgba(255,255,255,0.4)] text-xs uppercase tracking-wider">
                    <th className="py-3 pr-4 font-medium">Timestamp</th>
                    <th className="py-3 pr-4 font-medium">User</th>
                    <th className="py-3 pr-4 font-medium">Action</th>
                    <th className="py-3 pr-4 font-medium">Resource</th>
                    <th className="py-3 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map(log => (
                    <tr key={log.id} className="border-b border-[rgba(255,255,255,0.04)] hover:bg-[rgba(255,255,255,0.02)] transition-colors">
                      <td className="py-3 pr-4 text-[rgba(255,255,255,0.5)] text-xs whitespace-nowrap">{new Date(log.timestamp).toLocaleString()}</td>
                      <td className="py-3 pr-4 text-white">{log.user}</td>
                      <td className="py-3 pr-4"><Badge variant="neutral" size="sm">{log.action}</Badge></td>
                      <td className="py-3 pr-4 text-[rgba(255,255,255,0.6)] text-xs font-mono">{log.resource}</td>
                      <td className="py-3 text-[rgba(255,255,255,0.5)] text-xs max-w-[200px] truncate">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-4 mt-4 border-t border-[rgba(255,255,255,0.06)]">
                <span className="text-xs text-[rgba(255,255,255,0.4)]">Page {page} of {totalPages}</span>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</Button>
                  <Button size="sm" variant="ghost" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </PremiumCardContent>
    </PremiumCard>
  );
}

function DangerZoneSection() {
  const { addToast } = useToast();
  const { tenant, user, logout } = useAuth();
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false);
  const [accountEmail, setAccountEmail] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  const handleDeleteAccount = async () => {
    setDeletingAccount(true);
    try {
      await apiClient.delete('/account', { confirmEmail: accountEmail.trim() });
      addToast('Account deleted', 'success');
      logout();
      navigate('/login', { replace: true });
    } catch {
      addToast('Failed to delete account — check the email matches your account', 'error');
      setDeletingAccount(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!tenant?.id) return;
    setDeleting(true);
    try {
      await apiClient.delete(`/tenants/${tenant.id}`);
      addToast('Workspace deleted', 'success');
      logout();
      navigate('/login', { replace: true });
    } catch {
      addToast('Failed to delete workspace', 'error');
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  return (
    <div className="space-y-6">
      <PremiumCard padding="lg" className="border-[rgba(201,59,59,0.3)] bg-[rgba(201,59,59,0.04)]">
        <PremiumCardHeader>
          <PremiumCardTitle className="text-[#F26D6D]">Danger Zone</PremiumCardTitle>
        </PremiumCardHeader>
        <PremiumCardContent>
          <p className="text-sm text-[rgba(255,255,255,0.5)] mb-6">
            Destructive actions are irreversible. Proceed with caution.
          </p>

          <div className="p-4 rounded-[var(--radius-md)] border border-[rgba(201,59,59,0.2)] bg-[rgba(201,59,59,0.04)]">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-white">Delete Workspace</p>
                <p className="text-xs text-[rgba(255,255,255,0.4)] mt-0.5">
                  Permanently delete this workspace and all its data. This action cannot be undone.
                </p>
              </div>
              <div className="shrink-0 ml-4">
                {confirmDelete ? (
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="danger" onClick={handleDeleteWorkspace} loading={deleting}>Confirm</Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>Delete my workspace</Button>
                )}
              </div>
            </div>
          </div>
          <div className="p-4 mt-4 rounded-[var(--radius-md)] border border-[rgba(201,59,59,0.2)] bg-[rgba(201,59,59,0.04)]">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-white">Delete Account</p>
                <p className="text-xs text-[rgba(255,255,255,0.4)] mt-0.5">
                  Permanently delete your account and every workspace you own, including all
                  conversations, leads and knowledge base data. This action cannot be undone.
                </p>
              </div>
              <div className="shrink-0 ml-4">
                {confirmAccountDelete ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="email"
                      value={accountEmail}
                      onChange={(e) => setAccountEmail(e.target.value)}
                      placeholder={user?.email || 'Type your account email'}
                      className="px-3 py-2 text-sm rounded-[var(--radius-md)] bg-[rgba(255,255,255,0.04)] border border-[rgba(255,255,255,0.1)] text-white placeholder:text-[rgba(255,255,255,0.3)]"
                    />
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={handleDeleteAccount}
                      loading={deletingAccount}
                      disabled={!user?.email || accountEmail.trim().toLowerCase() !== user.email.toLowerCase()}
                    >
                      Confirm
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmAccountDelete(false)}>Cancel</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="danger" onClick={() => setConfirmAccountDelete(true)}>Delete my account</Button>
                )}
              </div>
            </div>
          </div>
        </PremiumCardContent>
      </PremiumCard>
    </div>
  );
}
