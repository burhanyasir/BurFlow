import { Router, Request, Response } from 'express';
import {
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  TenantRepository, UserRepository, SubscriptionRepository,
  TeamRole, Invitation, LeadRepository, ConversationRepository,
  SessionHandoffService,
} from '@conversation-engine/saas-core';
import { crmOf, applyCrmPatch } from '../services/lead-crm';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { requireJsonObject, validateRequiredString, validateRequiredEnum, validateEmail, validationError, validateUUID, LABEL_MAX } from '../middleware/validate';
import { getEmailService, tryConsumeInviteEmailGlobal } from '../services/email';
import { frontendBaseUrl } from '../services/frontend-url';
import { refuseIfOverPlanLimit } from '../utils/plan-enforcement';
import { verifyDestructiveConfirmation, DESTRUCTIVE_CONFIRMATION_ERROR } from '../utils/reauth';
import { reauthRateLimit, createRateLimit, loginEmailKey, hasEmailBody } from '../middleware/rate-limit';

// Ownership is never granted by invite or role edit — it only moves via
// POST /transfer, which also updates tenants.owner_id. Allowing an
// admin to invite/promote an 'owner' minted a second owner.
const VALID_TEAM_ROLES = ['admin', 'support_agent', 'viewer'];

// Invitation tokens are bearer credentials for joining the workspace,
// stored only as SHA-256 hashes. The invite is emailed to the invitee,
// and the create response also returns the raw token once to the
// admin/owner who minted it so they can share the accept link manually
// if the email does not land; list responses never echo tokens.
function publicInvitation(inv: Invitation) {
  const { token: _token, ...rest } = inv as Invitation & { token?: string };
  return rest;
}
const logger = createLogger('saas-api:team');

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export interface MemberRemovalCleanup {
  leadRepo: LeadRepository;
  conversationRepo: ConversationRepository;
  handoff?: SessionHandoffService;
}

