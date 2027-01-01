import { Router, Request, Response } from 'express';
import {
  WebsiteScannerService,
  WebsiteScanRepository, ScannedPageRepository, KbChunkRepository,
  computeNextScanAt, validateRootUrl, verifyRescanToken, lastSyncedAt,
} from '@conversation-engine/saas-core';
import type { WidgetConfigRepository } from '@conversation-engine/saas-core';
import { unionSeedAllowedDomains } from '../services/allowed-domains-seed';
import { adminOrOwner } from '../middleware/roles';
import { createRateLimit } from '../middleware/rate-limit';

export interface WebsiteScannerRouteDeps {
  scanner: WebsiteScannerService;
  scanRepo: WebsiteScanRepository;
  pageRepo: ScannedPageRepository;
  /** When present, scan status surfaces the tenant's chunk count. */
  chunkRepo?: KbChunkRepository;
  /** When present, starting a scan union-seeds its origin into the
   *  widget allowlist (allowedDomains class fix). */
  widgetConfigRepo?: WidgetConfigRepository;
}

const VALID_SCHEDULES = new Set<string>(['manual', 'daily', 'weekly']);
const VALID_CRAWL_MODES = new Set<string>(['discover', 'update']);
const MAX_DEPTH = 5;
const MAX_PAGE_LIMIT = 500;

export function createWebsiteScannerRoutes(deps: WebsiteScannerRouteDeps): Router {
  const router = Router();

  // Per-tenant scan-start budget. This router is mounted before the
  // /api/knowledge IP limiter, so only the global 100/min/IP applied —
  // and startScan's cancelRunning only flips a DB flag checked after
  // the crawl finishes, so repeated starts ran parallel crawls of up
  // to 500 pages each (fetch + embedding cost) for one tenant.
  const scanStartLimiter = createRateLimit({
    windowMs: 60_000, max: 5,
    keyFn: (req) => `knowledge-scan:${req.tenantId || req.ip || 'unknown'}`,
    message: 'Too many scans started. Please wait a moment before starting another scan.',
  });

  // POST /api/knowledge/scan — start a website scan
  router.post('/scan', adminOrOwner(), scanStartLimiter, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });

      const { url, crawlMode, schedule, maxDepth, pageLimit, allowShrink } = req.body || {};
      if (!url || typeof url !== 'string' || url.trim().length === 0) {
        return res.status(400).json({ error: 'url is required' });
      }
      if (crawlMode !== undefined && !VALID_CRAWL_MODES.has(crawlMode)) {
        return res.status(400).json({ error: 'crawlMode must be "discover" or "update"' });
      }
      if (schedule !== undefined && !VALID_SCHEDULES.has(schedule)) {
        return res.status(400).json({ error: 'schedule must be "manual", "daily" or "weekly"' });
      }
      if (maxDepth !== undefined && (typeof maxDepth !== 'number' || maxDepth < 1 || maxDepth > MAX_DEPTH)) {
        return res.status(400).json({ error: `maxDepth must be between 1 and ${MAX_DEPTH}` });
      }
      if (pageLimit !== undefined && (typeof pageLimit !== 'number' || pageLimit < 1 || pageLimit > MAX_PAGE_LIMIT)) {
        return res.status(400).json({ error: `pageLimit must be between 1 and ${MAX_PAGE_LIMIT}` });
      }

      const scan = deps.scanner.startScan(tenantId, url.trim(), {
        crawlMode,
        schedule,
        maxDepth,
        pageLimit,
        allowShrink: allowShrink === true,
      });
      // Scanning a site is a domain-establishing event: union-seed
      // its origin (apex+www) so the widget works there. Scan used
      // to never touch the allowlist — knowledge loaded, widget 403
      // on that origin (allowedDomains class fix). Best-effort: a
      // seed failure never fails the scan start, and the response
      // says honestly whether the domain may embed now.
      let allowedDomainsSeed: ReturnType<typeof unionSeedAllowedDomains> | null = null;
      if (deps.widgetConfigRepo) {
        try {
          allowedDomainsSeed = unionSeedAllowedDomains(deps.widgetConfigRepo, tenantId, url.trim());
        } catch { /* best-effort */ }
      }
      res.status(202).json({
        scan,
        ...(allowedDomainsSeed ? {
          allowedDomains: allowedDomainsSeed.allowedDomains,
          websiteDomainAllowed: allowedDomainsSeed.websiteDomainAllowed,
        } : {}),
      });
    } catch (err: any) {
      const message = err instanceof Error ? err.message : String(err);
      if (/url|http|https|private network|hostname/i.test(message)) {
        return res.status(400).json({ error: message });
      }
      res.status(500).json({ error: 'Failed to start website scan' });
    }
  });

  // GET /api/knowledge/scan/status?scanId=... — scan progress + crawled pages
  router.get('/scan/status', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });

      const scanId = typeof req.query.scanId === 'string' ? req.query.scanId : undefined;
      const scan = scanId
        ? deps.scanRepo.findById(scanId, tenantId) // security114: scoped read
        : deps.scanRepo.findLatestByTenant(tenantId);
      if (scanId) {
        if (!scan || scan.tenantId !== tenantId) {
          return res.status(404).json({ error: 'Scan not found' });
        }
      } else if (!scan) {
        // Polling without an explicit scan id — a tenant that has never run a
        // scan is a valid state, not an error (avoids 404 noise on the
        // knowledge dashboard).
        return res.json({ scan: null, pages: [], chunk_count: 0, last_synced_at: null });
      }
      // Metadata only: full page content made every status poll a
      // multi-MB payload (P2-5); the dashboard needs counts/status.
      const pages = deps.pageRepo.listMetadataByScan(scan.id, tenantId);
      let chunkCount: number | undefined;
      try { chunkCount = deps.chunkRepo?.countByTenant(tenantId); } catch { chunkCount = undefined; }
      // Last-synced (D19): when knowledge last actually completed
      // a sync, so staleness is visible instead of guessed.
      let lastSynced: string | null = null;
      try { lastSynced = lastSyncedAt(deps.scanRepo.listByTenant(tenantId, 20)); } catch { /* best-effort */ }
      res.json({ scan, pages, chunk_count: chunkCount, last_synced_at: lastSynced });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch scan status' });
    }
  });

  // PUT /api/knowledge/scan/schedule — schedule an existing scan for a site
  router.put('/scan/schedule', adminOrOwner(), (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });

      const { url, schedule } = req.body || {};
      if (!VALID_SCHEDULES.has(schedule)) {
        return res.status(400).json({ error: 'schedule must be "manual", "daily" or "weekly"' });
      }

      let scan: any = null;
      if (url !== undefined && url !== null && !(typeof url === 'string' && !url.trim())) {
        // An explicit url names the site to schedule — never fall
        // back to the tenant's latest scan on a miss: that silently
        // scheduled a DIFFERENT site's auto-rescan and reported
        // success (ops 2232). startScan stores rootUrl normalized
        // (trailing slash, hash stripped), so normalize the same
        // way before the exact-match lookup; a malformed or
        // never-scanned url fails honestly instead.
        if (typeof url !== 'string') {
          return res.status(400).json({ error: 'url must be a string' });
        }
        let normalized: string;
        try {
          const parsed = validateRootUrl(url.trim());
          parsed.hash = '';
          if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
            parsed.pathname = parsed.pathname.replace(/\/+$/, '');
          }
          normalized = parsed.toString();
        } catch (err: any) {
          return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid website URL' });
        }
        scan = deps.scanRepo.findLatestByTenantAndUrl(tenantId, normalized);
        if (!scan) {
          return res.status(404).json({ error: 'No scan exists for this url. Start a scan for it first.' });
        }
      } else {
        scan = deps.scanRepo.findLatestByTenant(tenantId);
      }
      if (!scan) {
        return res.status(400).json({ error: 'No scan exists for this tenant. Start a scan first or provide a url.' });
      }

      const nextScanAt = computeNextScanAt(schedule);
      deps.scanRepo.updateSchedule(scan.id, schedule, nextScanAt, tenantId);
      res.json({ scan: deps.scanRepo.findById(scan.id, tenantId) }); // security114: scoped requery
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to update scan schedule' });
    }
  });

  // GET /api/knowledge/scan/history — recent scans for the tenant
  router.get('/scan/history', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const scans = deps.scanRepo.listByTenant(tenantId, 20);
      res.json({ scans });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch scan history' });
    }
  });

  return router;
}

