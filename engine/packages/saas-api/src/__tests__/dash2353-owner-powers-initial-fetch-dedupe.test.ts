import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ownerTenantsQuery } from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * dash2353 — OwnerPowers initial fetch duplicated the parent's.
 * OwnerAdminPanel already loads the unfiltered newest-100 list
 * (GET /owner/tenants?limit=100, a scan over every tenant) for its
 * charts before OwnerPowers mounts ({!loading && <OwnerPowers/>}).
 * Since dash2253 gave the pickers their own server search, the
 * picker's mount effect immediately re-issued the identical
 * unfiltered query — ownerTenantsQuery({}) IS '/tenants?limit=100'
 * — so every owner page load paid the full tenant scan twice and
 * the pickers sat in "Loading businesses…" for a list the page
 * already held. The parent now seeds the pickers with that same
 * unfiltered list (only when its fetch actually succeeded; never
 * the main list's filtered page, dash2253) and the mount fetch is
 * skipped. Typing a search, clearing it, or Retry after a failed
 * search still hit the server exactly as before.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (p: string) => readFileSync(join(FRONTEND, p), 'utf8');

describe('OwnerPowers initial picker fetch dedupe (dash2353)', () => {
  it('the picker mount query and the parent chart query are identical', () => {
    expect(ownerTenantsQuery({})).toBe('/tenants?limit=100');
    const panel = read('pages/admin/owner/OwnerAdminPanel.tsx');
    expect(panel).toContain("ownerFetch<{ tenants: TenantSummary[]; total: number }>('/tenants?limit=100')");
  });

  it('OwnerPowers seeds picker state from initialTenants and skips the mount fetch', () => {
    const src = read('pages/admin/owner/OwnerPowers.tsx');
    expect(src).toContain('initialTenants');
    // Seeded rows/total/known-names are the initial state, and the
    // picker does not start in its loading state when seeded.
    expect(src).toContain('useState<OwnerPickerTenant[]>(() => initialTenants?.tenants ?? [])');
    expect(src).toContain('useState(!initialTenants)');
    // The mount effect skips only the seeded unfiltered load; a
    // typed search (and clearing it afterwards) still fetches.
    expect(src).toContain('pickerSeededRef');
    expect(src).toContain('if (!term && pickerSeededRef.current) return;');
    expect(src).toContain('void loadPickerTenants(term)');
    // Failed-search honesty from dash2253 is untouched.
    expect(src).toContain('may be incomplete');
    expect(src).toContain('every business was searched');
  });

  it('parent seeds only the unfiltered chart list, only when it loaded', () => {
    const panel = read('pages/admin/owner/OwnerAdminPanel.tsx');
    expect(panel).toContain('initialTenants={chartOk ? { tenants: chartTenants, total: chartTotal } : null}');
    // Never the main list's filtered page (dash2253 guard).
    expect(panel).not.toContain('<OwnerPowers tenants=');
    expect(panel).not.toContain('initialTenants={tenants');
    // The chart total rides the same response as the chart rows.
    expect(panel).toContain('setChartTotal(typeof chartRes.value.total');
  });
});
