import { describe, it, expect } from 'vitest';
import { resolveHideBranding, publicWidgetConfig } from '../routes/widget';

// P1-3 (frontend-public hunt 2026-12-19): Advanced sells white-label
// ("remove all BurFlow branding") but hideBranding never reached the
// widget. The gate: stored opt-in AND white-label tier (own plan or
// agency parent's plan). Any admin can set the stored flag, so the
// plan check is what keeps attribution on Free/Starter/Pro.
describe('resolveHideBranding', () => {
  const optedIn = { whiteLabelBranding: { hideBranding: true } };

  it('hides for Advanced/enterprise tenants that opted in', () => {
    expect(resolveHideBranding({ plan: 'advanced', ...optedIn })).toBe(true);
    expect(resolveHideBranding({ plan: 'enterprise', ...optedIn })).toBe(true);
  });

  it('never hides for non-white-label plans, even if the flag was set', () => {
    for (const plan of ['free', 'starter', 'pro', 'professional']) {
      expect(resolveHideBranding({ plan, ...optedIn })).toBe(false);
    }
  });

  it('does not hide Advanced tenants that did not opt in', () => {
    expect(resolveHideBranding({ plan: 'advanced' })).toBe(false);
    expect(resolveHideBranding({ plan: 'advanced', whiteLabelBranding: { hideBranding: false } })).toBe(false);
    expect(resolveHideBranding({ plan: 'advanced', whiteLabelBranding: {} })).toBe(false);
  });

  it('hides agency client workspaces whose parent agency is Advanced', () => {
    expect(resolveHideBranding({ plan: 'free', ...optedIn }, { plan: 'advanced' })).toBe(true);
    expect(resolveHideBranding({ plan: 'free', ...optedIn }, { plan: 'pro' })).toBe(false);
    expect(resolveHideBranding({ plan: 'free' }, { plan: 'advanced' })).toBe(false);
  });

  it('fails closed on missing/garbage tenant data', () => {
    expect(resolveHideBranding(null)).toBe(false);
    expect(resolveHideBranding(undefined)).toBe(false);
    expect(resolveHideBranding({})).toBe(false);
    expect(resolveHideBranding({ plan: 'advanced', whiteLabelBranding: { hideBranding: 'yes' } })).toBe(false);
  });
});

describe('publicWidgetConfig hideBranding', () => {
  it('always carries an explicit boolean so config polls can un-hide', () => {
    expect((publicWidgetConfig({}) as any).hideBranding).toBe(false);
    expect((publicWidgetConfig({}, true) as any).hideBranding).toBe(true);
    expect((publicWidgetConfig({}, false) as any).hideBranding).toBe(false);
  });
});
