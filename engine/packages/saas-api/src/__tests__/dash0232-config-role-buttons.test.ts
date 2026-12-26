import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import { canManageWorkspaceConfig } from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * Team 2 button-by-button owner-powers audit (2026-12-26 02:32 PKT).
 * Gap reproduced here: /dashboard/knowledge and /dashboard/data-sources
 * are open to every workspace role (ProtectedRoute only, not in
 * ADMIN_ONLY_PATHS), but every power on them is adminOrOwner server-side
 * (knowledge documents/monitoring/unanswered reads, delete/retry, scan +
 * schedule, gap convert, tester; data-source create/test/sync/delete).
 * A viewer/support_agent therefore got dead buttons that always 403 —
 * and on Knowledge, three "could not be loaded" error panels with Retry
 * buttons that could never succeed, misreading a role limit as an outage.
 * The pages must mirror the server gate: no dead buttons, and an honest
 * who-can note instead of fake loading failures.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

describe('workspace config power gate', () => {
  it('mirrors adminOrOwner exactly: owner/admin only', () => {
    expect(canManageWorkspaceConfig('owner')).toBe(true);
    expect(canManageWorkspaceConfig('admin')).toBe(true);
    expect(canManageWorkspaceConfig('support_agent')).toBe(false);
    expect(canManageWorkspaceConfig('viewer')).toBe(false);
    expect(canManageWorkspaceConfig(undefined)).toBe(false);
    expect(canManageWorkspaceConfig(null)).toBe(false);
    expect(canManageWorkspaceConfig('')).toBe(false);
  });

  it('knowledge page gates its powers and explains instead of fake errors', () => {
    const page = read('pages/admin/knowledge/KnowledgeDashboard.tsx');
    expect(page).toContain('canManageWorkspaceConfig');
    expect(page).toContain('useAuth');
    // Non-admins get a who-can panel, not Retry buttons that always 403.
    expect(page).toContain('owners and admins');
    // The scan modal must not auto-open for a role the scan route rejects.
    expect(page).toMatch(/scanUrlParam && canManage/);
  });

  it('data-sources page hides connect/test/sync/disconnect from non-admins', () => {
    const page = read('pages/admin/data-sources/DataSourcesPage.tsx');
    expect(page).toContain('canManageWorkspaceConfig');
    expect(page).toContain('useAuth');
    expect(page).toContain('owners and admins');
    // List stays readable (GET /data-sources has no role gate), so the
    // page must not be locked wholesale — only the powers are gated.
    expect(page).toContain("apiClient.get<{ dataSources: DataSource[]; total: number }>('/data-sources')");
  });
});
