import { Router, Request, Response } from 'express';
import {
  UptimeRepository, SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
  SecurityStatusType, IncidentSeverity, IncidentStatus,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  validateUUID, requireJsonObject, validationError,
  validateRequiredString, validateOptionalString, validateRequiredEnum, validateEnum,
} from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import { isPublicHttpUrl, publicHttpUrl } from '../utils/website-url';

const logger = createLogger('saas-api:trust');

const INCIDENT_STATUSES: readonly IncidentStatus[] = ['investigating', 'identified', 'monitoring', 'resolved'];

function isIncidentStatus(value: unknown): value is IncidentStatus {
  return typeof value === 'string' && (INCIDENT_STATUSES as readonly string[]).includes(value);
}

const SECURITY_STATUSES: readonly SecurityStatusType[] = ['secure', 'ats_risk', 'needs_attention', 'critical'];
const INCIDENT_SEVERITIES: readonly IncidentSeverity[] = ['low', 'medium', 'high', 'critical'];
const SUBPROCESSOR_STATUSES = ['active', 'retired'] as const;

// Trust writes had no validation at all (security37): findings was
// JSON.stringify'd raw into security_status and echoed by GET forever,
// status/severity accepted any string despite closed enums, DPA
// fileUrl accepted javascript:/data: schemes, text was unbounded up
// to the authed body limit, and non-string/non-number values 500'd
// on the SQLite binder. Admin-gated, own tenant, no frontend
// producer — these generous bounds cannot break a real caller.
function findingsError(findings: unknown): string | null {
  if (findings === undefined || findings === null) return null;
  if (!Array.isArray(findings) || findings.length > 100
    || findings.some((f) => typeof f !== 'string' || f.length > 2000)
    || JSON.stringify(findings).length > 16 * 1024) {
    return 'findings must be an array of at most 100 strings (2000 chars each, 16KB total)';
  }
  return null;
}

function fileUrlError(fileUrl: unknown): string | null {
  if (typeof fileUrl !== 'string' || !fileUrl.trim() || fileUrl.length > 2048) {
    return 'fileUrl must be an http(s) URL of at most 2048 characters';
  }
  try {
    const url = new URL(fileUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return 'fileUrl must be an http(s) URL without embedded credentials';
    }
  } catch { return 'fileUrl must be a valid URL'; }
  // security137: same public-host fence as every other stored URL
  // (security131-136) — a private/loopback/.local fileUrl was stored
  // and handed back by GET /dpa to any tenant member as a link into
  // their own LAN.
  if (!isPublicHttpUrl(fileUrl)) {
    return 'fileUrl must point to a public host, not a private or local address';
  }
  return null;
}

function isFiniteNumberIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function createTrustRoutes(
  uptimeRepo: UptimeRepository,
  securityRepo: SecurityStatusRepository,
  incidentRepo: IncidentRepository,
  complianceRepo: ComplianceDocumentRepository,
  dpaRepo: DpaRepository,
  subRepo: SubprocessorRepository,
): Router {
  const router = Router();

  const adminOnly = adminOrOwner();

  // ── Uptime ──

  router.get('/uptime', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const days = parseInt(req.query.days as string || '30', 10);
      const history = uptimeRepo.listByTenant(tenantId, days);
      const aggregate = uptimeRepo.getAggregate(tenantId, days);
      res.json({ history, aggregate });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List uptime failed');
      res.status(500).json({ error: 'Failed to list uptime' });
    }
  });

  router.post('/uptime', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { date, uptimePercentage, downtimeSeconds } = req.body;
      const errors = [validateRequiredString(date, 'date', { maxLength: 32 })].filter(Boolean);
      if (!isFiniteNumberIn(uptimePercentage, 0, 100)) {
        errors.push({ field: 'uptimePercentage', message: 'Must be a number between 0 and 100' });
      }
      if (!isFiniteNumberIn(downtimeSeconds, 0, 366 * 24 * 3600)) {
        errors.push({ field: 'downtimeSeconds', message: 'Must be a non-negative number' });
      }
      if (errors.length > 0) return validationError(res, errors as any);
      const record = uptimeRepo.record(req.tenantId!, date, uptimePercentage, downtimeSeconds);
      res.status(201).json(record);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Record uptime failed');
      res.status(500).json({ error: 'Failed to record uptime' });
    }
  });

  // ── Security ──

  router.get('/security', (req: Request, res: Response) => {
    try {
      const status = securityRepo.findByTenant(req.tenantId!);
      if (!status) return res.json({ status: 'secure', lastScanAt: null, findings: '[]' });
      res.json(status);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Get security status failed');
      res.status(500).json({ error: 'Failed to fetch security status' });
    }
  });

  router.post('/security', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { status, findings } = req.body as { status: SecurityStatusType; findings?: string[] | null };
      const errors = [validateRequiredEnum(status, 'status', SECURITY_STATUSES)].filter(Boolean);
      const fErr = findingsError(findings);
      if (fErr) errors.push({ field: 'findings', message: fErr });
      if (errors.length > 0) return validationError(res, errors as any);
      const result = securityRepo.upsert(req.tenantId!, status, findings ?? []);
      res.status(201).json(result);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Upsert security status failed');
      res.status(500).json({ error: 'Failed to update security status' });
    }
  });

  // ── Incidents ──

  router.get('/incidents', (req: Request, res: Response) => {
    try {
      const status = req.query.status as string | undefined;
      if (status !== undefined && !isIncidentStatus(status)) {
        return res.status(400).json({ error: `status must be one of: ${INCIDENT_STATUSES.join(', ')}`, field: 'status' });
      }
      const incidents = incidentRepo.listByTenant(req.tenantId!, status);
      res.json(incidents);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List incidents failed');
      res.status(500).json({ error: 'Failed to list incidents' });
    }
  });

  router.post('/incidents', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { title, description, severity } = req.body as { title: string; description?: string; severity: IncidentSeverity };
      const errors = [
        validateRequiredString(title, 'title', { maxLength: 200 }),
        validateOptionalString(description, 'description', { maxLength: 5000 }),
        validateRequiredEnum(severity, 'severity', INCIDENT_SEVERITIES),
      ].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      const incident = incidentRepo.create(req.tenantId!, title, description ?? '', severity);
      res.status(201).json(incident);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Create incident failed');
      res.status(500).json({ error: 'Failed to create incident' });
    }
  });

  router.put('/incidents/:id/status', adminOnly, (req: Request, res: Response) => {
    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return res.status(400).json({ error: idErr.message, field: idErr.field });
    try {
      const { status } = (req.body || {}) as { status?: unknown };
      if (!isIncidentStatus(status)) {
        return res.status(400).json({ error: `status must be one of: ${INCIDENT_STATUSES.join(', ')}`, field: 'status' });
      }
      const updated = incidentRepo.updateStatus(req.params.id, req.tenantId!, status);
      if (!updated) return res.status(404).json({ error: 'Incident not found' });
      res.json(updated);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Update incident status failed');
      res.status(500).json({ error: 'Failed to update incident status' });
    }
  });

  // ── Compliance Documents ──

  router.get('/compliance', (req: Request, res: Response) => {
    try {
      const docs = complianceRepo.listByTenant(req.tenantId!);
      // security137: legacy rows may carry a non-public fileUrl.
      res.json(docs.map((d) => ({ ...d, fileUrl: publicHttpUrl(d.fileUrl) ?? null })));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List compliance documents failed');
      res.status(500).json({ error: 'Failed to list compliance documents' });
    }
  });

  // ── DPA ──

  router.get('/dpa', (req: Request, res: Response) => {
    try {
      const dpa = dpaRepo.findByTenant(req.tenantId!);
      if (!dpa) return res.json(null);
      // security137: legacy rows may carry a non-public fileUrl.
      res.json({ ...dpa, fileUrl: publicHttpUrl(dpa.fileUrl) ?? null });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Get DPA failed');
      res.status(500).json({ error: 'Failed to fetch DPA' });
    }
  });

  router.post('/dpa', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { version, fileUrl, signedAt, expiresAt } = req.body as { version: string; fileUrl: string; signedAt?: string; expiresAt?: string };
      const errors = [
        validateRequiredString(version, 'version', { maxLength: 100 }),
        validateOptionalString(signedAt, 'signedAt', { maxLength: 64 }),
        validateOptionalString(expiresAt, 'expiresAt', { maxLength: 64 }),
      ].filter(Boolean);
      const urlErr = fileUrlError(fileUrl);
      if (urlErr) errors.push({ field: 'fileUrl', message: urlErr });
      if (errors.length > 0) return validationError(res, errors as any);
      const dpa = dpaRepo.upsert(req.tenantId!, version, fileUrl, signedAt, expiresAt);
      res.status(201).json(dpa);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Upsert DPA failed');
      res.status(500).json({ error: 'Failed to update DPA' });
    }
  });

  // ── Subprocessors ──

  router.get('/subprocessors', (req: Request, res: Response) => {
    try {
      const subs = subRepo.listByTenant(req.tenantId!);
      res.json(subs);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List subprocessors failed');
      res.status(500).json({ error: 'Failed to list subprocessors' });
    }
  });

  router.post('/subprocessors', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { name, purpose, location, dataProcessed } = req.body as { name: string; purpose: string; location: string; dataProcessed: string };
      const errors = [
        validateRequiredString(name, 'name', { maxLength: 200 }),
        validateRequiredString(purpose, 'purpose', { maxLength: 1000 }),
        validateRequiredString(location, 'location', { maxLength: 200 }),
        validateRequiredString(dataProcessed, 'dataProcessed', { maxLength: 1000 }),
      ].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      const sub = subRepo.create(req.tenantId!, name, purpose, location, dataProcessed);
      res.status(201).json(sub);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Create subprocessor failed');
      res.status(500).json({ error: 'Failed to create subprocessor' });
    }
  });

  router.put('/subprocessors/:id', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return res.status(400).json({ error: idErr.message, field: idErr.field });
    try {
      const { name, purpose, location, dataProcessed, status } = req.body as { name?: string; purpose?: string; location?: string; dataProcessed?: string; status?: 'active' | 'retired' };
      const errors = [
        validateOptionalString(name, 'name', { maxLength: 200 }),
        validateOptionalString(purpose, 'purpose', { maxLength: 1000 }),
        validateOptionalString(location, 'location', { maxLength: 200 }),
        validateOptionalString(dataProcessed, 'dataProcessed', { maxLength: 1000 }),
        validateEnum(status, 'status', SUBPROCESSOR_STATUSES),
      ].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      const updated = subRepo.update(req.params.id, req.tenantId!, { name, purpose, location, dataProcessed, status });
      if (!updated) return res.status(404).json({ error: 'Subprocessor not found' });
      res.json(updated);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Update subprocessor failed');
      res.status(500).json({ error: 'Failed to update subprocessor' });
    }
  });

  router.delete('/subprocessors/:id', adminOnly, (req: Request, res: Response) => {
    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return res.status(400).json({ error: idErr.message, field: idErr.field });
    try {
      const deleted = subRepo.delete(req.params.id, req.tenantId!);
      if (!deleted) return res.status(404).json({ error: 'Subprocessor not found' });
      res.json({ success: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Delete subprocessor failed');
      res.status(500).json({ error: 'Failed to delete subprocessor' });
    }
  });

  return router;
}
