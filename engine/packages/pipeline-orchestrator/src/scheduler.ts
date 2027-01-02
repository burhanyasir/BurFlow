import { createLogger } from '@conversation-engine/logger';
import {
  WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository, WebsiteScannerService, BrandExtractor,
} from '@conversation-engine/saas-core';
import type { DueScanProgress } from '@conversation-engine/saas-core';

const logger = createLogger('orchestrator:website-scan-scheduler');

export interface WebsiteScanSchedulerOptions {
  intervalMs?: number;
  now?: () => string;
  /** Test seam: override the due-scan pass (production uses the
   *  WebsiteScannerService built from deps). Receives the same
   *  per-scan progress callback production passes to the scanner. */
  processDueScans?: (
    nowIso: string,
    onScanProgress: (progress: DueScanProgress) => void,
  ) => Promise<unknown[]>;
}

export function createWebsiteScanScheduler(
  deps: {
    scanRepo: WebsiteScanRepository;
    pageRepo: ScannedPageRepository;
    kbRepo: KnowledgeBaseRepository;
    docRepo: KbDocumentRepository;
    chunkRepo: KbChunkRepository;
    onCatalogueScan?: (
      tenantId: string,
      pages: Array<{ url: string; text: string }>,
    ) => void | Promise<void>;
  },
  options: WebsiteScanSchedulerOptions = {},
) {
  const scanner = new WebsiteScannerService(
    { ...deps, brandExtractor: new BrandExtractor() },
    {},
  );
  const intervalMs = options.intervalMs ?? 60_000;
  let timer: NodeJS.Timeout | null = null;
  let tickInFlight = false;
  // Ops 0653 heartbeat: seeded at start(), then tick begin + finish.
  // An overlap skip records nothing, so a tick wedged inside
  // processDueScans ages into stale in /api/health (background-loops)
  // instead of the armed interval masking it forever.
  let lastTickAtMs: number | null = null;
  // Ops 0832 per-scan heartbeat: the tick window is 4h (legit worst
  // tick 20 scans x 600s), so one scan wedged past its deadline was
  // invisible for hours and indistinguishable from a busy tick.
  // Active-scan start is recorded at dispatch only and never
  // refreshed (a wedged scan cannot mask itself); the settled stamp
  // lands only when a scan actually settles. Ages only, no ids.
  let activeScanStartedAtMs: number | null = null;
  let lastScanSettledAtMs: number | null = null;
  const onScanProgress = (progress: DueScanProgress): void => {
    if (progress.phase === 'started') {
      activeScanStartedAtMs = Date.now();
    } else {
      activeScanStartedAtMs = null;
      lastScanSettledAtMs = Date.now();
    }
  };
  const processDueScans = options.processDueScans
    ?? ((nowIso: string, onProgress: (p: DueScanProgress) => void) =>
      scanner.processDueScans(nowIso, 20, onProgress));

  async function tick(): Promise<void> {
    if (tickInFlight) return;
    tickInFlight = true;
    lastTickAtMs = Date.now();
    try {
      const results = await processDueScans(
        options.now ? options.now() : new Date().toISOString(),
        onScanProgress,
      );
      if (results.length > 0) {
        logger.info({ count: results.length }, 'Website scanner processed due scans');
      }
    } catch (err: any) {
      logger.error({ err }, 'Website scan scheduler tick failed');
    } finally {
      tickInFlight = false;
      // Tick over (returned or threw): no scan is active any more.
      // A wedged scan keeps the tick in flight, so its start stamp
      // survives and ages into stuck. Clearing here never fakes a
      // settle — lastScanSettledAtMs is untouched.
      activeScanStartedAtMs = null;
      lastTickAtMs = Date.now();
    }
  }

  return {
    start(): void {
      if (timer) return;
      lastTickAtMs = Date.now(); // seed: a first tick that wedges still ages into stale
      void tick();
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
      logger.info({ intervalMs }, 'Website scan scheduler started');
    },
    stop(): void {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    async runNow(): Promise<void> {
      await tick();
    },
    getStatus(): {
      running: boolean;
      tickInFlight: boolean;
      lastTickAtMs: number | null;
      activeScanStartedAtMs: number | null;
      lastScanSettledAtMs: number | null;
      dueScanCount: number;
      oldestDueScanAtMs: number | null;
    } {
      // Ops 1032 due-scan backlog: scans already due but not yet
      // run. -1 = probe unavailable (table/DB broken or older
      // repo): getStatus feeds /api/health and must report state,
      // never throw the endpoint into a 500 (knowledge-worker twin).
      let dueScanCount = -1;
      let oldestDueScanAtMs: number | null = null;
      try {
        const backlog = deps.scanRepo.dueScanBacklog(new Date().toISOString());
        dueScanCount = backlog.dueCount;
        oldestDueScanAtMs = backlog.oldestDueAtMs;
      } catch { dueScanCount = -1; oldestDueScanAtMs = null; }
      return {
        running: timer !== null, tickInFlight, lastTickAtMs,
        activeScanStartedAtMs, lastScanSettledAtMs,
        dueScanCount, oldestDueScanAtMs,
      };
    },
  };
}
