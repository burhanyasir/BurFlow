import { Router, Request, Response } from 'express';
import { TenantRepository, TeamMemberRepository, WidgetConfigRepository, UserRepository, generateToken, ResourceLimitError } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { adminOrOwner } from '../middleware/roles';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { isSafeImageUrl, isHexColor, customCssError } from '../utils/branding-validation';
import { initialAllowedDomains, invalidateWidgetAuthCache } from '../middleware/auth';
import { unionSeedAllowedDomains } from '../services/allowed-domains-seed';

const logger = createLogger('saas-api:agency');

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export interface AgencyRouteDeps {
  tenantRepo: TenantRepository;
  jwtSecret: string;
  widgetConfigRepo?: WidgetConfigRepository;
  teamRepo?: TeamMemberRepository;
  userRepo?: UserRepository;
  asyncDb?: AsyncSqlDatabase | null;
}

function serializeWorkspace(t: any) {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    plan: t.plan,
    subscriptionStatus: t.subscriptionStatus,
    customDomain: t.customDomain || null,
    createdAt: t.createdAt,
  };
}

export function createAgencyRoutes({ tenantRepo, jwtSecret, widgetConfigRepo, teamRepo, userRepo, asyncDb }: AgencyRouteDeps): Router {
  // Pre-hijack gate (security49): customDomain is a globally-unique
  // domain claim with no ownership proof. An unverified account
  // (possibly a squatter on the mailbox owner's email, holding a full
  // owner session from signup) must not claim a NEW domain — squatted
  // domains block legit agency tenants with 409 and survive the
  // mailbox owner's claim (the purge never touches custom_domain).
  // Clearing, round-tripping the stored domain, and branding-only
  // saves stay open; verified actors are unaffected. Legacy callers
  // without userRepo keep prior behaviour; production wires it.
  const unverifiedDomainPlant = (req: Request, domain: string | null | undefined, stored?: string | null): boolean => {
    if (!domain || domain === (stored || null) || !userRepo || !req.user?.sub) return false;
    try { return !userRepo.findById(req.user.sub)?.emailVerified; } catch { return true; }
  };
  const rejectUnverifiedDomain = (res: Response) => res.status(403).json({
    error: 'Verify your email address before claiming a custom domain. Check your inbox for the verification link.',
    code: 'EMAIL_NOT_VERIFIED',
  });
  const router = Router();

  const adminOnly = adminOrOwner(tenantRepo, asyncDb);

  // Latency sup-2032: handler-body role reads ride the async pool
  // when wired (same pattern as subscription-requests/support);
  // exact sync fallback otherwise. No cache: demotion/removal in
  // either workspace still bites on the next request.
  const roleForUser = async (tenantId: string, userId: string) => asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(asyncDb, tenantId, userId)
    : tenantRepo.roleForUser(tenantId, userId);

  // List workspaces the caller may switch to. Children are listed only
  // for admin/owner of the current workspace; the parent is returned
  // only when the caller actually belongs to it — a client-workspace
  // member must not learn the agency workspace's name/slug/domain, and
  // a non-admin member still needs the parent entry to switch back
  // instead of being trapped in the client workspace.
  router.get('/workspaces', async (req: Request, res: Response) => {
    try {
      const role = await roleForUser(req.tenantId!, req.user!.sub);
      const isAdmin = role === 'admin' || role === 'owner';
      const workspaces = isAdmin
        ? tenantRepo.findSubTenantsByParentId(req.tenantId!)
            .filter(t => tenantRepo.hasTenantAccess(t.id, req.user!.sub))
            .map(serializeWorkspace)
        : [];
      const current = tenantRepo.findById(req.tenantId!);
      const parentRow = current?.parentTenantId ? tenantRepo.findById(current.parentTenantId) : null;
      const parent = parentRow && tenantRepo.hasTenantAccess(parentRow.id, req.user!.sub)
        ? serializeWorkspace(parentRow) : null;
      res.json({ workspaces, parent });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to list agency workspaces');
      res.status(500).json({ error: 'Failed to list agency workspaces' });
    }
  });

  // Create a new client workspace under this agency
  router.post('/workspaces', adminOnly, (req: Request, res: Response) => {
    try {
      const { name, customDomain } = req.body || {};
      if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
        return res.status(400).json({ error: 'Workspace name is required (max 120 chars)' });
      }
      // One level only: a client workspace creating its own children
      // would escape the agency's list/switch family and chain access.
      const current = tenantRepo.findById(req.tenantId!);
      if (current?.parentTenantId) {
        return res.status(403).json({ error: 'Client workspaces cannot create sub-workspaces' });
      }
      let domain: string | undefined;
      if (customDomain !== undefined && customDomain !== null && customDomain !== '') {
        if (typeof customDomain !== 'string' || !DOMAIN_RE.test(customDomain.trim())) {
          return res.status(400).json({ error: 'customDomain must be a valid domain name' });
        }
        domain = customDomain.trim().toLowerCase();
        if (tenantRepo.findByCustomDomain(domain)) {
          return res.status(409).json({ error: 'customDomain is already in use' });
        }
      }
      if (unverifiedDomainPlant(req, domain)) return rejectUnverifiedDomain(res);
      // The client workspace belongs to the agency OWNER, not to
      // whoever clicked create: an agency admin previously became the
      // child's sole owner (owner-only delete/billing/export powers,
      // agency owner locked out of list/switch, ownership kept even
      // after removal from the agency). A non-owner creator joins the
      // child as admin — the role they already hold in the agency —
      // so they can work in it without owning it. Without a teamRepo
      // wired the creator simply has no child access (owner still
      // does); never fall back to creator-owns-child.
      const agencyOwnerId = current?.ownerId || req.user!.sub;
      const workspace = tenantRepo.create({
        name: name.trim(),
        ownerId: agencyOwnerId,
        parentTenantId: req.tenantId!,
        customDomain: domain,
      });
      if (teamRepo && req.user!.sub !== agencyOwnerId) {
        try {
          teamRepo.add(workspace.id, req.user!.sub, req.user!.email || '', req.user!.name || '', 'admin', agencyOwnerId);
        } catch (err: any) {
          createContextLogger(logger).error({ err }, 'Failed to add creator as client workspace admin');
        }
      }
      // New client workspace: seed allowlist from its custom domain
      // (or operator app host only) + allowlistRequired, so it is
      // never embeddable from any origin by default.
      if (widgetConfigRepo) {
        try {
          widgetConfigRepo.upsert(workspace.id, {
            companyName: workspace.name,
            allowedDomains: initialAllowedDomains(domain),
            allowlistRequired: true,
            widgetPaused: false,
          });
          invalidateWidgetAuthCache(workspace.id);
        } catch { /* seed must not fail workspace creation */ }
      }
      res.status(201).json({ workspace: serializeWorkspace(workspace) });
    } catch (err: any) {
      // Owned-workspace cap (security79): children count toward the
      // agency owner; an honest 400, not a 500.
      if (err instanceof ResourceLimitError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      createContextLogger(logger).error({ err }, 'Failed to create agency workspace');
      res.status(500).json({ error: 'Failed to create agency workspace' });
    }
  });

  // Switch the acting session to a related workspace (parent, child or
  // sibling). Security rules, all checked against the database:
  //  - the caller must personally belong to the target (owner/member).
  //    There is no role fallback: previously an agency admin who was
  //    not a member of the client workspace got a token claiming
  //    their agency role there, and a child-workspace admin switching
  //    to a parent they did not belong to kept admin on paper.
  //  - the minted role is exactly the caller's role in the target.
  //  - switching INTO a child still requires admin/owner in the
  //    current (agency) workspace; switching back to a parent or
  //    across to a sibling only requires membership there, so a
  //    viewer/support member is never trapped in a client workspace.
  router.post('/switch-workspace', async (req: Request, res: Response) => {
    try {
      const { subTenantId } = req.body || {};
      if (!subTenantId || typeof subTenantId !== 'string' || subTenantId.length > 128) {
        return res.status(400).json({ error: 'subTenantId is required' });
      }
      if (subTenantId === req.tenantId) {
        return res.status(400).json({ error: 'Already in this workspace' });
      }
      const sub = tenantRepo.findById(subTenantId);
      if (!sub) {
        return res.status(404).json({ error: 'Workspace not found' });
      }
      const current = tenantRepo.findById(req.tenantId!);
      const isChild = sub.parentTenantId === req.tenantId;
      const isParent = current?.parentTenantId === sub.id;
      const isSibling = !!current?.parentTenantId && sub.parentTenantId === current.parentTenantId;
      if (!isChild && !isParent && !isSibling) {
        return res.status(403).json({ error: 'Workspace does not belong to this agency' });
      }
      if (isChild) {
        const currentRole = await roleForUser(req.tenantId!, req.user!.sub);
        if (currentRole !== 'admin' && currentRole !== 'owner') {
          return res.status(403).json({ error: 'Admin access required' });
        }
      }
      const targetRole = await roleForUser(sub.id, req.user!.sub);
      if (!targetRole) {
        return res.status(403).json({ error: 'You are not a member of that workspace' });
      }
      const token = generateToken({
        sub: req.user!.sub,
        email: req.user!.email,
        name: req.user!.name,
        tenantId: sub.id,
        role: targetRole,
        tv: req.user!.tv ?? 0,
      }, jwtSecret);
      res.json({
        token,
        tenant: { id: sub.id, name: sub.name, slug: sub.slug, plan: sub.plan, subscriptionStatus: sub.subscriptionStatus },
        role: targetRole,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to switch agency workspace');
      res.status(500).json({ error: 'Failed to switch agency workspace' });
    }
  });

  // Update white-label branding / custom domain for the current workspace
  router.put('/branding', adminOnly, (req: Request, res: Response) => {
    try {
      const { customDomain, logoUrl, primaryColor, faviconUrl, companyName, hideBranding, customCss } = req.body || {};
      let domain: string | null | undefined;
      if (customDomain !== undefined) {
        if (customDomain === null || customDomain === '') {
          domain = null;
        } else if (typeof customDomain !== 'string' || !DOMAIN_RE.test(customDomain.trim())) {
          return res.status(400).json({ error: 'customDomain must be a valid domain name' });
        } else {
          domain = customDomain.trim().toLowerCase();
          const clash = tenantRepo.findByCustomDomain(domain);
          if (clash && clash.id !== req.tenantId) {
            return res.status(409).json({ error: 'customDomain is already in use' });
          }
        }
      }
      if (unverifiedDomainPlant(req, domain, tenantRepo.findById(req.tenantId!)?.customDomain)) {
        return rejectUnverifiedDomain(res);
      }
      const branding: Record<string, unknown> = {};
      // Branding is set by an agency admin for client workspaces and
      // rendered in dashboards/widgets: same URL/color rules as the
      // widget config, with length caps (previously unbounded strings).
      for (const [field, value] of [['logoUrl', logoUrl], ['faviconUrl', faviconUrl]] as const) {
        if (value !== undefined) {
          if (typeof value !== 'string' || value.length > 2048) {
            return res.status(400).json({ error: `${field} must be a string of at most 2048 characters` });
          }
          if (value.trim() && !isSafeImageUrl(value)) {
            return res.status(400).json({ error: `${field} must be an http(s) image URL or inline raster image` });
          }
          branding[field] = value.trim();
        }
      }
      if (primaryColor !== undefined) {
        if (!isHexColor(primaryColor)) {
          return res.status(400).json({ error: 'primaryColor must be a hex color like #3B82F6 or #38f' });
        }
        branding.primaryColor = (primaryColor as string).trim();
      }
      if (companyName !== undefined) {
        if (typeof companyName !== 'string' || !companyName.trim() || companyName.trim().length > 100) {
          return res.status(400).json({ error: 'companyName must be a non-empty string of at most 100 characters' });
        }
        branding.companyName = companyName.trim();
      }
      if (hideBranding !== undefined) {
        if (typeof hideBranding !== 'boolean') return res.status(400).json({ error: 'hideBranding must be a boolean' });
        branding.hideBranding = hideBranding;
      }
      if (customCss !== undefined) {
        if (typeof customCss !== 'string' || customCss.length > 5000) {
          return res.status(400).json({ error: 'customCss must be a string of at most 5000 characters' });
        }
        const cssError = customCssError('customCss', customCss);
        if (cssError) return res.status(400).json({ error: cssError });
        branding.customCss = customCss;
      }
      const updated = tenantRepo.updateBranding(req.tenantId!, {
        customDomain: domain,
        whiteLabelBranding: Object.keys(branding).length > 0 ? branding : undefined,
      });
      if (!updated) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      // A customDomain change is a domain-establishing event:
      // union-seed it (apex+www) so the widget works on the new
      // domain instead of 403ing while the preview stays green
      // (allowedDomains class fix). Clearing the domain removes
      // nothing from the allowlist — owner entries stay owner-owned.
      let allowedDomainsSeed: ReturnType<typeof unionSeedAllowedDomains> | null = null;
      if (widgetConfigRepo && domain) {
        try {
          allowedDomainsSeed = unionSeedAllowedDomains(widgetConfigRepo, req.tenantId!, domain);
        } catch { /* seeding is best-effort; owner editor can fix it */ }
      }
      res.json({
        tenant: serializeWorkspace(updated),
        whiteLabelBranding: updated.whiteLabelBranding || {},
        ...(allowedDomainsSeed ? {
          allowedDomains: allowedDomainsSeed.allowedDomains,
          websiteDomainAllowed: allowedDomainsSeed.websiteDomainAllowed,
        } : {}),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to update agency branding');
      res.status(500).json({ error: 'Failed to update agency branding' });
    }
  });

  return router;
}
