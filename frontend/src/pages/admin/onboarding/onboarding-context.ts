import { useState, useCallback, useRef } from 'react';
import { apiClient } from '../../../lib/api-client';
import { SingleFlight, withTimeout } from '../../../lib/poll-guard-core';
import { storage } from '../../../lib/storage';
import { useAuth } from '../../../lib/auth-context';
import { deriveBusinessIntelligenceSnapshot } from '../../../utils/business-profile';
import { buildWidgetSnippet, htmlHasWidgetInstall } from '../../../lib/widget-snippet';
import { fetchBoundedUrlText } from '../../../lib/tools/bounded-url-fetch-core';

// Onboarding poll bounds (lat0453): the crawl progress intervals
// (1.5s + 2s, same endpoint) and Step4's 3s sources check join one
// single-flight attempt bounded here, so a hung cold-wake socket
// settles and the next tick retries fresh instead of stacking hung
// GETs on the per-host pool (~70/min during crawl) or freezing
// Step4's checking flag forever. Generous for cold wake; ticks join
// while an attempt is in flight, so cadence is unchanged.
export const CRAWL_PROGRESS_POLL_TIMEOUT_MS = 15_000;
export const PROCESSING_STATUS_POLL_TIMEOUT_MS = 15_000;

const STORAGE_KEY_PREFIX = 'onboarding_v2_progress:';
// Progress is scoped to the signed-in user: a shared/global key leaked
// one account's websites, FAQs, widget token and verified tick into the
// next account on the same browser (audit P0). The legacy global key is
// deleted on sight, never read.
export function onboardingStorageKey(userId: string | null | undefined): string | null {
  return userId ? `${STORAGE_KEY_PREFIX}${userId}` : null;
}
function currentUserId(): string | null {
  try {
    const session = storage.getAuthSession() as any;
    return typeof session?.user?.id === 'string' ? session.user.id : null;
  } catch { return null; }
}

