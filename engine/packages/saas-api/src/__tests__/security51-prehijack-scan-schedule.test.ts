import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, WebsiteScanRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security51 (supervisor round 2026-12-25 08:32, carry-over hunt:
 * support tickets / scanner schedule / admin notes-tags / agent-chat
 * takeover). The armed-schedule twin of security46 (ROI report) and
 * security48 (followup autoQueue) was still open in the website
 * scanner: POST /api/knowledge/scan and PUT /api/knowledge/scan/
 * schedule are adminOrOwner only (no verified-persistence guard), so
 * an unverified squatter with the full owner signup session can plant
 * a daily/weekly rescan of an attacker-controlled site. The claim
 * purge never touched website_scans, so after the mailbox owner
 * claims the account the 60s scheduler keeps re-crawling the
 * attacker's site and re-indexing its (mutable) content into the
 * claimed workspace's knowledge base — recurring KB poisoning plus
 * crawl/embedding cost, with no owner action. A queued/crawling
 * one-shot scan planted the same way also runs after the claim.
 * Fix: purge disarms scan schedules (manual + no next_scan_at) and
 * cancels queued/crawling scans for owned tenants; completed/manual
 * history and other tenants are untouched. Scan content already
 * indexed stays for owner review, like other planted content.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let scanRepo: WebsiteScanRepository;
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
  scanRepo = new WebsiteScanRepository(db);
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

describe('security51 pre-hijack scanner schedule plant', () => {
  it('claim purge disarms planted daily schedule + cancels queued scan; scheduler sees nothing due', async () => {
    const squatter = makeUser('victim-scan@company.com');
    const past = new Date(Date.now() - 60_000).toISOString();
    // Planted recurring rescan of an attacker site, already due.
    const recurring = scanRepo.create({
      tenantId: squatter.tenant.id, rootUrl: 'https://attacker.example/',
      crawlMode: 'update', schedule: 'daily', nextScanAt: past,
    });
    db.prepare("UPDATE website_scans SET status = 'completed' WHERE id = ?").run(recurring.id);
    // Planted one-shot scan still queued at claim time.
    const queued = scanRepo.create({
      tenantId: squatter.tenant.id, rootUrl: 'https://attacker.example/landing',
      crawlMode: 'discover', schedule: 'manual',
    });
    db.prepare("UPDATE website_scans SET status = 'queued' WHERE id = ?").run(queued.id);
    expect(scanRepo.listDueScans(new Date().toISOString()).map((s) => s.id)).toContain(recurring.id);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    const after = scanRepo.findById(recurring.id)!;
    expect(after.schedule).toBe('manual');
    expect(after.nextScanAt).toBeUndefined();
    expect(scanRepo.findById(queued.id)!.status).toBe('cancelled');
    expect(scanRepo.listDueScans(new Date().toISOString()).map((s) => s.id)).not.toContain(recurring.id);
    expect(result.scanSchedulesDisarmed).toBe(1);
    expect(result.queuedScansCancelled).toBe(1);
  }, 120_000);

  it('manual completed history and other tenants untouched', async () => {
    const squatter = makeUser('victim-scan2@company.com');
    const other = makeUser('other-scan@company.com');
    const past = new Date(Date.now() - 60_000).toISOString();
    const manual = scanRepo.create({
      tenantId: squatter.tenant.id, rootUrl: 'https://victim.example/',
      crawlMode: 'discover', schedule: 'manual',
    });
    db.prepare("UPDATE website_scans SET status = 'completed' WHERE id = ?").run(manual.id);
    const otherDaily = scanRepo.create({
      tenantId: other.tenant.id, rootUrl: 'https://other.example/',
      crawlMode: 'update', schedule: 'weekly', nextScanAt: past,
    });
    db.prepare("UPDATE website_scans SET status = 'completed' WHERE id = ?").run(otherDaily.id);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    expect(scanRepo.findById(manual.id)!.status).toBe('completed');
    const otherAfter = scanRepo.findById(otherDaily.id)!;
    expect(otherAfter.schedule).toBe('weekly');
    expect(otherAfter.nextScanAt).toBe(past);
    expect(result.scanSchedulesDisarmed).toBe(0);
    expect(result.queuedScansCancelled).toBe(0);
  }, 120_000);
});
