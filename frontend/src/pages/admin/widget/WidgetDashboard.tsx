import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { useAuth } from '../../../lib/auth-context';
import { apiClient } from '../../../lib/api-client';
import { useToast } from '../../../components/ui/Toast';
import { cn } from '../../../utils/cn';
import { PageHead, DashButton, Panel, EmptyState } from '../../../components/dash/ui';
import { Palette, Code, Copy, Check, Mail, Send, Trash2, Globe, ShieldAlert } from 'lucide-react';
import { buildWidgetSnippet } from '../../../lib/widget-snippet';
import { safeHexColor } from '../../../lib/branding-safe';
import { canManageWidgetConfig } from '../../../lib/owner-powers-core';
import { WIDGET_LOCALE_OPTIONS, isRtlWidgetLocale, widgetLocaleChoice, widgetLocaleLabel } from '../../../lib/widget-locale-core';
import { isTransientTenantLoadError } from '../../../lib/settings-tenant-core';

// Every preset must pass WCAG AA 4.5:1 for white text on it (widget
// launcher/header/bubble are white-on-primary). #5DCAA5 (2.01:1) and
// #B4762C (3.77:1) replaced with passing shades of the same hues.
const COLOR_PRESETS = ['#0F6E56', '#12866A', '#0B7A5C', '#0B4F3F', '#1F7A8C', '#9A5F1F', '#8A3D62', '#2E3A46'];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = (hex || '').replace('#', '').trim();
  const full = m.length === 3 ? m.split('').map(c => c + c).join('') : m;
  const n = parseInt(full, 16);
  if (Number.isNaN(n) || full.length !== 6) return { r: 128, g: 128, b: 128 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}
const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const isValidHex = (v: string) => HEX_RE.test(v.trim());

const TABS = [{ id: 'vanilla', label: 'HTML' }, { id: 'react', label: 'React' }, { id: 'wordpress', label: 'WordPress' }, { id: 'shopify', label: 'Shopify' }, { id: 'webflow', label: 'Webflow' }] as const;
const DEFAULT_SNIPPET = buildWidgetSnippet('vanilla', { tenantId: 'YOUR_TENANT_SLUG' });
// Plain install steps per platform. Only generic, always-true guidance:
// where site-wide code goes on each platform, never a promise about a
// specific theme, plan, or plugin.
const INSTALL_STEPS: Record<string, { title: string; steps: string[] }> = {
  shopify: {
    title: 'Adding it in Shopify',
    steps: [
      'Copy the install code above.',
      'In Shopify, go to Online Store, then Themes.',
      'On your live theme, open the ... menu and choose Edit code.',
      'Open theme.liquid, paste the code just before </body>, then Save.',
      'Open your store and check the chat button appears.',
    ],
  },
  wordpress: {
    title: 'Adding it in WordPress',
    steps: [
      'Copy the install code above.',
      'In WordPress, open the area your site uses for site-wide footer code (many sites use a header-and-footer code plugin, or the theme settings).',
      'Paste the code in the footer area so it loads on every page, then save.',
      'Open your website and check the chat button appears.',
    ],
  },
  webflow: {
    title: 'Adding it in Webflow',
    steps: [
      'Copy the install code above.',
      'In Webflow, open Site settings, then Custom code (available on plans that allow custom code).',
      'Paste the code into the Footer code area and save.',
      'Publish your site, then open it and check the chat button appears.',
    ],
  },
  react: {
    title: 'Adding it to your app',
    steps: [
      'Copy the install code above.',
      "Paste it just before </body> in your app's main HTML file (often index.html), or in your root layout so it loads on every page.",
      'Deploy, then open your site and check the chat button appears.',
    ],
  },
  vanilla: {
    title: 'Adding it to your website',
    steps: [
      'Copy the install code above.',
      'Paste it just before the closing </body> tag on every page, or in the site-wide footer code area if your website builder has one.',
      'Save or publish, then open your website and check the chat button appears.',
    ],
  },
};

/**
 * Allowed-domains editor + pause kill-switch. Loads its own security
 * fields from the owner-only endpoint (the public config surface never
 * carries the allowlist), so it stays usable even when the public
 * config load is refused — e.g. a new tenant with no domain added yet,
 * or while the widget is paused. That is exactly when the owner needs
 * this panel.
 */
interface WidgetSecurityFields {
  allowedDomains?: string[];
  allowlistRequired?: boolean;
  widgetPaused?: boolean;
  websiteDomain?: string | null;
  websiteDomains?: string[];
  websiteDomainAllowed?: boolean | null;
  allowedDomainsInvalid?: boolean;
}

