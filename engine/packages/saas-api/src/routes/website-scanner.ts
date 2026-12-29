import { Router, Request, Response } from 'express';
import {
  WebsiteScannerService,
  WebsiteScanRepository, ScannedPageRepository, KbChunkRepository,
  computeNextScanAt, validateRootUrl,
} from '@conversation-engine/saas-core';
import { adminOrOwner } from '../middleware/roles';
import { createRateLimit } from '../middleware/rate-limit';

export interface WebsiteScannerRouteDeps {
  scanner: WebsiteScannerService;
  scanRepo: WebsiteScanRepository;
  pageRepo: ScannedPageRepository;
  /** When present, scan status surfaces the tenant's chunk count. */
  chunkRepo?: KbChunkRepository;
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

      const { url, crawlMode, schedule, maxDepth, pageLimit } = req.body || {};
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
      });
      res.status(202).json({ scan });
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
        return res.json({ scan: null, pages: [], chunk_count: 0 });
      }
      // Metadata only: full page content made every status poll a
      // multi-MB payload (P2-5); the dashboard needs counts/status.
      const pages = deps.pageRepo.listMetadataByScan(scan.id, tenantId);
      let chunkCount: number | undefined;
      try { chunkCount = deps.chunkRepo?.countByTenant(tenantId); } catch { chunkCount = undefined; }
      res.json({ scan, pages, chunk_count: chunkCount });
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
