import { Router, Request, Response } from 'express';
import { OnboardingProgressRepository, ConversationRepository, MessageRepository, UsageRepository, KbDocumentRepository, KnowledgeBaseRepository, UserRepository, WidgetConfigRepository, TenantRepository } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { authMiddleware, isDemoSeedAllowed, allowedDomainsForWebsite, appOriginDomain, invalidateWidgetAuthCache } from '../middleware/auth';
import { requireJsonObject, validateRequiredString, validationError } from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { normalizeWebsiteUrl } from '../utils/website-url';
import { isBoundedJsonObject } from '../utils/bounded-json';
import { canonicalBusinessType } from '@conversation-engine/conversation-orchestrator';
import { isValidTimezone, zonedTimeToUtc } from '../services/booking-calendar';

/**
 * UTC bounds [start, end) of the owner's local calendar day
 * containing `now` (dash2253): "Chats today" bucketed by UTC date
 * put a Sydney/Karachi owner's this-morning chats on yesterday
 * and last evening's on today (the dash2153 daily-visitors class,
 * next surface). Absent/invalid zone keeps the UTC day — a zone
 * is never invented. Local-midnight bounds keep DST 23/25h days
 * exact, same construction as the visitor daily chart.
 */
export function firstSuccessDayBounds(
  now: Date,
  timezone?: string,
): { todayStart: string; todayEnd: string } {
  const tz = isValidTimezone(timezone) ? timezone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const localDate = `${get('year')}-${get('month')}-${get('day')}`;
  const [y, m, d] = localDate.split('-').map(Number);
  const nextDate = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const start = zonedTimeToUtc(localDate, '00:00', tz)
    || new Date(`${localDate}T00:00:00.000Z`);
  const end = zonedTimeToUtc(nextDate, '00:00', tz)
    || new Date(`${nextDate}T00:00:00.000Z`);
  return { todayStart: start.toISOString(), todayEnd: end.toISOString() };
}

const logger = createLogger('saas-api:onboarding');

// Canonical wizard steps (frontend STEPS). Progress is derived from
// these server-side; client-sent percentage/status/installed flags are
// never trusted, or a tenant could mark itself 100% complete with no
// setup and every dashboard would believe it.
export const ONBOARDING_STEPS = ['welcome', 'workspace', 'knowledge', 'processing', 'customize', 'embed', 'verify', 'first-chat', 'success'] as const;
export function normalizeSteps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    // Older frontend sends numeric step indexes; map them to ids.
    const id = typeof item === 'number' ? ONBOARDING_STEPS[item]
      : typeof item === 'string' && (ONBOARDING_STEPS as readonly string[]).includes(item) ? item
      : typeof item === 'string' && /^\d+$/.test(item) ? ONBOARDING_STEPS[Number(item)]
      : undefined;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
const BUSINESS_TYPES = ['ecommerce', 'saas', 'healthcare', 'finance', 'education', 'enterprise', 'other'];

// businessProfile is persisted verbatim as JSON and parsed back on
// every progress read. The only real producer (frontend
// completeOnboarding) sends the derived BusinessIntelligenceSnapshot:
// ~18 flat keys of strings / string[] / numbers, ~1-2KB. Anything
// else — scalar/array/null (breaks the Record contract readers
// assume), oversized (up to the 1MB authed body limit parked per
// tenant row and echoed by GET /progress forever), deeply nested,
// or carrying __proto__/constructor/prototype keys for a future
// merge consumer — is rejected, never stored.
export function isValidBusinessProfile(raw: unknown): raw is Record<string, unknown> {
  return isBoundedJsonObject(raw);
}
const SAMPLE_CONVERSATIONS = [
  { sessionId: 'demo-session-1', messages: [{ role: 'user', content: 'How do I reset my password?' }, { role: 'assistant', content: 'To reset your password, go to Settings > Security > Change Password. You will need your current password to set a new one.' }] },
  { sessionId: 'demo-session-2', messages: [{ role: 'user', content: 'What are your business hours?' }, { role: 'assistant', content: 'Our business hours are Monday through Friday, 9 AM to 6 PM EST. We also offer 24/7 support for enterprise customers.' }] },
  { sessionId: 'demo-session-3', messages: [{ role: 'user', content: 'Can I upgrade my plan?' }, { role: 'assistant', content: 'Yes, you can upgrade anytime from your billing settings. Would you like me to walk you through the options?' }] },
  { sessionId: 'demo-session-4', messages: [{ role: 'user', content: 'How does the widget work?' }, { role: 'assistant', content: 'The widget is a JavaScript snippet you add to your website. It automatically loads your knowledge base and starts answering customer questions.' }] },
  { sessionId: 'demo-session-5', messages: [{ role: 'user', content: 'Do you have an API?' }, { role: 'assistant', content: 'Yes, we have a REST API. You can find the documentation in the API Keys section. All API requests need to be authenticated with an API key.' }] },
];

