import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  mergeOwnerPickerTenants,
  ownerTenantsQuery,
} from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * dash2253 — OwnerPowers tenant pickers were capped/filtered.
 * The panel passed its business list (newest 100, or whatever the
 * main list's search/filter/sort narrowed it to) straight into
 * OwnerPowers, whose visitor picker claims "See any business's
 * visitors" and whose unmatched-payment picker decides where real
 * money lands. Past 100 businesses — or with a main-list filter
 * applied — an older business was simply absent from both selects:
 * its visitor behaviour (how many, page from/to, time, add-to-cart,
 * bought) unreachable here, and its payment unresolvable to it.
 * GET /owner/tenants already scans every tenant for ?search=
 * (dash1753) and the main list + manual billing already use it
 * (dash1453/dash1253); OwnerPowers was the remaining surface.
 * It now runs its own server search, names the 100-row cut against
 * the shipped total, treats a failed search as incomplete (never
 * "no businesses"), and keeps an already-chosen business in the
 * options when a later search narrows past it.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (p: string) => readFileSync(join(FRONTEND, p), 'utf8');

describe('OwnerPowers tenant pickers search the server (dash2253)', () => {
  it('picker query is the server search over every tenant, capped page named', () => {
    expect(ownerTenantsQuery({ search: '  wag breeze ' }))
      .toBe('/tenants?limit=100&search=wag%20breeze');
    expect(ownerTenantsQuery({})).toBe('/tenants?limit=100');
  });

  it('a chosen business survives a search that narrows past it', () => {
    const options = [{ id: 't-new', name: 'New Shop' }];
    const merged = mergeOwnerPickerTenants(options, [
      { id: 't-old', name: 'Old Shop' },
      { id: 't-new', name: 'New Shop (stale name)' },
      { id: '', name: 'Nobody' },
    ]);
    // Selected-but-filtered-out stays selectable; a business already
    // in the fresh options is never duplicated or renamed stale.
    expect(merged).toEqual([
      { id: 't-new', name: 'New Shop' },
      { id: 't-old', name: 'Old Shop' },
    ]);
    expect(mergeOwnerPickerTenants([], [])).toEqual([]);
    expect(mergeOwnerPickerTenants(options, [])).toEqual(options);
  });

  it('OwnerPowers owns the search instead of inheriting the capped list', () => {
    const src = read('pages/admin/owner/OwnerPowers.tsx');
    // Own server search (debounced, stale-response guarded), not the
    // parent list prop.
    expect(src).toContain('ownerTenantsQuery({ search: term })');
    expect(src).toContain('pickerSeq');
    expect(src).not.toContain('tenants: { id: string; name: string }[]');
    // Both pickers render the searched options.
    expect(src.match(/pickerOptions\.map/g)).toHaveLength(2);
    expect(src).not.toContain('{tenants.map');
    // The 100-row cut is named against the shipped total, a failed
    // search reads incomplete (not empty), and an empty result says
    // every business was searched.
    expect(src).toContain('manualBillingTenantCoverageNote(');
    expect(src).toContain('may be incomplete');
    expect(src).toContain('every business was searched');
    // Search box is labelled for assistive tech.
    expect(src).toContain('owner-powers-tenant-search');
  });

  it('parent no longer feeds its filtered list into OwnerPowers', () => {
    const panel = read('pages/admin/owner/OwnerAdminPanel.tsx');
    // dash2353 seeds the pickers with the UNFILTERED chart list
    // (identical to the pickers' own mount query) to skip a
    // duplicate fetch — still never the filtered main list.
    expect(panel).toContain('initialTenants={chartOk ? { tenants: chartTenants, total: chartTotal } : null}');
    expect(panel).not.toContain('<OwnerPowers tenants=');
    expect(panel).not.toContain('initialTenants={tenants');
  });
});
