import { describe, expect, it } from 'vitest';
import { shouldScanReplaceCompanyName } from '../services/scan-brand-adapter';

/**
 * Brain11 identity provenance: signup seeds widget companyName
 * from the workspace name and the scan only wrote the real site
 * name when it was empty, so "gg" stayed in the widget config.
 * A scan now replaces placeholder-shaped, unevidenced names —
 * never an owner-set name or a short brand the site carries.
 */
const WAG_CRAWL = 'WagBreeze Australia — pet summer essentials. Dog Cooling Vest.';
const HP_CRAWL = 'HP Store — HP laptops and printers.';

describe('brain11: scan company-name provenance', () => {
  it('workspace placeholder "gg" is replaced by the scanned name', () => {
    expect(shouldScanReplaceCompanyName('gg', 'WagBreeze Australia', WAG_CRAWL)).toBe(true);
  });
  it('auto-generated names are replaced', () => {
    expect(shouldScanReplaceCompanyName("Burhan's Organization", 'WagBreeze', WAG_CRAWL)).toBe(true);
    expect(shouldScanReplaceCompanyName('My Company', 'WagBreeze', WAG_CRAWL)).toBe(true);
    expect(shouldScanReplaceCompanyName('gg-371d34', 'WagBreeze', WAG_CRAWL)).toBe(true);
    expect(shouldScanReplaceCompanyName('', 'WagBreeze', WAG_CRAWL)).toBe(true);
    expect(shouldScanReplaceCompanyName(undefined, 'WagBreeze', WAG_CRAWL)).toBe(true);
  });
  it('owner-set real name is never overwritten by a scan', () => {
    expect(shouldScanReplaceCompanyName('Kurta Co', 'Something Else', WAG_CRAWL)).toBe(false);
    expect(shouldScanReplaceCompanyName('WagBreeze', 'WagBreeze Australia', WAG_CRAWL)).toBe(false);
  });
  it('short evidenced brand is kept', () => {
    expect(shouldScanReplaceCompanyName('HP', 'HP Store', HP_CRAWL)).toBe(false);
  });
  it('no scanned name, no change', () => {
    expect(shouldScanReplaceCompanyName('gg', '', WAG_CRAWL)).toBe(false);
    expect(shouldScanReplaceCompanyName('gg', undefined, WAG_CRAWL)).toBe(false);
    expect(shouldScanReplaceCompanyName('WagBreeze', 'wagbreeze', WAG_CRAWL)).toBe(false);
  });
});