export function createOnboardingRoutes(
  onboardingRepo: OnboardingProgressRepository,
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  usageRepo: UsageRepository,
  kbDocRepo: KbDocumentRepository,
  userRepo: UserRepository,
  jwtSecret: string,
  kbRepo?: KnowledgeBaseRepository,
  widgetConfigRepo?: WidgetConfigRepository,
  tenantRepo?: TenantRepository,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();
  const auth = authMiddleware(jwtSecret, userRepo);
  // Onboarding writes configure the workspace (incl. the widget domain
  // allowlist), so they are admin/owner only. The gate re-reads the DB
  // role when a tenant repo is available because the inner auth above
  // re-stamps req.user from the raw JWT claim.
  const adminGate = adminOrOwner(tenantRepo, asyncDb);

  router.get('/progress', auth, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const progress = onboardingRepo.init(req.user.tenantId!);
      res.json({ progress });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to get onboarding progress');
      res.status(500).json({ error: 'Failed to get onboarding progress' });
    }
  });

  router.put('/progress', auth, adminGate, requireJsonObject, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const { completedSteps, skippedSteps, currentStep, businessType, primaryWebsite, businessProfile } = req.body;
      // primaryWebsite was the last website write storing the raw
      // client string (signup/tenants normalize, security33): a
      // data:/credential-bearing/oversized value landed verbatim in
      // onboarding_progress and a non-string 500'd on the SQLite
      // binder. Same shared normalization now — invalid non-empty
      // is a 400 like signup/tenants; empty/absent leaves the
      // stored value untouched (completeOnboarding sends '' when
      // no website was entered, and that must not wipe or fail).
      const websiteProvided = primaryWebsite !== undefined
        && !(typeof primaryWebsite === 'string' && !primaryWebsite.trim());
      const normalizedWebsite = websiteProvided ? normalizeWebsiteUrl(primaryWebsite) : undefined;
      if (websiteProvided && !normalizedWebsite) {
        return res.status(400).json({ error: 'primaryWebsite must be a valid website URL' });
      }
      // Same stored-raw-JSON class: absent leaves the stored profile
      // untouched; a present-but-invalid profile is a 400 and nothing
      // in this write is applied (null is not a wipe).
      if (businessProfile !== undefined && !isValidBusinessProfile(businessProfile)) {
        return res.status(400).json({ error: 'businessProfile must be a plain object within size limits' });
      }
      const existing = onboardingRepo.init(req.user.tenantId!);
      const completed = completedSteps !== undefined ? normalizeSteps(completedSteps) : existing.completedSteps;
      const skipped = skippedSteps !== undefined ? normalizeSteps(skippedSteps) : existing.skippedSteps;
      const pct = Math.round((completed.length / ONBOARDING_STEPS.length) * 100);
      // 'completed' means the wizard was finished (success step), not
      // that every step was done — pct stays the honest step ratio.
      const finished = completed.includes('success');
      const progress = onboardingRepo.update(req.user.tenantId!, {
        completedSteps: completed, skippedSteps: skipped,
        currentStep: typeof currentStep === 'string' && (ONBOARDING_STEPS as readonly string[]).includes(currentStep) ? currentStep
          : typeof currentStep === 'number' ? (ONBOARDING_STEPS[currentStep] ?? existing.currentStep) : existing.currentStep,
        completionPercentage: pct,
        onboardingStatus: finished ? 'completed' : completed.length > 0 ? 'in_progress' : 'not_started',
        // Frontend sends the owner-picked industry label ("Home &
        // Living"); store the canonical vertical ("home") so every
        // reader sees one type vocabulary. Unmapped labels keep
        // their raw text; non-strings are ignored, never stored.
        businessType: typeof businessType === 'string' && businessType.trim()
          ? (canonicalBusinessType({ businessType: businessType.trim() }) || businessType.trim().slice(0, 120))
          : undefined,
        primaryWebsite: normalizedWebsite, businessProfile,
        completedAt: finished ? (existing.completedAt || new Date().toISOString()) : existing.completedAt,
        // widgetInstalled / firstSuccessfulConversation / demoDataLoaded
        // are server-derived only (verify-install, chat, seed endpoint);
        // client claims are ignored.
      });
      // Seed the widget domain allowlist from the onboarding website
      // before the embed step shows the snippet (signup/Google may not
      // have captured one; a fresh tenant may carry only the operator
      // app host). Uses this request's website or the stored one, so
      // reaching the embed step always re-checks. An owner-curated
      // list (anything beyond empty/app-host-only) is never rewritten.
      // Seed only from a normalized URL: a pre-fix row may still
      // hold a raw string, and it must stay inert here too.
      const seedWebsite = normalizedWebsite || normalizeWebsiteUrl(existing.primaryWebsite);
      if (widgetConfigRepo && seedWebsite) {
        try {
          const existingConfig = widgetConfigRepo.get(req.user.tenantId!);
          const current = existingConfig?.allowedDomains || [];
          const app = appOriginDomain();
          if (current.length === 0 || current.every((d) => d === app)) {
            const seeded = allowedDomainsForWebsite(seedWebsite);
            if (seeded.length > 0) {
              widgetConfigRepo.upsert(req.user.tenantId!, { allowedDomains: seeded });
              invalidateWidgetAuthCache(req.user.tenantId!);
            }
          }
        } catch (err: any) {
          createContextLogger(logger).warn({ err, tenantId: req.user.tenantId }, 'Failed to seed widget allowedDomains from onboarding website');
        }
      }
      res.json({ progress });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to update onboarding progress');
      res.status(500).json({ error: 'Failed to update onboarding progress' });
    }
  });

  router.post('/progress/complete-step', auth, adminGate, requireJsonObject, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const { step } = req.body;
      const errors = [validateRequiredString(step, 'step')].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      if (!(ONBOARDING_STEPS as readonly string[]).includes(step)) return res.status(400).json({ error: `Unknown onboarding step: ${step}` });
      const progress = onboardingRepo.markStepComplete(req.user.tenantId!, step);
      res.json({ progress });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Complete step failed');
      res.status(500).json({ error: 'Failed to complete step' });
    }
  });

  router.post('/progress/skip-step', auth, adminGate, requireJsonObject, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const { step } = req.body;
      const errors = [validateRequiredString(step, 'step')].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      if (!(ONBOARDING_STEPS as readonly string[]).includes(step)) return res.status(400).json({ error: `Unknown onboarding step: ${step}` });
      const progress = onboardingRepo.skipStep(req.user.tenantId!, step);
      res.json({ progress });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Skip step failed');
      res.status(500).json({ error: 'Failed to skip step' });
    }
  });

  router.get('/first-success-dashboard', auth, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      // Owner's browser timezone buckets "Chats today" by local
      // day (dash2253); absent/invalid keeps the UTC day.
      const timezone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
      const dashboard = onboardingRepo.getFirstSuccessDashboard(
        req.user.tenantId!,
        firstSuccessDayBounds(new Date(), timezone),
      );
      res.json(dashboard);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'First success dashboard failed');
      res.status(500).json({ error: 'Failed to load dashboard' });
    }
  });

  router.get('/activation-checklist', auth, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const checklist = onboardingRepo.getActivationChecklist(req.user.tenantId!);
      res.json(checklist);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Activation checklist failed');
      res.status(500).json({ error: 'Failed to load checklist' });
    }
  });

  router.get('/business-types', (_req: Request, res: Response) => {
    res.json({ types: BUSINESS_TYPES });
  });

  router.post('/seed-demo-data', auth, adminGate, async (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    // Sample conversations/documents are fabricated data. They may only be
    // seeded outside production, or in production when the operator has
    // explicitly opted in with ALLOW_DEMO_SEED=true (default off in prod),
    // so a real customer's workspace never fills with fake conversations.
    if (!isDemoSeedAllowed()) {
      return res.status(403).json({ error: 'Demo data seeding is disabled in production. Set ALLOW_DEMO_SEED=true to enable it.' });
    }
    const tenantId = req.user.tenantId;
    try {
      const now = new Date().toISOString();
      for (const conv of SAMPLE_CONVERSATIONS) {
        const c = conversationRepo.create(tenantId!, conv.sessionId);
        conversationRepo.endConversation(c.id, tenantId!);
        conv.messages.forEach((msg, i) => {
          messageRepo.create({
            conversationId: c.id, tenantId: tenantId!, role: msg.role as 'user' | 'assistant', content: msg.content, sequenceNumber: i + 1,
            tokenCount: msg.content.split(' ').length * 2, latencyMs: msg.role === 'assistant' ? Math.floor(Math.random() * 500) + 200 : 0,
          });
        });
      }
      const demoDocs = [
        { filename: 'Getting Started Guide', sourceType: 'text' as const, content: 'Welcome to the platform. This guide covers setup, configuration, and best practices for using AI Customer Support.' },
        { filename: 'FAQ - Common Questions', sourceType: 'faq' as const, content: 'Q: How do I reset my password?\nA: Go to Settings > Security > Change Password.\n\nQ: What are your business hours?\nA: Mon-Fri 9AM-6PM EST.' },
        { filename: 'Pricing Overview', sourceType: 'text' as const, content: 'For pricing information, please contact our sales team for a personalized quote based on your specific needs.' },
      ];
      // Demo documents need a real knowledge base row: the previous
      // hardcoded knowledgeBaseId 'demo' violated the FK and 500'd.
      let seededDocs = 0;
      if (kbRepo) {
        const demoKb = kbRepo.listByTenant(tenantId!).find((kb) => kb.name === 'Demo Knowledge')
          || kbRepo.create(tenantId!, 'Demo Knowledge', 'Sample documents seeded for exploration');
        for (const doc of demoDocs) {
          const kb = kbDocRepo.create({ knowledgeBaseId: demoKb.id, tenantId: tenantId!, filename: doc.filename, sourceType: doc.sourceType });
          kbDocRepo.updateStatus(kb.id, 'published' as any, undefined, tenantId!);
          seededDocs++;
        }
      }
      onboardingRepo.update(tenantId!, { demoDataLoaded: true });
      res.json({ message: 'Demo data loaded', conversations: SAMPLE_CONVERSATIONS.length, documents: seededDocs });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to seed demo data');
      res.status(500).json({ error: 'Failed to seed demo data' });
    }
  });

  return router;
}
