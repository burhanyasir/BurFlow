import { Router, Request, Response } from 'express';
import {
  AuditLogRepository,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { parsePagination } from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import { toCsv } from '../utils/csv-formatter';
import { claimBulkExport } from '../services/export-budget';

const logger = createLogger('saas-api:audit');

const VALID_EVENTS = [
  'login', 'logout',
  'api_key.created', 'api_key.deleted',
  'knowledge.uploaded', 'knowledge.deleted',
  'widget.changed',
  'user.invited', 'user.removed',
  'role.changed',
  'billing.updated',
];

/**
 * Audit details written before this change embedded full webhook URLs
 * ("Webhook created for URL: https://hooks.slack.com/services/…"),
 * which are bearer secrets. Redact URL paths on every read so the
 * list/export cannot hand them to anyone with audit access; the host
 * stays for debuggability.
 */
export function redactAuditDetails(details: string | null | undefined): string {
  if (!details) return details || '';
  return details.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const url = new URL(match);
      return `${url.protocol}//${url.host}/[redacted]`;
    } catch {
      return '[redacted-url]';
    }
  });
}

export function createAuditRoutes(auditRepo: AuditLogRepository): Router {
  const router = Router();

  const adminOnly = adminOrOwner();

  router.get('/', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const { page, limit } = parsePagination(req.query as any, { limit: 50, maxLimit: 200 });
      const { eventType, resourceType, from, to, search } = req.query as Record<string, string | undefined>;
      const result = auditRepo.listByTenant(tenantId, { eventType, resourceType, from, to, search }, page, limit);
      res.json({ entries: result.entries.map(e => ({ ...e, details: redactAuditDetails(e.details) })), total: result.total, page, limit });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Audit list failed');
      res.status(500).json({ error: 'Failed to list audit entries' });
    }
  });

  router.get('/export', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const { eventType, from, to } = req.query as Record<string, string | undefined>;
      // Bulk export budget (security80), shared with the other
      // bulk-download routes; claimed before the 10k-row read.
      if (!claimBulkExport(req, res)) return;
      const entries = auditRepo.exportByTenant(tenantId, { eventType, from, to });

      // Shared formatter: user_name/details are member-controlled, so
      // the export needs the same spreadsheet formula-injection
      // escaping the leads export already had (a name like
      // =HYPERLINK(...) executed when the CSV was opened).
      const csv = toCsv(
        ['id', 'user_name', 'event_type', 'resource_type', 'resource_id', 'details', 'ip_address', 'created_at'],
        entries.map(e => [e.id, e.userName, e.eventType, e.resourceType, e.resourceId, redactAuditDetails(e.details), e.ipAddress, e.createdAt]),
      );

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
      // Member/IP export file: private/no-store + nosniff, same as
      // the other PII exports (security31).
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(csv);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Audit export failed');
      res.status(500).json({ error: 'Failed to export audit entries' });
    }
  });

  router.get('/events', (req: Request, res: Response) => {
    res.json(VALID_EVENTS);
  });

  return router;
}
