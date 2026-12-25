import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { KbJobQueue } from '../workers/kb-job-queue';

/**
 * Security57 (supervisor round 2026-12-25 18:32, armed-surface list
 * final re-verify). The remaining armed queue was kb_jobs: signup
 * enqueues a crawl of the supplied websiteUrl (auth.ts) and the
 * admin document-retry route (adminOnly, no verified-persistence
 * guard) enqueues more, so an unverified squatter can plant a
 * pending/running crawl of an attacker-controlled site. The claim
 * purge disarmed scanner schedules (security51) but never touched
 * kb_jobs, so after the mailbox owner claims the account the KB
 * worker still claims the planted job (pending, or pending again
 * after a retry backoff / stale-lease reclaim) and indexes the
 * attacker's mutable content into the claimed workspace's knowledge
 * base, plus crawl/embedding cost, with no owner action. A running
 * planted job also kept its attempt fence, so its knowledge writes
 * still landed after the claim.
 * Fix: purge cancels pending/running kb_jobs for owned tenants
 * (status 'failed' + claim note, next_retry_at cleared — the queue's
 * own terminal state, so retention cleanup and stats keep working;
 * the fence check then blocks the running attempt's writes).
 * Completed/failed history and other tenants are untouched; a legit
 * unverified user re-enqueues in one click. Already-indexed content
 * stays for owner review, like other planted content.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let queue: KbJobQueue;
let deps: PrehijackPurgeDeps;

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant };
}

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  queue = new KbJobQueue(db);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;
}, 120_000);

describe('security57 pre-hijack kb crawl job plant', () => {
  it('claim purge cancels planted pending + running jobs; worker claims nothing, fence dead', async () => {
    const squatter = makeUser('victim-kb@company.com');
    // Planted at signup, still pending at claim time.
    const pending = queue.enqueueCrawl({
      tenantId: squatter.tenant.id, websiteUrl: 'https://attacker.example/',
    });
    // Planted retry already running at claim time.
    const running = queue.enqueueCrawl({
      tenantId: squatter.tenant.id, websiteUrl: 'https://attacker.example/landing',
    });
    const startedAt = new Date().toISOString();
    db.prepare("UPDATE kb_jobs SET status = 'running', started_at = ? WHERE id = ?")
      .run(startedAt, running.id);
    // Planted job waiting out a retry backoff (pending + next_retry_at).
    const retrying = queue.enqueueCrawl({
      tenantId: squatter.tenant.id, websiteUrl: 'https://attacker.example/pricing',
    });
    db.prepare("UPDATE kb_jobs SET next_retry_at = ?, retry_count = 1 WHERE id = ?")
      .run(new Date(Date.now() + 60_000).toISOString(), retrying.id);
    expect(queue.isCurrentAttempt(running.id, { startedAt, retryCount: 0 })).toBe(true);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    for (const job of [pending, running, retrying]) {
      const after = queue.getById(job.id)!;
      expect(after.status).toBe('failed');
      expect(after.nextRetryAt).toBeNull();
      expect(after.errorMessage).toMatch(/claimed by its mailbox owner/);
    }
    expect(queue.isCurrentAttempt(running.id, { startedAt, retryCount: 0 })).toBe(false);
    expect(result.kbJobsCancelled).toBe(3);
  }, 120_000);

  it('completed/failed history and other tenants untouched', async () => {
    const squatter = makeUser('victim-kb2@company.com');
    const other = makeUser('other-kb@company.com');
    const done = queue.enqueueCrawl({
      tenantId: squatter.tenant.id, websiteUrl: 'https://victim.example/',
    });
    db.prepare("UPDATE kb_jobs SET status = 'completed', completed_at = ? WHERE id = ?")
      .run(new Date().toISOString(), done.id);
    const failed = queue.enqueueCrawl({
      tenantId: squatter.tenant.id, websiteUrl: 'https://victim.example/old',
    });
    db.prepare("UPDATE kb_jobs SET status = 'failed', error_message = 'boom' WHERE id = ?")
      .run(failed.id);
    const otherPending = queue.enqueueCrawl({
      tenantId: other.tenant.id, websiteUrl: 'https://other.example/',
    });

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    expect(queue.getById(done.id)!.status).toBe('completed');
    const failedAfter = queue.getById(failed.id)!;
    expect(failedAfter.status).toBe('failed');
    expect(failedAfter.errorMessage).toBe('boom');
    expect(queue.getById(otherPending.id)!.status).toBe('pending');
    expect(result.kbJobsCancelled).toBe(0);
  }, 120_000);
});