export function createTeamRoutes(
  teamRepo: TeamMemberRepository,
  invitationRepo: InvitationRepository,
  activityRepo: ActivityRepository,
  tenantRepo: TenantRepository,
  userRepo: UserRepository,
  subRepo?: SubscriptionRepository,
  asyncDb?: AsyncSqlDatabase | null,
  cleanup?: MemberRemovalCleanup,
): Router {
  const router = Router();

  // Database role wins over the JWT claim: older tokens stamped every
  // team member as owner, and demotions must apply immediately.
  // Latency sup-2232: the role read rides the async pool when wired
  // (sync bridge froze the event loop for every other visitor);
  // exact sync fallback otherwise, no cache.
  const effectiveRole = async (req: Request): Promise<string> => {
    const tenantId = req.tenantId || req.user?.tenantId;
    if (req.user?.sub && tenantId) {
      // Fail closed like middleware/roles: an unverifiable role is not
      // the JWT-claimed owner/admin role.
      try {
        const role = asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
          ? await tenantRepo.roleForUserAsync(asyncDb, tenantId, req.user.sub)
          : tenantRepo.roleForUser(tenantId, req.user.sub);
        return role || 'viewer';
      } catch { return 'viewer'; }
    }
    return req.user?.role || '';
  };

  const ownerOnly = async (req: Request, res: Response, next: Function) => {
    if ((await effectiveRole(req)) !== 'owner') {
      return res.status(403).json({ error: 'Owner access required' });
    }
    next();
  };

  const adminOrOwner = async (req: Request, res: Response, next: Function) => {
    if (!['admin', 'owner'].includes(await effectiveRole(req))) {
      return res.status(403).json({ error: 'Admin or owner access required' });
    }
    next();
  };

  // Seats in use: the workspace owner (tenants.owner_id, usually no
  // team_members row) + member rows for anyone else + pending invites.
  // The advertised teamMembers limit is total seats, so a free plan
  // (1 seat) is owner-only. Pending invites count, otherwise minting
  // invites first and accepting later would bypass the cap; accept
  // re-checks because the plan may have downgraded since the invite.
  const seatsInUse = (tenantId: string, countPending: boolean): number => {
    const tenant = tenantRepo.findById(tenantId);
    const members = teamRepo.findByTenant(tenantId)
      .filter((m) => !tenant || m.userId !== tenant.ownerId).length;
    const pending = countPending
      ? invitationRepo.listByTenant(tenantId, 'pending')
        .filter((i) => new Date(i.expiresAt) > new Date()).length
      : 0;
    return (tenant ? 1 : 0) + members + pending;
  };

  // ── List Team Members ──

  router.get('/members', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const members = teamRepo.findByTenant(tenantId);
      res.json(members.map(m => ({
        id: m.id,
        userId: m.userId,
        email: m.email,
        name: m.name,
        role: m.role,
        joinedAt: m.joinedAt,
      })));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List members failed');
      res.status(500).json({ error: 'Failed to list team members' });
    }
  });

  // ── Invite Member ──

  // security43: inviting emails an arbitrary address, and the
  // pending-seat plan cap does not bound it — invite -> cancel ->
  // re-invite loops forever, and several workspaces can target the
  // same victim, burning sender-domain reputation and email quota.
  // Per-recipient bucket (across tenants, case-insensitive via
  // loginEmailKey) caps any one inbox at 5 invite emails/hour;
  // per-tenant bucket caps one workspace's total invite volume.
  // Mounted after adminOrOwner so only admins consume the budgets.
  // security74 adds the missing aggregate bound: a global
  // invite-email ceiling claimed at send time (services/email),
  // since mintable workspaces each bring a fresh tenant bucket.
  const inviteRecipientLimit = createRateLimit({
    windowMs: 3600000,
    max: 5,
    keyFn: loginEmailKey('team-invite'),
    skip: (req: Request) => !hasEmailBody(req),
    message: 'Too many invitations to this email address. Please try again later.',
  });
  const inviteTenantLimit = createRateLimit({
    windowMs: 3600000,
    max: 30,
    keyFn: (req: Request) => `team-invite-tenant:${req.tenantId || req.user?.tenantId || req.ip || 'unknown'}`,
    message: 'Too many invitations from this workspace. Please try again later.',
  });

  router.post('/invite', requireJsonObject, adminOrOwner, inviteRecipientLimit, inviteTenantLimit, async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const { role } = req.body;
      // Normalize like user emails: A@x.com and a@x.com are one invitee,
      // not two pending invitations.
      const email = typeof req.body.email === 'string'
        ? req.body.email.trim().toLowerCase()
        : req.body.email;

      const errors: any[] = [];
      const emailErr = validateEmail(email, 'email');
      if (emailErr) errors.push(emailErr);
      const roleErr = validateRequiredEnum(role, 'role', VALID_TEAM_ROLES);
      if (roleErr) errors.push(roleErr);
      if (errors.length > 0) return validationError(res, errors);

      // Invite by email — the invitee does NOT need an existing account. If they
      // already have one (or sign up later), they accept via the invite token.
      const existingUser = userRepo.findByEmail(email);

      const existingMember = existingUser ? teamRepo.findByTenantAndUser(tenantId, existingUser.id) : undefined;
      if (existingMember) return res.status(409).json({ error: 'User is already a team member' });

      const existingInvite = invitationRepo.listByTenant(tenantId, 'pending')
        .find(i => i.email.trim().toLowerCase() === email);
      if (existingInvite && new Date(existingInvite.expiresAt) > new Date()) {
        return res.status(409).json({ error: 'Invitation already pending for this user' });
      }
      // An expired pending invite is dead (accept rejects it, seats do
      // not count it) — it must not block re-inviting forever. Cancel
      // the corpse so list views stop showing it as pending.
      if (existingInvite) invitationRepo.cancel(existingInvite.id, tenantId);

      if (refuseIfOverPlanLimit(res, subRepo, tenantId, 'teamMembers', () => seatsInUse(tenantId, true))) return;

      const token = require('crypto').randomBytes(32).toString('hex');
      // Single-use, email-bound, 48-hour expiry (design p20): a leaked
      // invite link is a short-lived credential, not a week-long one.
      const expiresAt = new Date(Date.now() + 48 * 3600000).toISOString();

      const invitation = invitationRepo.create(
        tenantId, email, role as TeamRole,
        req.user!.sub, req.user!.name,
        token, expiresAt,
      );

      activityRepo.record(
        tenantId, req.user!.sub, req.user!.name,
        'invite_member', 'invitation', invitation.id,
        { email, role },
      );

      // Email the invitee their accept link. Delivery failure is reported
      // honestly as emailSent:false — the invitation still exists and the
      // admin can share the link from this response instead.
      const acceptUrl = `${frontendBaseUrl()}/invite/${encodeURIComponent(token)}`;
      const tenant = tenantRepo.findById(tenantId);
      const workspaceName = tenant?.name || 'a BurFlow workspace';
      // security74: global invite-email ceiling, claimed only now
      // that a real send is about to happen (junk/409/plan-refused
      // invites above consumed nothing). Past the ceiling the
      // invitation stands and the token is still returned once —
      // emailSent:false, admin shares the link manually — only the
      // email stops, so a flood cannot burn provider quota while a
      // legit admin is never locked out of inviting.
      const emailSent = !tryConsumeInviteEmailGlobal() ? false : await getEmailService().send({
        to: email,
        subject: `You have been invited to ${workspaceName} on BurFlow`,
        text: `${req.user!.name} invited you to join ${workspaceName} on BurFlow as ${role}.\n\nAccept the invitation:\n\n${acceptUrl}\n\nSign in (or sign up) with this email address and verify it first, then open the link. It works once and expires in 48 hours.\n\nIf you were not expecting this, you can ignore this email.`,
        html: `<p>${escapeHtml(req.user!.name)} invited you to join <strong>${escapeHtml(workspaceName)}</strong> on BurFlow as ${escapeHtml(String(role))}.</p><p><a href="${acceptUrl}">Accept invitation</a></p><p>Sign in (or sign up) with this email address and verify it first, then open the link. It works once and expires in 48 hours.</p><p>If you were not expecting this, you can ignore this email.</p>`,
      }).catch((err: any) => {
        createContextLogger(logger).error({ err, to: email }, 'Invitation email failed');
        return false;
      });
      if (!emailSent) {
        createContextLogger(logger).error({ to: email, tenantId }, 'Invitation email was not delivered; admin must share the link');
      }

      // invitation.token is the stored hash — return the raw token once.
      res.status(201).json({ ...invitation, token, emailSent });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Invite member failed');
      res.status(500).json({ error: 'Failed to invite member' });
    }
  });

  // ── List Invitations ──

  router.get('/invitations', adminOrOwner, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const status = req.query.status as string | undefined;
      const invitations = invitationRepo.listByTenant(tenantId, status);
      res.json(invitations.map(publicInvitation));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List invitations failed');
      res.status(500).json({ error: 'Failed to list invitations' });
    }
  });

  // ── Cancel Invitation ──

  router.delete('/invitations/:id', ownerOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });

      const tenantId = req.tenantId!;
      const cancelled = invitationRepo.cancel(req.params.id, tenantId);
      if (!cancelled) return res.status(404).json({ error: 'Invitation not found' });

      activityRepo.record(
        tenantId, req.user!.sub, req.user!.name,
        'cancel_invitation', 'invitation', req.params.id,
      );

      res.json({ success: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Cancel invitation failed');
      res.status(500).json({ error: 'Failed to cancel invitation' });
    }
  });

  // ── Accept Invitation (public) ──

  const acceptInvitation = (req: Request, res: Response) => {
    try {
      const invitation = invitationRepo.findByToken(req.params.token);
      if (!invitation) return res.status(404).json({ error: 'Invitation not found' });
      if (invitation.status !== 'pending') return res.status(400).json({ error: 'Invitation is no longer valid' });
      if (new Date(invitation.expiresAt) < new Date()) return res.status(400).json({ error: 'Invitation has expired' });

      const user = userRepo.findByEmail(invitation.email);
      if (!user) return res.status(404).json({ error: 'User not found' });
      // The signed-in user must be the invitee. Possessing the token is
      // not enough to enrol somebody else (or to enrol yourself under
      // an invitation addressed to another person).
      if (!req.user?.sub || req.user.sub !== user.id) {
        return res.status(403).json({ error: 'This invitation was issued to a different account' });
      }
      // Pre-hijack guard: an unverified account may have been registered
      // by someone else squatting the invitee's email. Only a mailbox the
      // account holder has proven they control may accept.
      if (!user.emailVerified) {
        return res.status(403).json({
          error: 'Verify your email address before accepting this invitation. Check your inbox for the verification link, then open the invite link again.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
      if (teamRepo.findByTenantAndUser(invitation.tenantId, user.id)) {
        return res.status(409).json({ error: 'User is already a team member' });
      }
      // Plan may have downgraded after the invite was minted; accepting
      // must not seat someone beyond the entitled plan's limit.
      if (refuseIfOverPlanLimit(res, subRepo, invitation.tenantId, 'teamMembers', () => seatsInUse(invitation.tenantId, false))) return;

      const member = teamRepo.add(
        invitation.tenantId, user.id, user.email, user.name,
        invitation.role, invitation.invitedBy,
      );

      invitationRepo.accept(invitation.id, invitation.tenantId);

      activityRepo.record(
        invitation.tenantId, user.id, user.name,
        'accept_invitation', 'team_member', member.id,
        { invitationId: invitation.id },
      );

      res.json({ success: true, member });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Accept invitation failed');
      res.status(500).json({ error: 'Failed to accept invitation' });
    }
  };
  // POST only (security20): accept mutates membership, so it must not
  // ride a safe method — GET accept was replayable by prefetchers, log
  // readers and link scanners carrying the invitee's Authorization
  // header. The frontend accept page only ever POSTs.
  router.post('/invitations/accept/:token', acceptInvitation);

  // ── Remove Member ──

  router.delete('/members/:id', ownerOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });

      const tenantId = req.tenantId!;
      const member = teamRepo.findById(req.params.id, tenantId); // security114: scoped read
      if (!member || member.tenantId !== tenantId) return res.status(404).json({ error: 'Member not found' });

      if (member.userId === req.user!.sub) {
        return res.status(400).json({ error: 'Cannot remove yourself. Transfer ownership first.' });
      }
      const tenant = tenantRepo.findById(tenantId);
      if (tenant && member.userId === tenant.ownerId) {
        return res.status(400).json({ error: 'Cannot remove the workspace owner. Transfer ownership first.' });
      }

      teamRepo.remove(req.params.id, tenantId);

      // Removal revokes access on the next request (role is re-read
      // from the database per request, so the member's JWT stops
      // working for this workspace immediately). Their work must not
      // stay assigned to a ghost: chats return to the unassigned
      // queue (live takeovers hand back to the AI) and leads are
      // unassigned for the owner to reassign. Bounded scans, same
      // ceilings as the dashboard list routes.
      let unassignedChats = 0;
      let unassignedLeads = 0;
      if (cleanup) {
        for (let page = 1; page <= 25; page += 1) {
          const { conversations, total } = cleanup.conversationRepo
            .listByTenant(tenantId, page, 200, undefined, undefined, { includeLastMessage: false });
          for (const conv of conversations) {
            if (conv.assignedAgentId !== member.userId) continue;
            if (conv.sessionState === 'human_takeover') {
              cleanup.handoff?.releaseTakeover(tenantId, conv.sessionId);
            }
            cleanup.conversationRepo.updateSessionMeta(
              conv.id, { assignedAgentId: null }, tenantId);
            unassignedChats += 1;
          }
          if (!conversations.length || page * 200 >= total) break;
        }
        for (let page = 1; page <= 50; page += 1) {
          const { leads, total } = cleanup.leadRepo
            .searchLeads(tenantId, { page, limit: 1000, maxLimit: 1000 });
          for (const lead of leads) {
            if (crmOf(lead).assignedToUserId !== member.userId) continue;
            cleanup.leadRepo.updateLead(lead.id, tenantId, {
              metadata: applyCrmPatch(lead, { assignedToUserId: null },
                'system:member-removed'),
            });
            unassignedLeads += 1;
          }
          if (!leads.length || page * 1000 >= total) break;
        }
      }

      activityRepo.record(
        tenantId, req.user!.sub, req.user!.name,
        'remove_member', 'team_member', req.params.id,
        {
          removedUserId: member.userId, removedEmail: member.email,
          unassignedChats, unassignedLeads,
        },
      );

      res.json({ success: true, unassigned: { chats: unassignedChats, leads: unassignedLeads } });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Remove member failed');
      res.status(500).json({ error: 'Failed to remove member' });
    }
  });

  // ── Update Member Role ──

  router.put('/members/:id/role', requireJsonObject, ownerOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });

      const tenantId = req.tenantId!;
      const { role } = req.body;

      const roleErr = validateRequiredEnum(role, 'role', VALID_TEAM_ROLES);
      if (roleErr) return validationError(res, [roleErr]);

      const member = teamRepo.findById(req.params.id, tenantId); // security114: scoped read
      if (!member || member.tenantId !== tenantId) return res.status(404).json({ error: 'Member not found' });

      const tenant = tenantRepo.findById(tenantId);
      if (tenant && member.userId === tenant.ownerId) {
        return res.status(400).json({ error: 'Cannot change the workspace owner role. Transfer ownership first.' });
      }

      const updated = teamRepo.updateRole(req.params.id, role as TeamRole, tenantId);

      activityRepo.record(
        tenantId, req.user!.sub, req.user!.name,
        'update_member_role', 'team_member', req.params.id,
        { fromRole: member.role, toRole: role },
      );

      res.json(updated);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Update role failed');
      res.status(500).json({ error: 'Failed to update member role' });
    }
  });

  // ── Transfer Ownership ──

  router.post('/transfer', requireJsonObject, ownerOnly, reauthRateLimit, async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const { userId } = req.body;

      // Ownership transfer is irreversible in effect: re-authenticate
      // so a stolen owner JWT cannot hand the workspace to a member
      // account the attacker controls.
      const owner = userRepo.findById(req.user!.sub);
      if (!owner || !(await verifyDestructiveConfirmation(owner, req.body))) {
        return res.status(400).json({ error: DESTRUCTIVE_CONFIRMATION_ERROR });
      }

      const targetMember = teamRepo.findByTenantAndUser(tenantId, userId);
      if (!targetMember) return res.status(404).json({ error: 'Target user is not a member of this tenant' });

      const tenant = tenantRepo.findById(tenantId);

      const updated = teamRepo.transferOwnership(tenantId, userId, targetMember.email, targetMember.name);

      activityRepo.record(
        tenantId, req.user!.sub, req.user!.name,
        'transfer_ownership', 'tenant', tenantId,
        { previousOwnerId: req.user!.sub, newOwnerId: userId },
      );

      res.json({ success: true, member: updated });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Transfer ownership failed');
      res.status(500).json({ error: 'Failed to transfer ownership' });
    }
  });

  // ── Activity History ──

  // Activity is the workspace audit trail (invites, removals, role
  // changes, member emails) — admin/owner only, like /api/audit.
  router.get('/activity', adminOrOwner, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const page = Math.max(1, parseInt(req.query.page as string || '1', 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string || '20', 10) || 20));
      const result = activityRepo.listByTenant(tenantId, page, limit);
      res.json(result);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Activity history failed');
      res.status(500).json({ error: 'Failed to fetch activity history' });
    }
  });

  return router;
}

/**
 * Invitation accept mounted with authentication only (no tenant guard):
 * an invitee who owns no workspace yet has no tenant claim the guard
 * could verify, so mounting accept behind the guard made team-only
 * invitations unusable. Identity is still enforced in the handler —
 * the signed-in account must be the invited email's account.
 */
export function createInvitationAcceptRoutes(
  teamRepo: TeamMemberRepository,
  invitationRepo: InvitationRepository,
  activityRepo: ActivityRepository,
  tenantRepo: TenantRepository,
  userRepo: UserRepository,
  subRepo?: SubscriptionRepository,
  asyncDb?: AsyncSqlDatabase | null,
  cleanup?: MemberRemovalCleanup,
): Router {
  const full = createTeamRoutes(teamRepo, invitationRepo, activityRepo, tenantRepo, userRepo, subRepo, asyncDb, cleanup);
  const router = Router();
  router.use((req: Request, res: Response, next: Function) => {
    if (/^\/invitations\/accept\/[^/]+$/.test(req.path)
      && req.method === 'POST') {
      return (full as any)(req, res, next);
    }
    return next();
  });
  return router;
}
