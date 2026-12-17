import { describe, it, expect } from 'vitest';
import { composeResponse } from '../orchestrator/response-composer';
import { createInitialState } from '../orchestrator/state-manager';
import { DEFAULT_TENANT_POLICY } from '../orchestrator/types';
import { canonicalWidgetSurface } from '../routes/widget';
import { explicitBusinessType, applyBrandAdaptation } from '../services/scan-brand-adapter';

// Batch U: discount-decline grammar truncation ("is the available"),
// salon chips served from stored widget config, stale starters
// surviving a rescan type change.

function compose(text: string): string {
  const state = createInitialState('s-u', 't-u', DEFAULT_TENANT_POLICY);
  return composeResponse(text, state, '').text;
}

describe('superlative scrub keeps grammar', () => {
  it('discount decline keeps "best available"', () => {
    const out = compose(
      "I don't have a discount code listed right now, so I can't offer one that isn't real. "
      + 'Any current sale price on the product page is the best available.');
    expect(out).toContain('is the best available');
    expect(out).not.toContain('is the available');
  });
  it('marketing superlatives still strip, verb "leading" stays', () => {
    expect(compose('We are the best platform.')).not.toMatch(/\bbest\b/);
    expect(compose('We are the #1 platform.')).toContain('the platform');
    expect(compose('This is leading to better outcomes.')).toContain('leading');
    expect(compose('Our best sellers are listed below.')).toContain('best sellers');
  });
});

const WAG_KB = 'Dog cooling vest A$59.95. Cat water fountain A$49.95. '
  + 'Add to cart. Free shipping Australia-wide. Returns within 30 days.';

describe('canonical widget surface', () => {
  it('conflicting aliases collapse to one type; salon starters filtered', () => {
    const surface = canonicalWidgetSurface({
      businessProfile: {
        business_type: 'ecommerce', businessType: 'salon',
        domain: 'wagbreeze-au.myshopify.com',
      },
      starterOptions: ['Book an appointment', 'View services', 'Get a quote'],
      suggestedActions: [{ label: 'Book an appointment', payload: 'Book an appointment' }],
    }, WAG_KB);
    expect(surface.businessProfile.businessType).toBe('pet');
    expect(surface.businessProfile.business_type).toBe('pet');
    expect(surface.starterOptions.join(' '))
      .not.toMatch(/appointment|view services|get a quote/i);
    expect(surface.starterOptions.length).toBeGreaterThanOrEqual(2);
    expect(surface.suggestedActions).toHaveLength(0);
  });
  it('homepage ecommerce+SaaS serves SaaS type, no store starters', () => {
    const surface = canonicalWidgetSurface({
      businessProfile: { business_type: 'ecommerce', industry: 'SaaS' },
      starterOptions: ['Shipping & delivery', 'Returns & exchange'],
    }, 'Free $0 Starter $29 Pro $49 Advanced $99 per month. Dashboard integrations api.');
    expect(surface.businessProfile.business_type).toBe('saas');
    expect(surface.starterOptions.join(' ')).not.toMatch(/shipping|returns/i);
  });
});

describe('scan adapter type precedence and stale starters', () => {
  it('explicit type reads business_type before businessType', () => {
    expect(explicitBusinessType({ business_type: 'ecommerce', businessType: 'salon' }))
      .toBe('ecommerce');
  });
  it('rescan type change replaces stale salon starters', async () => {
    let stored: any = {
      starterOptions: ['Book an appointment', 'What services do you offer?'],
      businessProfile: { businessType: 'salon', business_type: 'salon', _businessTypeSource: 'scan' },
    };
    const repo: any = {
      get: () => stored,
      upsert: (_id: string, data: any) => { stored = { ...stored, ...data }; return stored; },
    };
    const docs: any = [{
      content: 'Pet store. Dog harness and dog vest. Cat food and cat fountain. '
        + 'Puppy and kitten supplies. Add to cart. Free shipping.',
      title: 'WagBreeze',
      metadata: { sourceUrl: 'https://wagbreeze-au.myshopify.com/' },
    }];
    await applyBrandAdaptation('t-u', docs, repo);
    expect(stored.businessProfile.business_type).toBe('pet');
    expect(stored.businessProfile.businessType).toBe('pet');
    expect(stored.starterOptions.join(' ')).not.toMatch(/appointment|services do you offer/i);
  });
});