/**
 * Token-protected rescan trigger (D19) for schedulers / store
 * webhooks: POST /api/knowledge/scan/trigger with header
 * `x-rescan-token` and body { tenantId, url }. Mounted WITHOUT
 * session auth, so it is deliberately narrow:
 * - disabled (503) unless BURFLOW_RESCAN_TOKEN is configured
 *   (>=16 chars); constant-time compare, never falls open;
 * - only re-scans a site the tenant has already scanned (the url
 *   must match an existing scan) — no arbitrary-URL crawling;
 * - inherits that scan's depth/limit/schedule; rate-limited.
 * The scheduled daily/weekly path (processDueScans) remains the
 * primary refresher; this is the on-change accelerator.
 */
export function createRescanTriggerRoutes(
  deps: WebsiteScannerRouteDeps,
  opts: { token?: string } = {},
): Router {
  const router = Router();
  const limiter = createRateLimit({
    windowMs: 60_000, max: 5,
    keyFn: (req) => `rescan-trigger:${req.ip || 'unknown'}`,
    message: 'Too many rescan triggers. Please wait a moment.',
  });
  router.post('/scan/trigger', limiter, (req: Request, res: Response) => {
    const expected = opts.token ?? process.env.BURFLOW_RESCAN_TOKEN;
    if (!expected || expected.length < 16) {
      return res.status(503).json({ error: 'Rescan trigger is not configured' });
    }
    const provided = req.header('x-rescan-token');
    if (!verifyRescanToken(provided, expected)) {
      return res.status(401).json({ error: 'Invalid rescan token' });
    }
    const { tenantId, url } = req.body || {};
    if (!tenantId || typeof tenantId !== 'string' || !url || typeof url !== 'string') {
      return res.status(400).json({ error: 'tenantId and url are required' });
    }
    let normalized: string;
    try {
      const parsed = validateRootUrl(url.trim());
      parsed.hash = '';
      if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
        parsed.pathname = parsed.pathname.replace(/\/+$/, '');
      }
      normalized = parsed.toString();
    } catch {
      return res.status(400).json({ error: 'Invalid website URL' });
    }
    const previous = deps.scanRepo.findLatestByTenantAndUrl(tenantId, normalized);
    if (!previous) {
      return res.status(404).json({ error: 'No scan exists for this tenant and url' });
    }
    const scan = deps.scanner.startScan(tenantId, normalized, {
      crawlMode: 'discover',
      schedule: previous.schedule,
      maxDepth: previous.maxDepth,
      pageLimit: previous.pageLimit,
    });
    return res.status(202).json({ scan });
  });
  return router;
}
