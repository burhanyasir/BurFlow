import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as ownerCore from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * dash0553-dec29 — owner usage list silently cuts at 8 businesses.
 *
 * GET /owner/usage ships items (page) beside total / nearLimit /
 * overLimit over EVERY business (dash1753 fixed the server scan).
 * OwnerPowers requests limit=8 and drops all three counts: with 50
 * businesses and 12 over their chat limit, the platform owner sees
 * the 8 closest rows under "Usage — closest to their limit" and
 * nothing says 42 more businesses exist or that 4 more are already
 * over the limit and their agent has stopped answering. The plan-
 * override power sits on those rows, so the cut hides exactly the
 * businesses needing action.
 *
 * Fix: a shared core note names shown-of-total plus the exact
 * near/over counts the API already ships; complete lists and
 * legacy payloads without usable counts stay silent (no invented
 * totals).
 */
const FRONTEND = join(__dirname, '../../../../../frontend/src');

describe('dash0553-dec29 owner usage coverage note', () => {
  it('names the cut and the exact near/over counts past the page', () => {
    const note = (ownerCore as any).ownerUsageCoverageNote(8, 50, 15, 12);
    expect(note).toContain('8');
    expect(note).toContain('50');
    expect(note).toContain('15');
    expect(note).toContain('12');
    expect(note).toMatch(/over/i);
  });

  it('stays silent when every business is shown', () => {
    expect((ownerCore as any).ownerUsageCoverageNote(8, 8, 2, 1)).toBeNull();
    expect((ownerCore as any).ownerUsageCoverageNote(3, 3, 0, 0)).toBeNull();
  });

  it('never invents counts on a legacy or corrupt payload', () => {
    // No total shipped: the cut cannot be proven, claim nothing.
    expect((ownerCore as any).ownerUsageCoverageNote(8, undefined, 15, 12)).toBeNull();
    expect((ownerCore as any).ownerUsageCoverageNote(8, null, null, null)).toBeNull();
    // Corrupt near/over (over > near, near > total, non-integer):
    // name the proven cut only, no fabricated limit counts.
    const note = (ownerCore as any).ownerUsageCoverageNote(8, 50, 5, 9);
    expect(note).toContain('50');
    expect(note).not.toContain('9');
    expect((ownerCore as any).ownerUsageCoverageNote(8, 50, 99, 1)).not.toContain('99');
    expect((ownerCore as any).ownerUsageCoverageNote(8, 50, 15.5, 12)).not.toContain('15');
  });

  it('zero near/over past the cut still names the cut honestly', () => {
    const note = (ownerCore as any).ownerUsageCoverageNote(8, 50, 0, 0);
    expect(note).toContain('50');
    expect(note).not.toMatch(/over the limit/i);
  });

  it('OwnerPowers consumes total/nearLimit/overLimit and renders the note', () => {
    const src = readFileSync(join(FRONTEND, 'pages/admin/owner/OwnerPowers.tsx'), 'utf8');
    expect(src).toContain('ownerUsageCoverageNote');
    expect(src).toMatch(/nearLimit/);
    expect(src).toMatch(/overLimit/);
    expect(src).toMatch(/\.total/);
  });
});
