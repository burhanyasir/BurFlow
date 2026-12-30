import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createFixedWindowLimiter,
  validatePipelineSignup,
  validatePipelineLogin,
  PIPELINE_AUTH_LIMITS,
} from '../auth-hardening';

// security151 (hunt 0953, 2026-12-30): the pipeline-orchestrator ships a
// second, unhardened copy of the account auth surface
// (POST /api/auth/signup|login on :3456, published by docker-compose).
// Unlike saas-api it had NO rate limiting (credential stuffing / account
// creation unbounded), NO email/password/name validation (1-char
// passwords, non-string fields 500ing in findByEmail), login ignored
// REQUIRE_EMAIL_VERIFICATION, unknown-email logins skipped the bcrypt
// compare (timing enumeration), and a team-only member's login minted a
// JWT claiming role 'owner' with no tenant. The fix mirrors the saas-api
// limits/policy in a unit-testable module and wires it into server.ts.
describe('security151 pipeline auth hardening', () => {
  it('mirrors the saas-api auth budgets', () => {
    expect(PIPELINE_AUTH_LIMITS.loginIpEmail).toEqual({ windowMs: 900000, max: 20 });
    expect(PIPELINE_AUTH_LIMITS.loginEmail).toEqual({ windowMs: 900000, max: 50 });
    expect(PIPELINE_AUTH_LIMITS.signupIp).toEqual({ windowMs: 900000, max: 10 });
    expect(PIPELINE_AUTH_LIMITS.signupGlobal).toEqual({ windowMs: 900000, max: 120 });
  });

  it('fixed-window limiter caps, reports retry-after, and resets', () => {
    let clock = 1_000_000;
    const limiter = createFixedWindowLimiter({ windowMs: 900000, max: 3, now: () => clock });
    expect(limiter.consume('a').ok).toBe(true);
    expect(limiter.consume('a').ok).toBe(true);
    expect(limiter.consume('a').ok).toBe(true);
    const denied = limiter.consume('a');
    expect(denied.ok).toBe(false);
    expect(denied.retryAfterSeconds).toBeGreaterThan(0);
    // A different key keeps its own budget.
    expect(limiter.consume('b').ok).toBe(true);
    clock += 900001;
    expect(limiter.consume('a').ok).toBe(true);
  });

  it('signup validation enforces email, name and password policy', () => {
    const good = { email: 'a@b.com', password: 'long-enough', name: 'A' };
    expect(validatePipelineSignup(good)).toEqual([]);
    expect(validatePipelineSignup({ ...good, password: 'x' }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, password: 'y'.repeat(129) }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, email: 'not-an-email' }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, email: 42 }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, name: '' }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, name: 'n'.repeat(101) }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup({ ...good, companyName: 'c'.repeat(101) }).length).toBeGreaterThan(0);
    expect(validatePipelineSignup(null).length).toBeGreaterThan(0);
  });

  it('login validation rejects non-string / malformed fields', () => {
    expect(validatePipelineLogin({ email: 'a@b.com', password: 'x' })).toEqual([]);
    expect(validatePipelineLogin({ email: 'nope', password: 'x' }).length).toBeGreaterThan(0);
    expect(validatePipelineLogin({ email: 'a@b.com', password: 123 }).length).toBeGreaterThan(0);
    expect(validatePipelineLogin({}).length).toBeGreaterThan(0);
  });

  it('server.ts wires the limiters, verification gate and DB role', () => {
    const src = readFileSync(join(__dirname, '..', 'server.ts'), 'utf8');
    // Rate limiting on both auth routes.
    expect(src).toContain('pipelineLoginIpEmailLimiter');
    expect(src).toContain('pipelineLoginEmailLimiter');
    expect(src).toContain('pipelineSignupIpLimiter');
    expect(src).toContain('pipelineSignupGlobalLimiter');
    // Validation + verification enforcement + timing-equalised compare.
    expect(src).toContain('validatePipelineSignup');
    expect(src).toContain('validatePipelineLogin');
    expect(src).toContain('REQUIRE_EMAIL_VERIFICATION');
    expect(src).toContain('DUMMY_PASSWORD_HASH');
    // Login role comes from the database, never a hardcoded 'owner'.
    const loginBlock = src.slice(src.indexOf("app.post('/api/auth/login'"));
    expect(loginBlock).toContain('roleForUser');
    expect(loginBlock).not.toContain("role: 'owner'");
  });
});