function AllowedDomainsPanel({ initial }: { initial?: WidgetSecurityFields | null }) {
  const { addToast } = useToast();
  // When the page load already fetched owner-config, seed from it
  // instead of firing a second identical request (dash0153); the
  // self-fetch remains for the load-failed branch, where this
  // panel must stay usable on its own.
  const [domains, setDomains] = useState<string[] | null>(
    initial ? (Array.isArray(initial.allowedDomains) ? initial.allowedDomains : []) : null,
  );
  const [savedDomains, setSavedDomains] = useState<string[]>(
    initial && Array.isArray(initial.allowedDomains) ? initial.allowedDomains : [],
  );
  const [allowlistRequired, setAllowlistRequired] = useState(initial?.allowlistRequired === true);
  const [widgetPaused, setWidgetPaused] = useState(initial?.widgetPaused === true);
  const [websiteDomains, setWebsiteDomains] = useState<string[]>(
    Array.isArray(initial?.websiteDomains) ? initial.websiteDomains : [],
  );
  const [allowedDomainsInvalid, setAllowedDomainsInvalid] = useState(initial?.allowedDomainsInvalid === true);
  const [domainInput, setDomainInput] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [savingDomains, setSavingDomains] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await apiClient.get<WidgetSecurityFields>('/widget/owner-config');
      const list = Array.isArray(res.allowedDomains) ? res.allowedDomains : [];
      setDomains(list);
      setSavedDomains(list);
      setAllowlistRequired(res.allowlistRequired === true);
      setWidgetPaused(res.widgetPaused === true);
      setWebsiteDomains(Array.isArray(res.websiteDomains) ? res.websiteDomains : []);
      setAllowedDomainsInvalid(res.allowedDomainsInvalid === true);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => { if (!initial) load(); }, [load, initial]);

  // Mirror of the canonical server normalizer
  // (saas-core widget/allowed-domains.ts): wildcard-with-port is
  // invalid (never matches), IDN is stored as punycode.
  const normalizeDomain = (raw: string) => {
    let clean = raw.trim().toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0];
    if (/[?#@\s]/.test(clean)) return '';
    const wildcard = clean.startsWith('*.');
    const hostPart = wildcard ? clean.slice(2) : clean;
    if (wildcard && hostPart.includes(':')) return '';
    let host = (wildcard ? hostPart : hostPart.split(':')[0]).replace(/\.$/, '');
    if (/[^\x00-\x7f]/.test(host)) {
      try { host = new URL(`https://${host}`).hostname.replace(/\.$/, ''); } catch { return ''; }
    }
    return wildcard ? `*.${host}` : host;
  };
  const DOMAIN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

  const addDomain = () => {
    const clean = normalizeDomain(domainInput);
    if (!clean || (clean !== 'localhost' && !DOMAIN_RE.test(clean))) {
      addToast('Enter a domain like yourstore.com (no https:// needed)', 'error');
      return;
    }
    if (domains && !domains.includes(clean)) setDomains([...domains, clean]);
    setDomainInput('');
  };

  const domainsDirty = domains !== null
    && JSON.stringify(domains) !== JSON.stringify(savedDomains);

  const saveDomains = async (confirmLockout = false) => {
    if (!domains) return;
    setSavingDomains(true);
    try {
      const res = await apiClient.patch<{ config?: { allowedDomains?: string[] } }>(
        '/widget/config',
        { allowedDomains: domains, ...(confirmLockout ? { confirmLockout: true } : {}) },
      );
      const saved = Array.isArray(res.config?.allowedDomains) ? res.config.allowedDomains : domains;
      setDomains(saved);
      setSavedDomains(saved);
      setAllowedDomainsInvalid(false);
      addToast('Allowed domains saved', 'success');
    } catch (err: any) {
      // Server self-lockout guard: removing your own website domain
      // needs an explicit confirm, then the same save retries.
      if (err?.code === 'DOMAIN_LOCKOUT_CONFIRM_REQUIRED') {
        setSavingDomains(false);
        const ok = window.confirm(
          'This removes your own website domain from the allowed list — your chat will stop working on your website. Save anyway?',
        );
        if (ok) await saveDomains(true);
        return;
      }
      addToast('Failed to save allowed domains', 'error');
    } finally { setSavingDomains(false); }
  };

  const togglePause = async () => {
    const next = !widgetPaused;
    setTogglingPause(true);
    try {
      await apiClient.patch('/widget/config', { widgetPaused: next });
      setWidgetPaused(next);
      addToast(next ? 'Chat paused — visitors will not see it until you resume' : 'Chat resumed', 'success');
    } catch {
      addToast('Failed to update chat pause', 'error');
    } finally { setTogglingPause(false); }
  };

  if (loadError) {
    return (
      <Panel>
        <h2 className="text-[15px] font-bold tracking-tight">Allowed domains</h2>
        <p className="mt-1 text-sm text-muted-foreground">Couldn&apos;t load your domain settings. Nothing was changed.</p>
        <div className="mt-4"><DashButton variant="ghost" onClick={load}>Retry</DashButton></div>
      </Panel>
    );
  }
  if (domains === null) {
    return <div className="h-48 animate-pulse rounded-3xl border border-hairline bg-surface" aria-label="Loading allowed domains" />;
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-bold tracking-tight">Allowed domains</h2>
          <p className="mt-1 text-sm text-muted-foreground">Your chat only works on these websites. Your website domain (and its www version) is added automatically when you save your website, scan it, or verify the install.</p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold"><Globe className="size-3" /> {domains.length} domain{domains.length === 1 ? '' : 's'}</span>
      </div>

      {widgetPaused && (
        <div className="mt-5 flex gap-3 rounded-2xl border border-error-500/40 bg-surface-2/60 p-4" role="alert">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-error-500" />
          <p className="text-sm text-foreground"><span className="font-semibold">Chat is paused.</span> Visitors cannot open or use the chat on any website until you resume it below.</p>
        </div>
      )}
      {allowedDomainsInvalid && (
        <div className="mt-5 flex gap-3 rounded-2xl border border-error-500/40 bg-surface-2/60 p-4" role="alert">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-error-500" />
          <p className="text-sm text-foreground"><span className="font-semibold">Your saved domain list is damaged</span> — chat is paused on every website until you save the list below again.</p>
        </div>
      )}
      {websiteDomains.length > 0 && websiteDomains.some(d => !domains.includes(d)) && (
        <div className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/40 bg-surface-2/60 p-4" role="alert">
          <ShieldAlert className="size-5 shrink-0 text-error-500" />
          <p className="min-w-0 flex-1 text-sm text-foreground">
            <span className="font-semibold">Your website domain {websiteDomains.filter(d => !domains.includes(d)).join(', ')} is not allowed</span> — visitors there cannot open your chat.
          </p>
          <DashButton
            variant="ghost"
            className="h-10 shrink-0 px-4 text-xs"
            onClick={() => setDomains([...domains, ...websiteDomains.filter(d => !domains.includes(d))])}
          >
            Add my website domain
          </DashButton>
        </div>
      )}
      {domains.length === 0 && (
        <div className="mt-5 flex gap-3 rounded-2xl border border-error-500/40 bg-surface-2/60 p-4" role="alert">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-error-500" />
          <p className="text-sm text-foreground">
            {allowlistRequired
              ? <><span className="font-semibold">No domain added yet — your chat is not live on any website.</span> Add your website domain below and save, then add the install code to that site.</>
              : <><span className="font-semibold">No domains listed — anyone can put your chat on any website</span> and use up your plan. Add your own domains below to restrict it to your sites only.</>}
          </p>
        </div>
      )}

      <div className="mt-5 space-y-2">
        {domains.map(d => (
          <div key={d} className="flex items-center gap-3 rounded-xl border border-hairline bg-surface-2/60 p-3">
            <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground/80">{d}</span>
            <button onClick={() => setDomains(domains.filter(x => x !== d))} className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-surface hover:text-error-500" aria-label={`Remove \u2068${d}\u2069`}>
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <label htmlFor="widget-allowed-domain" className="sr-only">Add a domain</label>
        <input
          id="widget-allowed-domain"
          placeholder="yourstore.com"
          value={domainInput}
          onChange={e => setDomainInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') addDomain(); }}
          className="min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40"
        />
        <DashButton variant="ghost" onClick={addDomain} className="h-10 shrink-0 px-4 text-xs">Add domain</DashButton>
        <DashButton onClick={() => saveDomains()} disabled={savingDomains || !domainsDirty} className="h-10 shrink-0 px-4 text-xs">
          {savingDomains ? 'Saving…' : 'Save domains'}
        </DashButton>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Use *.yourstore.com to allow all subdomains.
        {allowlistRequired && ' Saving an empty list keeps the chat off everywhere until a domain is added.'}
      </p>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface-2/60 p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Pause chat</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Instantly stop the chat on every website — for example if someone is abusing it. Resume anytime.</p>
        </div>
        <button
          role="switch"
          aria-checked={widgetPaused}
          aria-label="Pause chat"
          disabled={togglingPause}
          onClick={togglePause}
          className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60', widgetPaused ? 'bg-error-500' : 'bg-surface-2 border border-hairline')}
        >
          <span className={cn('absolute top-1/2 size-5 -translate-y-1/2 rounded-full bg-white shadow-soft transition-all', widgetPaused ? 'start-[calc(100%-1.375rem)]' : 'start-0.5')} />
        </button>
      </div>
    </Panel>
  );
}

export default function WidgetDashboard() {
  const navigate = useNavigate(); const { user, tenant, loading: authLoading } = useAuth(); const { addToast } = useToast();
  // Every read and power on this page is owner/admin server-side
  // (widget token, owner-config, config save, domains, pause), but
  // the route opens for any role — mirror the gate so viewer/support
  // members get an honest who-can panel, not dead buttons, a fake
  // "set up your business" state, or Retry panels that can never
  // succeed (dash0432, same class as dash0232/dash0353).
  const canManage = canManageWidgetConfig(user?.role);
  const workspaceName = tenant?.name || 'Conversation Engine';
  const [primaryColor, setPrimaryColor] = useState('#006248');
  const [position, setPosition] = useState<'right' | 'left'>('right');
  const [welcomeMessage, setWelcomeMessage] = useState('Hi! What brings you here today?');
  const [placeholder, setPlaceholder] = useState('Ask us anything');
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>([]);
  const [questionInput, setQuestionInput] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoOpenDelay, setAutoOpenDelay] = useState(3);
  const [activeTab, setActiveTab] = useState('vanilla');
  const [agentId, setAgentId] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  // A failed load must never fall through to the editable defaults below:
  // saving them would overwrite the real saved config with factory values.
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const [businessProfile, setBusinessProfile] = useState<Record<string, unknown> | null>(null);
  const [customPrimaryColor, setCustomPrimaryColor] = useState('#006248');
  const [customHeaderBg, setCustomHeaderBg] = useState('#006248');
  const [autoDetectTheme, setAutoDetectTheme] = useState(true);
  const [locale, setLocale] = useState<string>('auto');
  const [settingsLanguage, setSettingsLanguage] = useState<string | null>(null);
  const [detectedPrimaryColor, setDetectedPrimaryColor] = useState<string | null>(null);
  const [detectedHeaderBg, setDetectedHeaderBg] = useState<string | null>(null);
  const [securityInitial, setSecurityInitial] = useState<WidgetSecurityFields | null>(null);
  const snippet = agentId ? buildWidgetSnippet(activeTab, { tenantId: agentId, primaryColor, position }) : DEFAULT_SNIPPET;
  const installSteps = INSTALL_STEPS[activeTab] || INSTALL_STEPS.vanilla;
  const installPlatformLabel = TABS.find(t => t.id === activeTab)?.label || 'HTML';
  // No backend needed: hand the owner a ready-to-send email for whoever
  // looks after their website. The install code carries only the public
  // workspace slug, the same code published on their site.
  const installEmailHref = `mailto:?subject=${encodeURIComponent('Please add BurFlow chat to our website')}&body=${encodeURIComponent(
    `Hi,\n\nPlease add BurFlow chat to our website. Paste this install code so it loads on every page (${installPlatformLabel}):\n\n${snippet}\n\nSteps:\n${installSteps.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}\n\nThanks!`,
  )}`;

  const loadConfig = useCallback(async () => {
    if (!canManage) return;
    setConfigLoaded(false);
    setLoadFailed(false);
    setSavedSnapshot(null);
    try {
      // Owner-config is the load that matters; /tenants only ever
      // supplied the slug. They used to run sequentially with
      // /tenants first, so a transient failure (or empty list) on
      // that unrelated read failed the whole page — "Couldn't
      // load your chat settings" — even with a healthy config
      // endpoint, and a cold-wake timeout on the first read was
      // never retried (dash0153; Settings already retries its
      // tenant load the same way). Now: parallel, owner-config
      // retried once on transient failure, /tenants best-effort.
      type OwnerConfig = { tenantId?: string; tenantSlug?: string | null; allowedDomains?: string[]; allowlistRequired?: boolean; widgetPaused?: boolean; websiteDomain?: string | null; websiteDomains?: string[]; websiteDomainAllowed?: boolean | null; allowedDomainsInvalid?: boolean; theme?: any; position?: string; primaryColor?: string; greeting?: string; launcherText?: string; starterOptions?: string[]; autoOpen?: boolean; autoOpenDelay?: number; businessProfile?: Record<string, unknown>; customPrimaryColor?: string; customHeaderBg?: string; detectedPrimaryColor?: string; detectedHeaderBg?: string; autoDetectTheme?: boolean; locale?: string | null; settingsLanguage?: string | null };
      const fetchOwnerConfig = async (): Promise<OwnerConfig> => {
        for (let attempt = 0; ; attempt++) {
          try {
            // Owner surface only: the public visitor config origin-gates
            // against allowedDomains (and refuses while paused), so loading
            // the editor through it failed for every domain-restricted
            // tenant — the dashboard origin is never a store domain.
            return await apiClient.get<OwnerConfig>('/widget/owner-config');
          } catch (err) {
            if (attempt === 0 && isTransientTenantLoadError(err)) {
              await new Promise(r => setTimeout(r, 1200));
              continue;
            }
            throw err;
          }
        }
      };
      const [ownerRes, tenantsRes] = await Promise.allSettled([
        fetchOwnerConfig(),
        apiClient.get<{ tenants: Array<{ id: string; slug: string }> }>('/tenants'),
      ]);
      if (ownerRes.status === 'rejected') throw ownerRes.reason;
      const widgetRes = ownerRes.value;
      const ts = tenantsRes.status === 'fulfilled' ? (tenantsRes.value.tenants || []) : [];
      // Edit the workspace the user is signed into, not whichever tenant
      // happens to list first. Slug/id prefer the tenant the config
      // actually belongs to (owner-config identity), then the
      // signed-in workspace match, then the auth context.
      const current = ts.find(t => t.id === (widgetRes.tenantId || tenant?.id))
        || ts.find(t => t.slug === tenant?.slug) || ts[0];
      setTenantId(widgetRes.tenantId || current?.id || tenant?.id || null);
      setAgentId(widgetRes.tenantSlug || current?.slug || tenant?.slug || null);
      setSecurityInitial({
        allowedDomains: widgetRes.allowedDomains,
        allowlistRequired: widgetRes.allowlistRequired,
        widgetPaused: widgetRes.widgetPaused,
        websiteDomain: widgetRes.websiteDomain,
        websiteDomains: widgetRes.websiteDomains,
        websiteDomainAllowed: widgetRes.websiteDomainAllowed,
        allowedDomainsInvalid: widgetRes.allowedDomainsInvalid,
      });
      {
        const storedPrimary = safeHexColor(widgetRes.primaryColor);
        if (storedPrimary) setPrimaryColor(storedPrimary);
        if (widgetRes.position) {
          const normalized = widgetRes.position === 'bottom-right' ? 'right' : widgetRes.position === 'bottom-left' ? 'left' : widgetRes.position;
          setPosition(normalized as 'right' | 'left');
        }
        if (widgetRes.greeting) setWelcomeMessage(widgetRes.greeting);
        if (widgetRes.launcherText) setPlaceholder(widgetRes.launcherText);
        if (Array.isArray(widgetRes.starterOptions)) setSuggestedQuestions(widgetRes.starterOptions);
        if (typeof widgetRes.autoOpen === 'boolean') setAutoOpen(widgetRes.autoOpen);
        if (typeof widgetRes.autoOpenDelay === 'number') setAutoOpenDelay(widgetRes.autoOpenDelay);
        if (widgetRes.businessProfile) setBusinessProfile(widgetRes.businessProfile);
        setCustomPrimaryColor(safeHexColor(widgetRes.customPrimaryColor) || storedPrimary || '#006248');
        setCustomHeaderBg(safeHexColor(widgetRes.customHeaderBg) || safeHexColor(widgetRes.detectedHeaderBg) || storedPrimary || '#006248');
        setAutoDetectTheme(widgetRes.autoDetectTheme !== false);
        setDetectedPrimaryColor(safeHexColor(widgetRes.detectedPrimaryColor) || null);
        setDetectedHeaderBg(safeHexColor(widgetRes.detectedHeaderBg) || null);
        setLocale(widgetLocaleChoice(widgetRes.locale));
        setSettingsLanguage(widgetRes.settingsLanguage || null);
      }
    } catch {
      setLoadFailed(true);
      addToast('Failed to load your chat settings', 'error');
    } finally { setConfigLoaded(true); }
  }, [addToast, tenant?.id, tenant?.slug, canManage]);

  useEffect(() => { loadConfig(); }, [loadConfig]);

  const currentSnapshot = JSON.stringify({
    primaryColor, position, welcomeMessage, placeholder, suggestedQuestions,
    autoOpen, autoOpenDelay, customPrimaryColor, customHeaderBg, autoDetectTheme, locale,
  });
  const hexFieldsValid = isValidHex(primaryColor) && isValidHex(customPrimaryColor) && isValidHex(customHeaderBg);
  const isDirty = savedSnapshot !== null && currentSnapshot !== savedSnapshot;

  // Capture the loaded config once, so edits can be flagged as unsaved.
  useEffect(() => {
    if (configLoaded && agentId && savedSnapshot === null) setSavedSnapshot(currentSnapshot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configLoaded, agentId, savedSnapshot]);

  const discardChanges = () => {
    if (!savedSnapshot) return;
    const saved = JSON.parse(savedSnapshot);
    setPrimaryColor(saved.primaryColor);
    setPosition(saved.position);
    setWelcomeMessage(saved.welcomeMessage);
    setPlaceholder(saved.placeholder);
    setSuggestedQuestions(saved.suggestedQuestions);
    setAutoOpen(saved.autoOpen);
    setAutoOpenDelay(saved.autoOpenDelay);
    setCustomPrimaryColor(saved.customPrimaryColor);
    setCustomHeaderBg(saved.customHeaderBg);
    setAutoDetectTheme(saved.autoDetectTheme);
    setLocale(saved.locale || 'auto');
  };

  const handleSave = async () => {
    if (!canManage) return;
    if (!hexFieldsValid) {
      addToast('Fix the highlighted hex colour first — use #RGB or #RRGGBB (for example #006248)', 'error');
      return;
    }
    if (loadFailed || !configLoaded) {
      addToast('Your chat settings did not load — retry before saving so your saved settings are not overwritten', 'error');
      return;
    }
    setSaving(true); try {
      await apiClient.put('/widget/config', {
        tenantId: tenantId || undefined,
        primaryColor,
        position,
        greeting: welcomeMessage,
        launcherText: placeholder,
        starterOptions: suggestedQuestions,
        autoOpen,
        autoOpenDelay,
        companyName: workspaceName,
        businessProfile: businessProfile || undefined,
        customPrimaryColor,
        customHeaderBg,
        autoDetectTheme,
        locale,
      });
      setSavedSnapshot(currentSnapshot);
      addToast('Chat settings saved', 'success');
    } catch { addToast('Failed to save chat settings', 'error'); } finally { setSaving(false); }
  };

  const addQuestion = () => { const q = questionInput.trim(); if (q && !suggestedQuestions.includes(q)) { setSuggestedQuestions([...suggestedQuestions, q]); setQuestionInput(''); } };

  if (!authLoading && !canManage) {
    return (
      <DashboardLayout>
        <div className="space-y-4">
          <PageHead
            title="Chat on your website"
            sub="Put BurFlow on your website first, then make the chat look and sound like your business."
          />
          <Panel>
            <h2 className="text-[15px] font-bold tracking-tight">Owners and admins only</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Chat setup — the install code, appearance, allowed domains and
              pausing the chat — is managed by workspace owners and admins,
              so it is not shown for your role. Ask the workspace owner if
              something here needs changing — nothing is broken or missing.
            </p>
          </Panel>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      {loadFailed && configLoaded ? (
        <div className="space-y-4">
        <AllowedDomainsPanel />
        <EmptyState
          icon={<Palette className="size-6" />}
          title="Couldn't load your chat settings"
          body="Your saved chat settings were not changed. Editing is paused until they load, so the defaults on this page can never overwrite your real settings."
          actions={<DashButton onClick={loadConfig}>Retry</DashButton>}
        />
        </div>
      ) : !agentId && configLoaded ? (
        <EmptyState
          icon={<Palette className="size-6" />}
          title="Set up your business first"
          body="Set up your business first, then you can put BurFlow chat on your website."
          actions={<DashButton onClick={() => navigate('/dashboard/onboarding')}>Go to setup guide</DashButton>}
        />
      ) : !configLoaded ? (
        <div className="space-y-4">
          <div className="h-28 animate-pulse rounded-3xl border border-hairline bg-surface" />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="h-[420px] animate-pulse rounded-3xl border border-hairline bg-surface" />
            <div className="h-[420px] animate-pulse rounded-3xl border border-hairline bg-surface" />
          </div>
          <div className="h-64 animate-pulse rounded-3xl border border-hairline bg-surface" />
          <div className="h-80 animate-pulse rounded-3xl border border-hairline bg-surface" />
        </div>
      ) : (
        <div className="space-y-4">
          <PageHead
            title="Chat on your website"
            sub="Put BurFlow on your website first, then make the chat look and sound like your business."
            actions={<DashButton onClick={handleSave} disabled={saving || !hexFieldsValid}>{saving ? 'Saving…' : isDirty ? 'Save changes •' : 'Save changes'}</DashButton>}
          />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">
              {workspaceName}
            </span>
            <span className="text-sm text-muted-foreground">Chat colour: <span className="font-medium" style={{ color: primaryColor }}>{primaryColor}</span></span>
          </div>

          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-bold tracking-tight">Put BurFlow on your website</h2>
                <p className="mt-1 text-sm text-muted-foreground">Add this install code to your website once and the chat appears for every visitor. First pick how your website is built:</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold"><Code className="size-3" /> {TABS.find(t => t.id === activeTab)?.label || 'HTML'}</span>
            </div>
            <div className="mt-6 flex gap-1 overflow-x-auto pb-1">
              {TABS.map(tab => (
                <button key={tab.id} type="button" aria-pressed={activeTab === tab.id} onClick={() => setActiveTab(tab.id)} className={cn('inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-1 text-sm font-semibold transition', activeTab === tab.id ? 'bg-ember-soft text-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground')}>
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="mt-4 rounded-xl bg-surface-2 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-mono text-xs text-muted-foreground">{TABS.find(t => t.id === activeTab)?.label || 'HTML'}</span>
                <DashButton
                  variant="ghost"
                  onClick={async () => {
                    if (!snippet) return;
                    try {
                      await navigator.clipboard.writeText(snippet);
                    } catch {
                      const ta = document.createElement('textarea');
                      ta.value = snippet;
                      ta.style.position = 'fixed';
                      ta.style.opacity = '0';
                      document.body.appendChild(ta);
                      ta.select();
                      try { document.execCommand('copy'); } catch { /* clipboard unavailable */ }
                      document.body.removeChild(ta);
                    }
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="h-9 shrink-0 px-4 text-xs"
                >
                  {copied ? <><Check className="size-3.5" /> Copied!</> : <><Copy className="size-3.5" /> Copy install code</>}
                </DashButton>
              </div>
              <pre className="mt-3 overflow-x-auto font-mono text-xs leading-relaxed text-foreground/80"><code>{snippet || 'Your install code will appear here once your business is set up.'}</code></pre>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                <h3 className="text-sm font-semibold">{installSteps.title}</h3>
                <ol className="mt-2 list-decimal space-y-1.5 ps-5 text-sm text-muted-foreground">
                  {installSteps.steps.map(step => <li key={step}>{step}</li>)}
                </ol>
              </div>
              <div className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                <h3 className="text-sm font-semibold">Someone else looks after your website?</h3>
                <p className="mt-2 text-sm text-muted-foreground">Send them the install code and these steps in one email — no need to copy anything yourself.</p>
                <a
                  href={installEmailHref}
                  className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2"
                >
                  <Mail className="size-4" /> Email this to my web person
                </a>
              </div>
            </div>
          </Panel>

          <AllowedDomainsPanel initial={securityInitial} />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Panel>
              <h2 className="text-[15px] font-bold tracking-tight">Appearance and colours</h2>
              <p className="mt-1 text-sm text-muted-foreground">Chat language first — Arabic and Urdu switch the chat to a right-to-left (RTL) layout — then brand colour, where the chat button sits, and how the chat matches your website's colours.</p>
              <div className="mt-6 space-y-5">
                <div>
                  <label htmlFor="widget-locale" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Chat language — Arabic/Urdu are right-to-left (RTL)</label>
                  <select id="widget-locale" value={locale} onChange={e => setLocale(e.target.value)} className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition focus:border-primary/40">
                    {WIDGET_LOCALE_OPTIONS.map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {isRtlWidgetLocale(locale)
                      ? 'Right-to-left layout: the chat window, messages and buttons mirror for Arabic/Urdu readers.'
                      : locale === 'auto' && settingsLanguage
                        ? `Auto uses your Settings language (${widgetLocaleLabel(settingsLanguage) || settingsLanguage}) until you pick a language here.`
                        : 'Auto follows each visitor’s browser language. Arabic and Urdu switch the chat to a right-to-left (RTL) layout.'}
                  </p>
                </div>
                <div>
                  <span id="widget-primary-color-label" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Primary color</span>
                  <div className="flex flex-wrap gap-2.5" role="group" aria-labelledby="widget-primary-color-label">
                    {COLOR_PRESETS.map(c => (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={primaryColor.toLowerCase() === c.toLowerCase()}
                        onClick={() => setPrimaryColor(c)}
                        className={cn('size-9 rounded-full transition-all', primaryColor.toLowerCase() === c.toLowerCase() ? 'scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-surface' : 'ring-1 ring-hairline')}
                        style={{ backgroundColor: c }}
                        aria-label={`Set color ${c}`}
                      />
                    ))}
                  </div>
                  <div className="mt-4 flex items-center gap-3">
                    <input
                      type="color"
                      value={rgbToHex(hexToRgb(primaryColor).r, hexToRgb(primaryColor).g, hexToRgb(primaryColor).b)}
                      onChange={e => setPrimaryColor(e.target.value)}
                      className="h-10 w-14 shrink-0 cursor-pointer rounded-full border border-hairline bg-transparent p-1"
                      aria-label="Pick any color"
                      title="Pick any color"
                    />
                    <label htmlFor="widget-primary-hex" className="sr-only">Primary colour hex value</label>
                    <input
                      id="widget-primary-hex"
                      value={primaryColor}
                      onChange={e => setPrimaryColor(e.target.value)}
                      aria-invalid={!isValidHex(primaryColor)}
                      aria-describedby="widget-primary-hex-hint"
                      className={`h-11 min-w-0 flex-1 rounded-full border bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 ${isValidHex(primaryColor) ? 'border-hairline' : 'border-error-500'}`}
                    />
                  </div>
                  <p id="widget-primary-hex-hint" role={isValidHex(primaryColor) ? undefined : 'alert'} className={`mt-1.5 text-xs ${isValidHex(primaryColor) ? 'text-muted-foreground' : 'font-medium text-error-500'}`}>
                    {isValidHex(primaryColor) ? 'Hex format: #RGB or #RRGGBB, for example #006248.' : 'Enter a valid hex colour — #RGB or #RRGGBB, for example #006248.'}
                  </p>
                  <div className="mt-4 rounded-2xl border border-hairline bg-surface-2/60 p-4">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-muted-foreground">Mix your own color</p>
                      <span className="rounded-full bg-surface px-2.5 py-0.5 font-mono text-xs tabular-nums" style={{ color: primaryColor }}>{rgbToHex(hexToRgb(primaryColor).r, hexToRgb(primaryColor).g, hexToRgb(primaryColor).b)}</span>
                    </div>
                    {(['R', 'G', 'B'] as const).map((channel, i) => {
                      const value = [hexToRgb(primaryColor).r, hexToRgb(primaryColor).g, hexToRgb(primaryColor).b][i];
                      const set = (v: number) => {
                        const rgb = hexToRgb(primaryColor);
                        setPrimaryColor(i === 0 ? rgbToHex(v, rgb.g, rgb.b) : i === 1 ? rgbToHex(rgb.r, v, rgb.b) : rgbToHex(rgb.r, rgb.g, v));
                      };
                      return (
                        <label key={channel} className="mt-3 flex items-center gap-3">
                          <span className="w-3 shrink-0 text-xs font-bold" style={{ color: channel === 'R' ? '#ef4444' : channel === 'G' ? '#22c55e' : '#3b82f6' }}>{channel}</span>
                          <input
                            type="range"
                            min={0}
                            max={255}
                            value={value}
                            onChange={e => set(Number(e.target.value))}
                            className="flex-1 accent-[var(--color-primary)]"
                            aria-label={`${channel} channel`}
                          />
                          <span className="w-8 shrink-0 text-end font-mono text-xs tabular-nums text-muted-foreground">{value}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <label htmlFor="widget-position" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Launcher position</label>
                  <select id="widget-position" value={position} onChange={e => setPosition(e.target.value as 'right' | 'left')} className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition focus:border-primary/40">
                    <option value="right">Right</option><option value="left">Left</option>
                  </select>
                </div>
                {/* Colours/branding merged into this one Appearance
                    section — it was a second panel editing the same
                    chat look, split across the grid from Preview. */}
                <div className="border-t border-hairline pt-5">
                  <h3 className="text-sm font-bold tracking-tight">Colours and branding</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Control how the chat matches your website's brand colours.</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface-2/60 p-4">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">Auto-detect theme from my website</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">Detected site colours fill in only where you have not picked a colour yourself. Turn it off and detected colours are never used.</p>
                  </div>
                  <button
                    role="switch"
                    aria-checked={autoDetectTheme}
                    aria-label="Auto-detect theme"
                    onClick={() => setAutoDetectTheme(v => !v)}
                    className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', autoDetectTheme ? 'bg-primary' : 'bg-surface-2 border border-hairline')}
                  >
                    <span className={cn('absolute top-1/2 size-5 -translate-y-1/2 rounded-full bg-white shadow-soft transition-all', autoDetectTheme ? 'start-[calc(100%-1.375rem)]' : 'start-0.5')} />
                  </button>
                </div>

                {autoDetectTheme && detectedPrimaryColor && (
                  <div className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                    <p className="mb-2 text-xs font-semibold text-muted-foreground">Detected from your website</p>
                    <div className="flex flex-wrap gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-xs font-medium">
                        <span className="size-3 rounded-full" style={{ backgroundColor: detectedPrimaryColor }} /> Primary: {detectedPrimaryColor}
                      </span>
                      {detectedHeaderBg && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-xs font-medium">
                          <span className="size-3 rounded-full" style={{ backgroundColor: detectedHeaderBg }} /> Header: {detectedHeaderBg}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="widget-custom-primary-hex" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Custom primary color</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={rgbToHex(hexToRgb(customPrimaryColor).r, hexToRgb(customPrimaryColor).g, hexToRgb(customPrimaryColor).b)}
                      onChange={e => setCustomPrimaryColor(e.target.value)}
                      className="h-10 w-14 shrink-0 cursor-pointer rounded-full border border-hairline bg-transparent p-1"
                      aria-label="Custom primary color"
                    />
                    <input
                      id="widget-custom-primary-hex"
                      value={customPrimaryColor}
                      onChange={e => setCustomPrimaryColor(e.target.value)}
                      aria-invalid={!isValidHex(customPrimaryColor)}
                      aria-describedby="widget-custom-primary-hex-hint"
                      className={`h-11 min-w-0 flex-1 rounded-full border bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 ${isValidHex(customPrimaryColor) ? 'border-hairline' : 'border-error-500'}`}
                    />
                  </div>
                  <p id="widget-custom-primary-hex-hint" role={isValidHex(customPrimaryColor) ? undefined : 'alert'} className={`mt-1.5 text-xs ${isValidHex(customPrimaryColor) ? 'text-muted-foreground' : 'font-medium text-error-500'}`}>
                    {isValidHex(customPrimaryColor) ? 'Hex format: #RGB or #RRGGBB.' : 'Enter a valid hex colour — #RGB or #RRGGBB.'}
                  </p>
                </div>

                <div>
                  <label htmlFor="widget-custom-header-hex" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Custom header background</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={rgbToHex(hexToRgb(customHeaderBg).r, hexToRgb(customHeaderBg).g, hexToRgb(customHeaderBg).b)}
                      onChange={e => setCustomHeaderBg(e.target.value)}
                      className="h-10 w-14 shrink-0 cursor-pointer rounded-full border border-hairline bg-transparent p-1"
                      aria-label="Custom header background"
                    />
                    <input
                      id="widget-custom-header-hex"
                      value={customHeaderBg}
                      onChange={e => setCustomHeaderBg(e.target.value)}
                      aria-invalid={!isValidHex(customHeaderBg)}
                      aria-describedby="widget-custom-header-hex-hint"
                      className={`h-11 min-w-0 flex-1 rounded-full border bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 ${isValidHex(customHeaderBg) ? 'border-hairline' : 'border-error-500'}`}
                    />
                  </div>
                  <p id="widget-custom-header-hex-hint" role={isValidHex(customHeaderBg) ? undefined : 'alert'} className={`mt-1.5 text-xs ${isValidHex(customHeaderBg) ? 'text-muted-foreground' : 'font-medium text-error-500'}`}>
                    {isValidHex(customHeaderBg) ? 'Hex format: #RGB or #RRGGBB.' : 'Enter a valid hex colour — #RGB or #RRGGBB.'}
                  </p>
                </div>

                <p className="rounded-2xl border border-hairline bg-surface-2/60 p-3 text-xs text-muted-foreground">
                  When auto-detect is on, colors are extracted from your website. Custom colors always override detected values.
                </p>
              </div>
            </Panel>

            <Panel>
              <h2 className="text-[15px] font-bold tracking-tight">Preview</h2>
              <p className="mt-1 text-sm text-muted-foreground">Preview only — this picture reflects your colour, position, greeting and starter questions, but it is not the live chat and cannot send messages. Try the real chat on your site after adding the install code.</p>
              <div dir={isRtlWidgetLocale(locale) ? 'rtl' : 'ltr'} className="relative mt-6 h-[380px] overflow-hidden rounded-2xl border border-hairline bg-surface-2/60">
                <div className={cn('absolute bottom-4 transition-all z-10', position === 'right' ? 'right-4' : 'left-4')}>
                  <div className="w-full max-w-[260px] overflow-hidden rounded-3xl border border-hairline bg-surface shadow-soft">
                    <div className="flex items-center gap-3 p-3" style={{ backgroundColor: primaryColor }}>
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-sm font-bold text-white">{(workspaceName || 'B').charAt(0).toUpperCase()}</div>
                      <div>
                        <p className="text-sm font-semibold text-white">{workspaceName}</p>
                        <p className="text-xs text-white/70">Preview</p>
                      </div>
                    </div>
                    <div className="space-y-3 p-3">
                      <div className="max-w-[85%] rounded-xl rounded-tl-none p-2.5 text-xs text-white" style={{ backgroundColor: primaryColor }}>
                        {welcomeMessage}
                      </div>
                      {suggestedQuestions.slice(0, 2).map((q, i) => (
                        <div key={i} className="rounded-lg border border-hairline bg-surface-2/60 px-2.5 py-1.5 text-xs text-muted-foreground">{q}</div>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 border-t border-hairline p-3">
                      <div className="flex h-8 flex-1 items-center rounded-lg border border-hairline bg-surface-2/60 px-2.5 text-xs text-muted-foreground">Type your message…</div>
                      <button disabled title="Preview only — sending is disabled here" className="flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-full text-white opacity-60" style={{ backgroundColor: primaryColor }} aria-label="Send (disabled in preview)"><Send className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>
                </div>
              </div>
            </Panel>
          </div>

          <Panel>
            <h2 className="text-[15px] font-bold tracking-tight">Greeting and starter questions</h2>
            <p className="mt-1 text-sm text-muted-foreground">Tune the greeting, launcher text, and starter questions shown to visitors.</p>
            <div className="mt-6 space-y-5">
              <div>
                <label htmlFor="widget-greeting" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Greeting message</label>
                <textarea id="widget-greeting" dir="auto" rows={2} value={welcomeMessage} onChange={e => setWelcomeMessage(e.target.value)} className="w-full rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40" />
              </div>
              <div>
                <label htmlFor="widget-launcher-text" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Launcher text</label>
                <input id="widget-launcher-text" dir="auto" value={placeholder} onChange={e => setPlaceholder(e.target.value)} className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40" />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface-2/60 p-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">Auto-open chat</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Open the chat window automatically after visitors land on your site.</p>
                </div>
                <button
                  role="switch"
                  aria-checked={autoOpen}
                  aria-label="Auto-open chat"
                  onClick={() => setAutoOpen(v => !v)}
                  className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', autoOpen ? 'bg-primary' : 'bg-surface-2 border border-hairline')}
                >
                  <span className={cn('absolute top-1/2 size-5 -translate-y-1/2 rounded-full bg-white shadow-soft transition-all', autoOpen ? 'start-[calc(100%-1.375rem)]' : 'start-0.5')} />
                </button>
              </div>
              {autoOpen && (
                <div>
                  <label htmlFor="widget-auto-open-delay" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Auto-open delay (seconds)</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={autoOpenDelay}
                    onChange={e => setAutoOpenDelay(Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
                    id="widget-auto-open-delay"
                    className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40"
                  />
                  <p className="mt-1.5 text-xs text-muted-foreground">Between 0 and 60 seconds after page load.</p>
                </div>
              )}
              <div>
                <label htmlFor="widget-starter-question" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">Starter questions</label>
                <div className="flex gap-2">
                  <input id="widget-starter-question" dir="auto" placeholder="Type a question" value={questionInput} onChange={e => setQuestionInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addQuestion(); }} className="min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40" />
                  <DashButton variant="ghost" onClick={addQuestion} className="h-10 shrink-0 px-4 text-xs">Add</DashButton>
                </div>
                {suggestedQuestions.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {suggestedQuestions.map((q, i) => (
                      <div key={i} className="flex items-center gap-3 rounded-xl border border-hairline bg-surface-2/60 p-3">
                        <span dir="auto" className="min-w-0 flex-1 truncate text-sm text-foreground/80">{q}</span>
                        <button onClick={() => setSuggestedQuestions(suggestedQuestions.filter((_, idx) => idx !== i))} className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-surface hover:text-error-500" aria-label={`Remove \u2068${q}\u2069`}>
                          <Trash2 className="size-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </Panel>

          {isDirty && (
            <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-hairline bg-surface p-4 shadow-lift" role="status">
              <p className="text-sm font-medium text-foreground">
                Unsaved chat changes
                {!hexFieldsValid && <span className="block text-xs font-normal text-error-500">Fix the invalid hex colour before saving.</span>}
              </p>
              <div className="flex flex-wrap gap-2">
                <DashButton variant="ghost" onClick={discardChanges} disabled={saving}>Discard</DashButton>
                <DashButton onClick={handleSave} disabled={saving || !hexFieldsValid}>{saving ? 'Saving…' : 'Save changes'}</DashButton>
              </div>
            </div>
          )}
        </div>
      )}
    </DashboardLayout>
  );
}