/** Normalize a user-entered website to an absolute URL for carry-over. */
export function normalizeWebsiteUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export interface KnowledgeFile {
  id: string;
  name: string;
  size: number;
  type: string;
  status: 'pending' | 'uploading' | 'uploaded' | 'processing' | 'ready' | 'error';
  progress: number;
  error?: string;
  sourceId?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface OnboardingData {
  currentStep: number;
  completedSteps: number[];
  workspace: {
    name: string;
    website: string;
    industry: string;
    tenantId: string | null;
    slug: string | null;
  };
  knowledge: {
    files: KnowledgeFile[];
    websites: string[];
    faqs: string;
    uploaded: boolean;
    knowledgeBaseId: string | null;
  };
  processing: {
    sourceIds: string[];
    completedIds: string[];
    statuses: Record<string, string>;
    error: string | null;
  };
  custom: {
    primaryColor: string;
    position: 'right' | 'left' | 'bottom-right' | 'bottom-left';
    welcomeMessage: string;
    placeholder: string;
    suggestedQuestions: string[];
    logo: string;
  };
  embed: {
    agentId: string;
    widgetToken: string | null;
    snippet: string | null;
    widgetVerified: boolean;
    /** Explicit user choice to continue without verifying the install. */
    verifySkipped: boolean;
  };
  testMessages: ChatMessage[];
  /** Step 5 fields the user actually edited; only these are saved. */
  customTouched: string[];
  demoDataLoaded: boolean;
  onboardingComplete: boolean;
}

const defaultData: OnboardingData = {
  currentStep: 0,
  completedSteps: [],
  workspace: { name: '', website: '', industry: '', tenantId: null, slug: null },
  knowledge: { files: [], websites: [], faqs: '', uploaded: false, knowledgeBaseId: null },
  processing: { sourceIds: [], completedIds: [], statuses: {}, error: null },
  custom: {
    primaryColor: '#006248', position: 'bottom-right',
    welcomeMessage: 'Hi! What brings you here today?',
    placeholder: 'Ask about pricing, plans, or booking a demo...',
    suggestedQuestions: [], logo: '',
  },
  embed: { agentId: '', widgetToken: null, snippet: null, widgetVerified: false, verifySkipped: false },
  testMessages: [],
  customTouched: [],
  demoDataLoaded: false,
  onboardingComplete: false,
};

function loadSaved(): OnboardingData {
  try {
    localStorage.removeItem('onboarding_v2_progress');
    const key = onboardingStorageKey(currentUserId());
    const saved = key ? localStorage.getItem(key) : null;
    if (saved) {
      const parsed = JSON.parse(saved);
      const currentStep = Math.min(Math.max(Number(parsed.currentStep) || 0, 0), STEPS.length - 1);
      // Deep-merge nested sections: partial writes (e.g. the signup
      // scanned-URL carry) must not drop workspace/knowledge defaults
      // and crash steps that read .files.length / .tenantId.
      const merged: OnboardingData = {
        ...defaultData,
        ...parsed,
        currentStep,
        completedSteps: Array.isArray(parsed.completedSteps) ? parsed.completedSteps : [],
        workspace: { ...defaultData.workspace, ...(parsed.workspace || {}) },
        knowledge: {
          ...defaultData.knowledge,
          ...(parsed.knowledge || {}),
          files: Array.isArray(parsed.knowledge?.files) ? parsed.knowledge.files : [],
          websites: Array.isArray(parsed.knowledge?.websites) ? parsed.knowledge.websites : [],
        },
        processing: { ...defaultData.processing, ...(parsed.processing || {}) },
        custom: { ...defaultData.custom, ...(parsed.custom || {}) },
        embed: { ...defaultData.embed, ...(parsed.embed || {}) },
        testMessages: Array.isArray(parsed.testMessages) ? parsed.testMessages : [],
        customTouched: Array.isArray(parsed.customTouched)
          ? parsed.customTouched.filter((f: unknown) => typeof f === 'string')
          : (Object.keys(defaultData.custom) as Array<keyof OnboardingData['custom']>)
              .filter((f) => JSON.stringify((parsed.custom || {})[f]) !== JSON.stringify(defaultData.custom[f])),
      };
      // Purge any previously fabricated local tenant: it never existed on
      // the server, so its snippet could never work. Force re-creation.
      if (typeof merged.workspace?.tenantId === 'string' && merged.workspace.tenantId.startsWith('local-')) {
        merged.workspace = { ...merged.workspace, tenantId: null, slug: null };
        merged.embed = { ...merged.embed, agentId: '', widgetToken: null, snippet: null, widgetVerified: false, verifySkipped: false };
      }
      return merged;
    }
  } catch {}
  return { ...defaultData };
}

export function useOnboardingState() {
  const [data, setData] = useState<OnboardingData>(loadSaved);
  const { refreshUser } = useAuth();
  // Step4 sources poll guard (lat0453), per hook instance so an
  // account switch never joins the previous account's attempt.
  const processingFlightRef = useRef<SingleFlight | null>(null);
  if (!processingFlightRef.current) processingFlightRef.current = new SingleFlight();
  const persist = useCallback((next: OnboardingData) => {
    try {
      const key = onboardingStorageKey(currentUserId());
      if (key) localStorage.setItem(key, JSON.stringify(next));
    } catch (err) {
      console.error('[Onboarding] Failed to persist state:', err);
    }
  }, []);

  const goToStep = useCallback((step: number) => {
    setData(prev => {
      const next = { ...prev, currentStep: Math.max(0, Math.min(step, STEPS.length - 1)) };
      persist(next);
      return next;
    });
  }, [persist]);

  const markStepComplete = useCallback((step: number) => {
    setData(prev => {
      const completed = prev.completedSteps.includes(step) ? prev.completedSteps : [...prev.completedSteps, step];
      // Advance to the next step, but never past the final (success) step.
      const next = { ...prev, completedSteps: completed, currentStep: Math.min(step + 1, STEPS.length - 1) };
      console.log('[Onboarding] Step', step, 'completed, advancing to step', next.currentStep);
      persist(next);
      return next;
    });
  }, [persist]);

  const prevStep = useCallback(() => {
    setData(prev => {
      const next = { ...prev, currentStep: Math.max(0, prev.currentStep - 1) };
      persist(next);
      return next;
    });
  }, [persist]);

  const updateWorkspace = useCallback((field: string, value: string) => {
    setData(prev => {
      const next = { ...prev, workspace: { ...prev.workspace, [field]: value } };
      persist(next);
      return next;
    });
  }, [persist]);

  const updateCustom = useCallback((field: string, value: any) => {
    setData(prev => {
      const customTouched = prev.customTouched.includes(field)
        ? prev.customTouched : [...prev.customTouched, field];
      const next = { ...prev, custom: { ...prev.custom, [field]: value }, customTouched };
      persist(next);
      return next;
    });
  }, [persist]);

  const addFile = useCallback((file: KnowledgeFile) => {
    setData(prev => {
      const next = { ...prev, knowledge: { ...prev.knowledge, files: [...prev.knowledge.files, file] } };
      persist(next);
      return next;
    });
  }, [persist]);

  const updateFileStatus = useCallback((name: string, patch: Partial<KnowledgeFile>) => {
    setData(prev => {
      const files = prev.knowledge.files.map(f => f.name === name ? { ...f, ...patch } : f);
      const next = { ...prev, knowledge: { ...prev.knowledge, files } };
      persist(next);
      return next;
    });
  }, [persist]);

  const removeFile = useCallback((name: string) => {
    setData(prev => {
      const files = prev.knowledge.files.filter(f => f.name !== name);
      const next = { ...prev, knowledge: { ...prev.knowledge, files } };
      persist(next);
      return next;
    });
  }, [persist]);

  const addWebsite = useCallback((url: string) => {
    setData(prev => {
      if (prev.knowledge.websites.includes(url)) return prev;
      const websites = [...prev.knowledge.websites, url];
      const next = { ...prev, knowledge: { ...prev.knowledge, websites } };
      persist(next);
      return next;
    });
  }, [persist]);

  const removeWebsite = useCallback((url: string) => {
    setData(prev => {
      const websites = prev.knowledge.websites.filter(w => w !== url);
      const next = { ...prev, knowledge: { ...prev.knowledge, websites } };
      persist(next);
      return next;
    });
  }, [persist]);

  const updateFaqs = useCallback((faqs: string) => {
    setData(prev => {
      const next = { ...prev, knowledge: { ...prev.knowledge, faqs } };
      persist(next);
      return next;
    });
  }, [persist]);

  const addTestMessage = useCallback((msg: ChatMessage) => {
    setData(prev => {
      const testMessages = [...prev.testMessages, msg];
      const next = { ...prev, testMessages };
      persist(next);
      return next;
    });
  }, [persist]);

  const resetOnboarding = useCallback(() => {
    const key = onboardingStorageKey(currentUserId());
    if (key) localStorage.removeItem(key);
    localStorage.removeItem('onboarding_v2_progress');
    setData({ ...defaultData });
  }, []);

  const createWorkspace = useCallback(async (): Promise<{ tenantId: string; slug: string }> => {
    try {
      const result = await apiClient.post<{ tenant: { id: string; slug: string }; token?: string }>('/tenants', {
        name: data.workspace.name,
        website: data.workspace.website,
        industry: data.workspace.industry,
      });
      const tenant = result.tenant;
      if (result.token) storage.setToken(result.token);
      try {
        await refreshUser();
      } catch {}
      setData(prev => {
        // Carry the Step 2 website into the knowledge step so the user
        // never re-enters it: it becomes the first source the sales agent
        // learns from. Industry already lives on workspace and is shown
        // alongside it there.
        const website = normalizeWebsiteUrl(prev.workspace.website);
        const websites = website && !prev.knowledge.websites.includes(website)
          ? [website, ...prev.knowledge.websites]
          : prev.knowledge.websites;
        const next = {
          ...prev,
          workspace: { ...prev.workspace, website: website || prev.workspace.website, tenantId: tenant.id, slug: tenant.slug },
          knowledge: { ...prev.knowledge, websites },
          embed: { ...prev.embed, agentId: tenant.slug },
        };
        persist(next);
        return next;
      });
      return { tenantId: tenant.id, slug: tenant.slug };
    } catch (err: any) {
      // Never fabricate a local tenant on failure: no server workspace
      // means any snippet we showed would be dead. Surface the error and
      // leave tenantId/agentId unset so no snippet is produced.
      const status = err?.status;
      if (typeof status === 'number' && status >= 400) {
        throw err;
      }
      throw new Error('Could not reach the server, so your workspace was not created. Check your connection and try again.');
    }
  }, [data.workspace.name, data.workspace.website, data.workspace.industry, persist, refreshUser]);

  /**
   * Step 2 Continue: persist name/website/industry on the server.
   * Signup auto-creates a tenant, so most users already have one —
   * their edits must PUT to it, not be silently dropped while the UI
   * claims they were saved. No tenant yet -> create one.
   */
  const saveWorkspace = useCallback(async (): Promise<void> => {
    if (!data.workspace.tenantId) {
      await createWorkspace();
      return;
    }
    const website = normalizeWebsiteUrl(data.workspace.website);
    await apiClient.put(`/tenants/${data.workspace.tenantId}`, {
      name: data.workspace.name,
      website: website || data.workspace.website,
      industry: data.workspace.industry || undefined,
    });
    setData(prev => {
      const websites = website && !prev.knowledge.websites.includes(website)
        ? [website, ...prev.knowledge.websites]
        : prev.knowledge.websites;
      const next = {
        ...prev,
        workspace: { ...prev.workspace, website: website || prev.workspace.website },
        knowledge: { ...prev.knowledge, websites },
      };
      persist(next);
      return next;
    });
  }, [data.workspace.tenantId, data.workspace.name, data.workspace.website, data.workspace.industry, createWorkspace, persist]);

  const restoreWorkspace = useCallback(async (): Promise<void> => {
    const token = storage.getToken();
    if (!token) return;

    try {
      const result = await apiClient.get<{ tenants: Array<{ id: string; name: string; slug: string; website?: string; industry?: string; autoCreated?: boolean }> }>('/tenants');
      const tenants = result.tenants || [];
      if (tenants.length === 0) return;
      // Prefer the tenant the current session is authenticated against so the
      // onboarding flow operates in the same workspace as the rest of the app.
      let activeTenantId: string | null = null;
      try {
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        activeTenantId = typeof payload.tenantId === 'string' ? payload.tenantId : null;
      } catch {}
      const workspace =
        (activeTenantId && tenants.find(t => t.id === activeTenantId)) ||
        tenants.find(t => t.autoCreated === false) ||
        tenants[0];
      if (!workspace) return;
      setData(prev => {
        const website = normalizeWebsiteUrl(workspace.website || prev.workspace.website);
        const industry = workspace.industry || prev.workspace.industry;
        if (
          prev.workspace.tenantId === workspace.id && prev.embed.agentId === workspace.slug
          && prev.workspace.website === website && prev.workspace.industry === industry
        ) return prev;
        const websites = website && !prev.knowledge.websites.includes(website)
          ? [website, ...prev.knowledge.websites]
          : prev.knowledge.websites;
        const next = {
          ...prev,
          workspace: { ...prev.workspace, name: workspace.name, website, industry, tenantId: workspace.id, slug: workspace.slug },
          knowledge: { ...prev.knowledge, websites },
          embed: { ...prev.embed, agentId: workspace.slug },
        };
        persist(next);
        return next;
      });
    } catch (err: any) {
      // Network failure while restoring: keep whatever real workspace state
      // we already have. Never invent a local tenant (its snippet would be
      // dead); the user can retry once connectivity returns.
      const status = err?.status;
      if (typeof status === 'number' && status >= 400) {
        throw err;
      }
    }
  }, [persist]);

  const uploadFile = useCallback(async (file: File): Promise<void> => {
    const fileEntry: KnowledgeFile = {
      id: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      type: file.type,
      status: 'uploading',
      progress: 0,
    };
    addFile(fileEntry);

    try {
      const result = await apiClient.uploadFile('/knowledge/upload', file, (pct) => {
        updateFileStatus(file.name, { progress: pct });
      });
      updateFileStatus(file.name, {
        status: 'uploaded',
        sourceId: (result as any).documentId || (result as any).sourceId || (result as any).id || 'unknown',
        progress: 100,
      });
      if ((result as any).knowledgeBaseId) {
        setData(prev => ({
          ...prev,
          knowledge: { ...prev.knowledge, knowledgeBaseId: (result as any).knowledgeBaseId, uploaded: true },
        }));
      }
    } catch (err: any) {
      // Includes empty PDF/DOCX extraction: failed status with the real
      // reason, never a lingering progress bar or "uploaded".
      updateFileStatus(file.name, {
        status: 'error',
        progress: 0,
        error: err.message || 'Upload failed',
      });
    }
  }, [addFile, updateFileStatus, setData]);

  const submitFaqs = useCallback(async (): Promise<void> => {
    if (!data.knowledge.faqs.trim()) return;
    const faqLines = data.knowledge.faqs.split('\n').filter(l => l.trim());
    await apiClient.post('/knowledge/upload/faq', {
      filename: 'faq.txt',
      content: faqLines.join('\n'),
    });
  }, [data.knowledge.faqs]);

  const crawlWebsites = useCallback(async (onProgress?: (pages: number, remaining: number, maxPages: number) => void): Promise<Array<{ url: string; pagesCrawled: number; warning?: string | null }>> => {
    const results: Array<{ url: string; pagesCrawled: number; warning?: string | null }> = [];
    for (const url of data.knowledge.websites) {
      try {
        // Both progress intervals share one bounded single-flight
        // fetch (lat0453): overlapping ticks join the in-flight
        // attempt instead of stacking hung GETs on a dead socket.
        const progressFlight = new SingleFlight();
        const fetchCrawlProgress = () => progressFlight.run('crawl-progress', () =>
          withTimeout(CRAWL_PROGRESS_POLL_TIMEOUT_MS, undefined, (signal) =>
            apiClient.get<{ active: boolean; pagesCrawled: number; queueRemaining: number; maxPages: number; done?: boolean; warning?: string | null }>('/knowledge/crawl/progress', { signal })));
        // Start polling progress in background
        let pollTimer: ReturnType<typeof setInterval> | null = null;
        if (onProgress) {
          pollTimer = setInterval(async () => {
            try {
              const p = await fetchCrawlProgress();
              if (p && p.active) onProgress(p.pagesCrawled, p.queueRemaining, p.maxPages);
            } catch {}
          }, 1500);
        }
        try {
          await apiClient.post<{ pagesCrawled?: number; warning?: string | null }>('/knowledge/crawl', { url, maxDepth: 3, maxPages: 50 });
          // Crawl runs async — poll progress until done
          const waitForCompletion = (): Promise<{ pagesCrawled: number; warning: string | null }> => new Promise((resolve) => {
            let attempts = 0;
            const maxAttempts = 300;
            const poll = setInterval(async () => {
              attempts++;
              try {
                const p = await fetchCrawlProgress();
                if (onProgress) onProgress(p.pagesCrawled || 0, p.queueRemaining || 0, p.maxPages || 0);
                if (p.done || attempts >= maxAttempts || (!p.active && attempts > 3)) {
                  clearInterval(poll);
                  resolve({ pagesCrawled: p.pagesCrawled || 0, warning: p.warning || null });
                }
              } catch {
                if (attempts >= maxAttempts) { clearInterval(poll); resolve({ pagesCrawled: 0, warning: null }); }
              }
            }, 2000);
          });
          const finalProgress = await waitForCompletion();
          if (pollTimer) clearInterval(pollTimer);
          if (onProgress) onProgress(finalProgress.pagesCrawled, 0, finalProgress.pagesCrawled);
          results.push({ url, pagesCrawled: finalProgress.pagesCrawled, warning: finalProgress.warning });
        } catch (err: any) {
          if (pollTimer) clearInterval(pollTimer);
          console.error('Crawl failed for', url, err);
          results.push({ url, pagesCrawled: 0, warning: err?.message || 'Failed to crawl this URL' });
        }
      } catch (err: any) {
        console.error('Crawl failed for', url, err);
        results.push({ url, pagesCrawled: 0, warning: err?.message || 'Failed to crawl this URL' });
      }
    }
    return results;
  }, [data.knowledge.websites]);

  const checkProcessingStatus = useCallback(async (): Promise<{ completed: boolean; statuses: Record<string, string> }> => {
    // Bounded + single-flighted (lat0453): a hung socket settles at
    // the bound so Step4's checking flag clears and the next tick
    // retries fresh, instead of freezing the step forever.
    const result = await processingFlightRef.current!.run('processing-status', () =>
      withTimeout(PROCESSING_STATUS_POLL_TIMEOUT_MS, undefined, (signal) =>
        apiClient.get<{ sources: Array<{ id: string; status: string }> }>('/knowledge/sources', { signal })));
    const sources = result.sources || [];
    const statuses: Record<string, string> = {};
    const completedIds: string[] = [];
    // Server document statuses: published/completed/indexed all mean
    // indexed and ready; failed means terminal error. Mapping only
    // ready/published left legacy 'completed' sources polling forever
    // and 'failed' sources never surfacing as failures.
    const normalize = (status: string) =>
      status === 'completed' || status === 'indexed' ? 'published'
      : status === 'failed' ? 'error'
      : status;
    sources.forEach(s => {
      const status = normalize(s.status);
      statuses[s.id] = status;
      if (status === 'ready' || status === 'published') completedIds.push(s.id);
    });
    const sourceIds = sources.map(s => s.id);
    const allReady = sources.length > 0 && Object.values(statuses).every(s => s === 'ready' || s === 'published');
    setData(prev => {
      const next = { ...prev, processing: { sourceIds, completedIds, statuses, error: null } };
      persist(next);
      return next;
    });
    return { completed: allReady, statuses };
  }, [persist]);

  const getBusinessProfile = useCallback(() => {
    return deriveBusinessIntelligenceSnapshot({
      businessName: data.workspace.name,
      industry: data.workspace.industry,
      knowledge: {
        files: data.knowledge.files,
        websites: data.knowledge.websites,
        faqs: data.knowledge.faqs,
        uploaded: data.knowledge.uploaded,
      },
      widgetInstalled: data.embed.widgetVerified,
      hasConversations: data.testMessages.length > 0,
      totalDocs: data.knowledge.files.length,
      totalSessions: data.testMessages.length,
    });
  }, [data.workspace.name, data.workspace.industry, data.knowledge.files, data.knowledge.websites, data.knowledge.faqs, data.knowledge.uploaded, data.embed.widgetVerified, data.testMessages.length]);

  const generateWidgetToken = useCallback(async (): Promise<string> => {
    const result = await apiClient.post<{ token: string }>('/widget/token');
    const token = result.token;
    setData(prev => {
      const next = { ...prev, embed: { ...prev.embed, widgetToken: token } };
      persist(next);
      return next;
    });
    return token;
  }, [persist]);

  const updateWidgetConfig = useCallback(async (): Promise<void> => {
    // Save ONLY fields the user edited in Step 5. Sending the full
    // default form overwrote scan-derived starter options, brand
    // colour and greeting, turned the input placeholder into the
    // launcher label, and replaced the stored business profile
    // (vertical type + prompt hint) with a derived snapshot.
    // Untouched fields keep whatever the scan/server already set.
    const touched = new Set(data.customTouched);
    const payload: Record<string, unknown> = {
      tenantId: data.workspace.tenantId || undefined,
    };
    if (touched.has('primaryColor')) payload.primaryColor = data.custom.primaryColor;
    if (touched.has('position')) payload.position = data.custom.position;
    if (touched.has('welcomeMessage')) payload.greeting = data.custom.welcomeMessage;
    if (touched.has('suggestedQuestions')) payload.starterOptions = data.custom.suggestedQuestions;
    if (touched.has('logo') && data.custom.logo) payload.logoUrl = data.custom.logo;
    // placeholder has no server field yet — it is preview-only and is
    // never sent (least of all as launcherText).
    await apiClient.put('/widget/config', payload);
  }, [data.custom, data.customTouched, data.workspace.tenantId]);

  const getWidgetSnippet = useCallback(async (): Promise<string> => {
    // Canonical generator only (lib/widget-snippet) — the server snippet
    // endpoint produced a divergent host/format and is no longer used here.
    const tenantId = data.embed.agentId || data.workspace.slug || '';
    if (!tenantId || tenantId.startsWith('local-')) {
      throw new Error('Create your workspace first — there is no tenant to generate a snippet for yet.');
    }
    const snippet = buildWidgetSnippet('vanilla', {
      tenantId,
      primaryColor: data.custom.primaryColor,
      position: data.custom.position,
    });
    setData(prev => {
      const next = { ...prev, embed: { ...prev.embed, snippet } };
      persist(next);
      return next;
    });
    return snippet;
  }, [data.embed.agentId, data.workspace.slug, data.custom.primaryColor, data.custom.position, persist]);

  /**
   * Real install verification: fetch the customer's page and require BOTH
   * the widget script tag and this tenant's slug in the returned HTML
   * before claiming the widget is live. (The old check only validated our
   * own token, which proved nothing about the customer's site.)
   *
   * Preferred path is the server-side endpoint POST /api/widget/verify-install
   * { url, tenantId } -> { installed, scriptFound, tenantFound } (server
   * fetch avoids browser CORS). Until that endpoint exists, fall back to a
   * direct browser fetch; if CORS/network blocks reading the page we report
   * "could not verify" rather than claiming success.
   */
  const verifyInstallation = useCallback(async (siteUrl?: string): Promise<boolean> => {
    const tenantId = data.embed.agentId || data.workspace.slug || '';
    const rawUrl = (siteUrl || data.workspace.website || '').trim();
    if (!tenantId || tenantId.startsWith('local-')) {
      throw new Error('Create your workspace first, then install the snippet before verifying.');
    }
    if (!rawUrl) {
      throw new Error('Enter the website URL where you installed the snippet.');
    }
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    try {
      new URL(url);
    } catch {
      throw new Error('That website URL does not look valid.');
    }

    const setVerified = (active: boolean) => {
      setData(prev => {
        const next = { ...prev, embed: { ...prev.embed, widgetVerified: active, verifySkipped: active ? false : prev.embed.verifySkipped } };
        persist(next);
        return next;
      });
    };

    // 1) Server-side check (definitive when the endpoint is available).
    try {
      const result = await apiClient.post<{ installed?: boolean; scriptFound?: boolean; tenantFound?: boolean }>(
        '/widget/verify-install',
        { url, tenantId },
      );
      if (typeof result.installed === 'boolean') {
        setVerified(result.installed);
        return result.installed;
      }
    } catch (err: any) {
      // 404/501 = endpoint not deployed yet → fall through to browser fetch.
      // Other errors also fall through; the browser check is still real.
      void err;
    }

    // 2) Browser fetch of the customer page. Bounded (lat1032):
    // a hung/endless customer page settles into the honest
    // not-verified message instead of spinning the verify step.
    let html: string;
    try {
      const res = await fetchBoundedUrlText(url, { credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      html = res.text;
    } catch {
      setVerified(false);
      throw new Error(
        'Could not read your website from the browser (it may block cross-origin reads), so the install is not verified yet. Open the site, confirm the widget bubble appears, then try again.',
      );
    }
    const installed = htmlHasWidgetInstall(html, tenantId);
    setVerified(installed);
    return installed;
  }, [data.embed.agentId, data.workspace.slug, data.workspace.website, persist]);

  /** Explicit skip: continue onboarding without claiming the install works. */
  const skipVerification = useCallback(() => {
    setData(prev => {
      const next = { ...prev, embed: { ...prev.embed, widgetVerified: false, verifySkipped: true } };
      persist(next);
      return next;
    });
  }, [persist]);

  const sendTestMessage = useCallback(async (message: string): Promise<ChatMessage> => {
    addTestMessage({ role: 'user', content: message });
    const result = await apiClient.post<{ response?: string }>('/chat', {
      message,
      sessionId: 'onboarding-test',
    });
    const reply: ChatMessage = { role: 'assistant', content: result.response || "I'm not sure how to respond to that. Could you try asking something else?" };
    addTestMessage(reply);
    return reply;
  }, [addTestMessage]);

  const seedDemoData = useCallback(async (): Promise<void> => {
    await apiClient.post('/onboarding/seed-demo-data');
    setData(prev => {
      const next = { ...prev, demoDataLoaded: true };
      persist(next);
      return next;
    });
  }, [persist]);

  const completeOnboarding = useCallback(async (): Promise<void> => {
    await apiClient.put('/onboarding/progress', {
      // Canonical step ids for steps actually completed, plus the
      // success step this finish action represents. Server derives
      // percentage/status; skipped steps stay incomplete.
      completedSteps: [...new Set([...data.completedSteps.map((n) => STEPS[n]?.id).filter(Boolean), 'success'])],
      currentStep: 'success',
      businessType: data.workspace.industry,
      primaryWebsite: data.workspace.website,
      businessProfile: getBusinessProfile(),
      // Only claim demo data if it was actually seeded in this session.
      demoDataLoaded: data.demoDataLoaded,
      widgetInstalled: data.embed.widgetVerified,
      completedAt: new Date().toISOString(),
    });
    setData(prev => {
      const next = { ...prev, currentStep: STEPS.length - 1, completedSteps: [...new Set([...prev.completedSteps, STEPS.length - 1])], onboardingComplete: true };
      persist(next);
      return next;
    });
  }, [getBusinessProfile, persist, data.completedSteps, data.workspace.industry, data.workspace.website, data.embed.widgetVerified, data.demoDataLoaded]);

  return {
    data,
    goToStep, markStepComplete, prevStep,
    updateWorkspace, updateCustom,
    addFile, updateFileStatus, removeFile,
    addWebsite, removeWebsite, updateFaqs,
    addTestMessage, resetOnboarding,
    createWorkspace, saveWorkspace, restoreWorkspace, uploadFile: uploadFile as (file: File) => Promise<void>,
    submitFaqs, crawlWebsites, checkProcessingStatus,
    generateWidgetToken, updateWidgetConfig, getWidgetSnippet,
    verifyInstallation, skipVerification, sendTestMessage,
    getBusinessProfile, seedDemoData, completeOnboarding,
  };
}

export const STEPS = [
  { id: 'welcome', label: 'Welcome', time: '30 sec', step: 0 },
  { id: 'workspace', label: 'Your business', time: '1 min', step: 1 },
  { id: 'knowledge', label: 'Business info', time: '3 min', step: 2 },
  { id: 'processing', label: 'Preparing', time: '2 min', step: 3 },
  { id: 'customize', label: 'Make it yours', time: '2 min', step: 4 },
  { id: 'embed', label: 'Install', time: '1 min', step: 5 },
  { id: 'verify', label: "Check it's live", time: '1 min', step: 6 },
  { id: 'first-chat', label: 'Try it', time: '1 min', step: 7 },
  { id: 'success', label: 'Done!', time: '', step: 8 },
];

export const INDUSTRIES = [
  'Pet', 'Beauty', 'Home & Living', 'SaaS', 'Restaurant', 'Healthcare',
  'Real Estate', 'Education', 'Services', 'E-commerce',
  'Technology', 'Finance', 'Travel', 'Hospitality', 'Legal', 'Other',
];

export const WIDGET_POSITIONS = [
  { value: 'right' as const, label: 'Bottom Right' },
  { value: 'left' as const, label: 'Bottom Left' },
  { value: 'bottom-right' as const, label: 'Bottom Right (Corner)' },
  { value: 'bottom-left' as const, label: 'Bottom Left (Corner)' },
];
