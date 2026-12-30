import { Router, Request, Response } from 'express';
import type { EnhancedApiKeyRepository, TenantRepository, AuditLogRepository, EnhancedApiKey, AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { normalizeApiKeyPermissions, defaultApiKeyPermissions, effectiveApiKeyPermissions, ResourceLimitError } from '@conversation-engine/saas-core';
import {
  requireJsonObject, validateRequiredString, validateRequiredEnum,
  validationError, LABEL_MAX, validateUUID,
} from '../middleware/validate';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { syncKeyToPipeline, revokeKeyInPipeline } from '../services/pipeline-key-sync';

const VALID_ROLES = ['admin', 'operator', 'service', 'end-user'] as const;

export function createApiKeyRoutes(
  apiKeyRepo: EnhancedApiKeyRepository,
  tenantRepo: TenantRepository,
  auditRepo?: AuditLogRepository,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();
  const logger = createLogger('saas-api:api-keys');
  const safeAuditRepo = auditRepo ?? ({ record: () => undefined } as unknown as AuditLogRepository);

  const adminOnly = async (req: Request, res: Response, next: Function) => {
    // Database role wins over the JWT claim (older tokens stamped every
    // team member as owner). Latency sup-2232: role read rides the
    // async pool when wired; exact sync fallback otherwise, no cache.
    let role = req.user?.role || '';
    const tenantId = req.tenantId || req.user?.tenantId;
    if (req.user?.sub && tenantId) {
      try {
        role = (asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
          ? await tenantRepo.roleForUserAsync(asyncDb, tenantId, req.user.sub)
          : tenantRepo.roleForUser(tenantId, req.user.sub)) || 'viewer';
      } catch { role = 'viewer'; /* fail closed like middleware/roles: an unverifiable role is not the JWT-claimed admin role (security42) */ }
    }
    if (!['admin', 'owner'].includes(role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }
    next();
  };

  const sanitize = (k: EnhancedApiKey) => ({
    id: k.id,
    label: k.label,
    keyPrefix: k.keyPrefix,
    role: k.role,
    lastUsedAt: k.lastUsedAt,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    createdBy: k.createdBy,
    permissions: k.permissions,
  });

  router.get('/', adminOnly, (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const keys = apiKeyRepo.findByTenant(req.user.tenantId);
      res.json({ keys: keys.map(k => sanitize(k)) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List API keys failed');
      res.status(500).json({ error: 'Failed to list API keys' });
    }
  });

  router.post('/', requireJsonObject, adminOnly, async (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

      const { label, role, expiresAt, permissions } = req.body;

      const errors = [
        validateRequiredString(label, 'label', { maxLength: LABEL_MAX }),
        validateRequiredEnum(role || 'end-user', 'role', VALID_ROLES),
        // An unparseable expiry must be a 400, never silently stored as
        // "no expiry" (a never-expiring key the caller believes expires).
        ...(expiresAt !== undefined && expiresAt !== null
          && (typeof expiresAt !== 'string' || !Number.isFinite(new Date(expiresAt).getTime()))
          ? [{ field: 'expiresAt', message: 'expiresAt must be a valid date/time' }]
          : []),
      ].filter(Boolean);

      // Permissions are enforced on every API-key auth path, so they are
      // validated here instead of stored as junk: a caller-supplied list
      // must be a non-empty subset of read/write/admin. When omitted, the
      // role-implied list is stored explicitly so the key's power is
      // visible and never silently wider than its role.
      const normalizedPermissions = permissions === undefined || permissions === null
        ? defaultApiKeyPermissions(role || 'end-user')
        : normalizeApiKeyPermissions(permissions);
      if (!normalizedPermissions) {
        errors.push({ field: 'permissions', message: 'permissions must be a non-empty list of read, write, admin' } as any);
      }

      if (errors.length > 0) return validationError(res, errors as any);

      const tenant = tenantRepo.findById(req.user.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

      const { key, record } = await apiKeyRepo.createAsync(
        req.user.tenantId, label, role || 'end-user', req.user.sub || '',
        expiresAt || undefined, normalizedPermissions as any,
      );

      syncKeyToPipeline(req.user.tenantId, key, label, role || 'end-user', record.expiresAt, record.id, normalizedPermissions ?? undefined);

      safeAuditRepo.record(req.user.tenantId, {
        userId: req.user.sub,
        userName: req.user.name || req.user.email,
        eventType: 'api_key.created',
        resourceType: 'api_key',
        resourceId: record.id,
        details: JSON.stringify({ label, role: role || 'end-user' }),
      });

      res.status(201).json({
        key,
        apiKey: {
          id: record.id,
          label: record.label,
          keyPrefix: record.keyPrefix,
          role: record.role,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          permissions: record.permissions,
        },
      });
    } catch (err: any) {
      if (err instanceof ResourceLimitError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      createContextLogger(logger).error({ err }, 'Create API key failed');
      res.status(500).json({ error: 'Failed to create API key' });
    }
  });

  router.get('/stats', adminOnly, (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const stats = apiKeyRepo.getUsageStats(req.user.tenantId);
      res.json(stats);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'API key stats failed');
      res.status(500).json({ error: 'Failed to fetch API key stats' });
    }
  });

  router.get('/:id', adminOnly, (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const idErr = validateUUID(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const key = apiKeyRepo.findById(req.params.id, req.user.tenantId); // security112: scoped read
      if (!key || key.revokedAt) {
        return res.status(404).json({ error: 'API key not found' });
      }
      res.json(sanitize(key));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Get API key failed');
      res.status(500).json({ error: 'Failed to fetch API key' });
    }
  });

  router.put('/:id/rotate', adminOnly, async (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const idErr = validateUUID(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      // Capture the pre-rotation prefix first: after rotate() the row
      // carries the new secret, and the old pipeline copy can only be
      // revoked by its old prefix.
      const before = apiKeyRepo.findById(req.params.id, req.user.tenantId); // security112: scoped read
      const oldPrefix = before ? before.keyPrefix : '';
      const result = await apiKeyRepo.rotateAsync(req.params.id, req.user.tenantId);
      if (!result) return res.status(404).json({ error: 'API key not found' });
      // The rotated secret (with its original expiry) must reach the
      // pipeline registry too, or the pipeline keeps honouring only the
      // pre-rotation secret — and the pre-rotation secret must be
      // revoked there, or it keeps authenticating after rotation.
      if (oldPrefix && oldPrefix !== result.record.keyPrefix) {
        revokeKeyInPipeline(req.user.tenantId, oldPrefix, result.record.id);
      }
      syncKeyToPipeline(req.user.tenantId, result.key, result.record.label, result.record.role, result.record.expiresAt, result.record.id, effectiveApiKeyPermissions(result.record.role, result.record.permissions));

      safeAuditRepo.record(req.user.tenantId, {
        userId: req.user.sub,
        userName: req.user.name || req.user.email,
        eventType: 'api_key.rotated',
        resourceType: 'api_key',
        resourceId: result.record.id,
        details: JSON.stringify({ label: result.record.label }),
      });

      res.json({
        key: result.key,
        id: result.record.id,
        label: result.record.label,
        keyPrefix: result.record.keyPrefix,
        role: result.record.role,
        createdAt: result.record.createdAt,
        expiresAt: result.record.expiresAt,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Rotate API key failed');
      res.status(500).json({ error: 'Failed to rotate API key' });
    }
  });

  router.delete('/:id', adminOnly, (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const idErr = validateUUID(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const key = apiKeyRepo.findById(req.params.id, req.user.tenantId); // security112: scoped read
      if (!key) {
        return res.status(404).json({ error: 'API key not found' });
      }

      const revoked = apiKeyRepo.revoke(req.params.id, req.user.tenantId);
      if (!revoked) return res.status(404).json({ error: 'API key not found or already revoked' });
      // The pipeline copy must die with the SaaS-side key.
      revokeKeyInPipeline(req.user.tenantId, key.keyPrefix, key.id);

      safeAuditRepo.record(req.user.tenantId, {
        userId: req.user.sub,
        userName: req.user.name || req.user.email,
        eventType: 'api_key.deleted',
        resourceType: 'api_key',
        resourceId: key.id,
        details: JSON.stringify({ label: key.label }),
      });

      res.status(200).json({
        message: 'API key revoked',
        apiKey: { id: key.id, revoked: true },
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Revoke API key failed');
      res.status(500).json({ error: 'Failed to revoke API key' });
    }
  });

  router.get('/:id/usage', adminOnly, (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const idErr = validateUUID(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const key = apiKeyRepo.findById(req.params.id, req.user.tenantId); // security112: scoped read
      if (!key || key.revokedAt) {
        return res.status(404).json({ error: 'API key not found' });
      }
      res.json({
        keyId: key.id,
        label: key.label,
        totalRequests: key.totalRequests,
        lastUsedAt: key.lastUsedAt,
        createdAt: key.createdAt,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'API key usage failed');
      res.status(500).json({ error: 'Failed to fetch API key usage' });
    }
  });

  return router;
}