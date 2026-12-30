import { Router, Request, Response } from 'express';
import { KnowledgeBaseRepository, KbDocumentRepository, SubscriptionRepository } from '@conversation-engine/saas-core';
import { refuseIfOverPlanLimit } from '../utils/plan-enforcement';
import {
  requireJsonObject, validateUUID, validateRequiredString, validateOptionalString,
  validateRequiredEnum, validationError, NAME_MAX, DESCRIPTION_MAX, LABEL_MAX, VALID_DOC_SOURCE_TYPES,
} from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import { isPublicHttpUrl, publicHttpUrl } from '../utils/website-url';

export function createKnowledgeBaseRoutes(kbRepo: KnowledgeBaseRepository, docRepo: KbDocumentRepository, subRepo?: SubscriptionRepository): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const bases = kbRepo.listByTenant(req.user.tenantId);
    res.json({ knowledgeBases: bases });
  });

  router.post('/', adminOrOwner(), requireJsonObject, (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const { name, description } = req.body;

    const errors = [
      validateRequiredString(name, 'name', { maxLength: NAME_MAX }),
      validateOptionalString(description, 'description', { maxLength: DESCRIPTION_MAX }),
    ].filter(Boolean);

    if (errors.length > 0) return validationError(res, errors as any);

    const kbTenantId = req.user.tenantId;
    if (refuseIfOverPlanLimit(res, subRepo, kbTenantId, 'knowledgeBases', () => kbRepo.listByTenant(kbTenantId).length)) return;

    const kb = kbRepo.create(req.user.tenantId, name, description);
    res.status(201).json({ knowledgeBase: kb });
  });

  router.get('/:id', (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const kb = kbRepo.findById(req.params.id, req.user.tenantId);
    if (!kb || kb.tenantId !== req.user.tenantId) return res.status(404).json({ error: 'Knowledge base not found' });
    res.json({ knowledgeBase: kb });
  });

  router.delete('/:id', adminOrOwner(), (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const kb = kbRepo.findById(req.params.id, req.user.tenantId);
    if (!kb || kb.tenantId !== req.user.tenantId) return res.status(404).json({ error: 'Knowledge base not found' });
    kbRepo.delete(kb.id, req.user.tenantId);
    res.json({ message: 'Knowledge base deleted' });
  });

  router.get('/:id/documents', (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const kb = kbRepo.findById(req.params.id, req.user.tenantId);
    if (!kb || kb.tenantId !== req.user.tenantId) return res.status(404).json({ error: 'Knowledge base not found' });
    const docs = docRepo.listByKnowledgeBase(kb.id, req.user.tenantId);
    // security136: legacy private sourceUrls are dropped, not handed
    // back as clickable dashboard links.
    res.json({ documents: docs.map(d => ({ ...d, sourceUrl: publicHttpUrl(d.sourceUrl) ?? null })) });
  });

  router.post('/:id/documents', adminOrOwner(), requireJsonObject, (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const kb = kbRepo.findById(req.params.id, req.user.tenantId);
    if (!kb || kb.tenantId !== req.user.tenantId) return res.status(404).json({ error: 'Knowledge base not found' });

    const { filename, sourceType, sourceUrl } = req.body;
    const errors = [
      validateRequiredString(filename, 'filename', { maxLength: LABEL_MAX }),
      validateRequiredEnum(sourceType, 'sourceType', VALID_DOC_SOURCE_TYPES),
      validateOptionalString(sourceUrl, 'sourceUrl', { maxLength: 500 }),
    ].filter(Boolean);

    // sourceUrl is rendered as a link in the dashboard and handed to
    // the crawl queue on retry: public http(s) only — never
    // javascript:/data: for a later click, and never a private/
    // loopback/link-local/local host (security136, the stored-URL
    // intranet class of security131-135).
    if (typeof sourceUrl === 'string' && sourceUrl.trim() && !isPublicHttpUrl(sourceUrl)) {
      errors.push({ field: 'sourceUrl', message: 'sourceUrl must be a public http(s) URL' } as any);
    }

    if (errors.length > 0) return validationError(res, errors as any);

    const docTenantId = req.user.tenantId;
    if (refuseIfOverPlanLimit(res, subRepo, docTenantId, 'documents', () => docRepo.countByStatus(docTenantId).total)) return;

    const doc = docRepo.create({ knowledgeBaseId: kb.id, tenantId: req.user.tenantId, filename, sourceType, sourceUrl });
    res.status(201).json({ document: doc });
  });

  return router;
}
