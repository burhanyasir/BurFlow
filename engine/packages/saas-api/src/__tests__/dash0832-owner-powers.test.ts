import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import {
  canExportDashboardData,
  canRemoveTeamMember,
  exportResultMessage,
} from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * Team 2 button-by-button owner-powers audit (2026-12-22 08:32 PKT).
 * Gaps reproduced here:
 * 1. Leads + conversations bulk export exist server-side (admin/owner,
 *    truncation headers) but no dashboard button could reach them.
 * 2. Settings -> Team showed "Remove" to admins (and on the owner's own
 *    row) while DELETE /team/members/:id is owner-only and refuses
 *    self/owner removal — a dead button for everyone except the owner
 *    removing someone else.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

describe('owner export powers', () => {
  it('export is admin/owner only, matching the server gate', () => {
    expect(canExportDashboardData('owner')).toBe(true);
    expect(canExportDashboardData('admin')).toBe(true);
    expect(canExportDashboardData('support_agent')).toBe(false);
    expect(canExportDashboardData('viewer')).toBe(false);
    expect(canExportDashboardData(undefined)).toBe(false);
    expect(canExportDashboardData(null)).toBe(false);
  });

  it('truncated exports are reported honestly, never as complete', () => {
    expect(exportResultMessage('leads', { total: '12000', returned: '10000', truncated: 'true' }))
      .toContain('10000 of 12000');
    expect(exportResultMessage('conversations', { total: '5', returned: '5', truncated: 'false' }))
      .toContain('5');
    expect(exportResultMessage('leads', {})).toContain('downloaded');
  });

  it('leads page wires an authenticated export button to the real route', () => {
    const page = read('pages/admin/leads/LeadInboxPage.tsx');
    expect(read('lib/owner-export.ts')).toContain('/api/leads/export?format=csv');
    expect(page).toContain('downloadDashboardExport');
    expect(page).toContain('canExportDashboardData');
    expect(page).toContain('Export');
  });

  it('conversations page wires an authenticated export button to the real route', () => {
    const page = read('pages/admin/conversations/ConversationDashboard.tsx');
    expect(read('lib/owner-export.ts')).toContain('/api/conversations/export');
    expect(page).toContain('downloadDashboardExport');
    expect(page).toContain('canExportDashboardData');
    expect(page).toContain('Export');
  });
});

describe('team remove power', () => {
  const base = { actorId: 'owner-1', memberUserId: 'member-2', memberRole: 'admin' };

  it('only the workspace owner can remove, and never self or the owner row', () => {
    expect(canRemoveTeamMember({ ...base, actorRole: 'owner' })).toBe(true);
    expect(canRemoveTeamMember({ ...base, actorRole: 'admin' })).toBe(false);
    expect(canRemoveTeamMember({ ...base, actorRole: 'support_agent' })).toBe(false);
    expect(canRemoveTeamMember({ ...base, actorRole: 'owner', memberUserId: 'owner-1' })).toBe(false);
    expect(canRemoveTeamMember({ ...base, actorRole: 'owner', memberRole: 'owner' })).toBe(false);
    expect(canRemoveTeamMember({ ...base, actorRole: undefined })).toBe(false);
  });

  it('settings team section gates the Remove button with the same rule', () => {
    const page = read('pages/admin/settings/SettingsPage.tsx');
    expect(page).toContain('canRemoveTeamMember');
  });
});
