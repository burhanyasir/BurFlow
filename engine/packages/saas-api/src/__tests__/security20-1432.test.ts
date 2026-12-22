import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, TeamMemberRepository,
  InvitationRepository, ActivityRepository, generateToken, hashToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { createInvitationAcceptRoutes } from '../routes/team';

// Security20: stored token hashes must not work as bearer tokens.
// Verification/reset/invitation tokens are hashed at rest, but the
// legacy-plaintext lookup fallback accepted the stored hash itself —
// a database leak handed out live verify/reset/join links, defeating
// the hashing. Legacy plaintext rows are long expired (hashing landed
// 2026-12-09 for verify/reset with 24h/1h TTLs; invitations integrated
// 2026-12-17 with a 7-day TTL), so the fallback only served the hash.
// Also: invitation accept was reachable via GET (state-changing safe
// method); the frontend only ever POSTs.

const TEST_DB = join(__dirname, '__test_security20__.db');
const JWT_SECRET = 'security20-test-jwt-secret';

let db: any;
let app: express.Express;
let userRepo: UserRepository;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let tenantId = '';
let ownerId = '';
let inviteeId = '';
let inviteeToken = '';

async function request(method: string, path: string, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = null; }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      r.write('{}');
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);

  const owner = userRepo.create({ email: 's20-owner@test.com', password: 'password123', name: 'Owner' });
  ownerId = owner.id;
  tenantId = tenantRepo.create({ name: 'S20 Co', ownerId: owner.id }).id;

  const invitee = userRepo.create({ email: 's20-invitee@test.com', password: 'password123', name: 'Invitee' });
  inviteeId = invitee.id;
  userRepo.update(invitee.id, { emailVerified: true } as any);
  inviteeToken = generateToken(
    { sub: invitee.id, email: invitee.email, name: invitee.name } as any, JWT_SECRET,
  );

  const a = express();
  a.use(express.json());
  a.use('/api/team', authMiddleware(JWT_SECRET),
    createInvitationAcceptRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo));
  app = a;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('stored hashes are not bearer tokens (security20)', () => {
  it('verification and reset lookups reject the stored hash, accept the raw token', () => {
    const rawVerify = 's20-raw-verification-token';
    const rawReset = 's20-raw-reset-token';
    userRepo.update(inviteeId, {
      verificationToken: rawVerify,
      verificationTokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
      resetToken: rawReset,
      resetTokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
    } as any);
    // What a database leak exposes:
    expect(userRepo.findByVerificationToken(hashToken(rawVerify))).toBeNull();
    expect(userRepo.findByResetToken(hashToken(rawReset))).toBeNull();
    // The emailed raw tokens still work.
    expect(userRepo.findByVerificationToken(rawVerify)?.id).toBe(inviteeId);
    expect(userRepo.findByResetToken(rawReset)?.id).toBe(inviteeId);
  });

  it('invitation lookup rejects the stored hash, accept via GET does not enrol, POST with raw token does', async () => {
    const rawInvite = 'a'.repeat(64);
    const invitation = invitationRepo.create(
      tenantId, 's20-invitee@test.com', 'viewer', ownerId, 'Owner',
      rawInvite, new Date(Date.now() + 7 * 86400000).toISOString(),
    );
    const storedHash = invitation.token;
    expect(storedHash).toBe(hashToken(rawInvite));
    expect(invitationRepo.findByToken(storedHash)).toBeNull();
    expect(invitationRepo.findByToken(rawInvite)?.id).toBe(invitation.id);

    // Hash presented to the accept endpoint: not found, no enrolment.
    const hashAttempt = await request('POST', `/api/team/invitations/accept/${storedHash}`, inviteeToken);
    expect(hashAttempt.status).toBe(404);
    expect(teamRepo.findByTenantAndUser(tenantId, inviteeId)).toBeNull();

    // GET is a safe method: it must not accept (prefetch/log replay).
    const getAttempt = await request('GET', `/api/team/invitations/accept/${rawInvite}`, inviteeToken);
    expect(getAttempt.status).not.toBe(200);
    expect(teamRepo.findByTenantAndUser(tenantId, inviteeId)).toBeNull();
    expect(invitationRepo.findById(invitation.id)?.status).toBe('pending');

    // The real flow (frontend POSTs the raw token) still works.
    const accepted = await request('POST', `/api/team/invitations/accept/${rawInvite}`, inviteeToken);
    expect(accepted.status).toBe(200);
    expect(teamRepo.findByTenantAndUser(tenantId, inviteeId)?.role).toBe('viewer');
  });
});
