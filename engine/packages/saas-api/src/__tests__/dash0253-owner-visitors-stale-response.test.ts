import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * dash0253 — OwnerPowers "See any business's visitors" had no
 * stale-response guard. Every sibling loader in the owner surface
 * carries a sequence ref (picker search in this same file,
 * OwnerAdminPanel tenants, AdminManualBilling, SignupDashboard),
 * but loadVisitors applied whatever response landed last. Pick a
 * big/slow business A, then business B: B renders, then A's late
 * summary overwrites it — the panel shows A's visits, pages,
 * add-to-cart and bought under a select that says B, the exact
 * cross-business misattribution the per-type gates exist to
 * prevent. Clearing the select while a load is in flight likewise
 * resurrects that business's visitors under "Choose a business…",
 * a stale failure replaces the current business's panel with an
 * error, and a stale finally clears the current load's spinner.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (p: string) => readFileSync(join(FRONTEND, p), 'utf8');

describe('OwnerPowers visitor load ignores stale responses (dash0253)', () => {
  const src = read('pages/admin/owner/OwnerPowers.tsx');
  const loadVisitors = src.slice(
    src.indexOf('const loadVisitors'),
    src.indexOf('// Rows follow the server-gated summary'),
  );

  it('loadVisitors exists and fetches the chosen tenant summary', () => {
    expect(loadVisitors).toContain('/visitors?days=30');
    expect(loadVisitors).toContain('setVisitorTenant(tenantId)');
  });

  it('a sequence ref guards success, error and loading settle', () => {
    // Same shape as pickerSeq in this file: bump per selection
    // (including clearing it), only the latest may write state.
    expect(src).toContain('const visitorsSeq = useRef(0)');
    expect(loadVisitors).toContain('const seq = ++visitorsSeq.current');
    expect(loadVisitors).toMatch(
      /if \(seq !== visitorsSeq\.current\) return;[\s\S]*setVisitors\(/,
    );
    expect(loadVisitors).toMatch(
      /catch[\s\S]*if \(seq !== visitorsSeq\.current\) return;[\s\S]*setVisitorsError\(/,
    );
    expect(loadVisitors).toContain(
      'if (seq === visitorsSeq.current) setVisitorsLoading(false)',
    );
    // The unguarded writes are gone.
    expect(loadVisitors).not.toContain('setVisitors(await ownerFetch');
    expect(loadVisitors).not.toContain('} finally { setVisitorsLoading(false); }');
  });

  it('clearing the selection invalidates an in-flight load', () => {
    // The seq bump must happen before the empty-tenant return, or
    // a late response repopulates the panel after deselection.
    const bump = loadVisitors.indexOf('++visitorsSeq.current');
    const emptyReturn = loadVisitors.indexOf("if (!tenantId)");
    expect(bump).toBeGreaterThan(-1);
    expect(emptyReturn).toBeGreaterThan(bump);
  });
});
