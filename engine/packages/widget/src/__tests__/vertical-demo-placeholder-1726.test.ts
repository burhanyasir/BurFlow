// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// DEMO tenants (1726): placeholder rotation must be vertical-correct
// for every business type Burhan named, not just SaaS/clinic/store.
let widget: ChatWidget | undefined;
afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  window.localStorage.clear();
});

const CASES = [
  { name: 'DEMO dentist', profile: { businessType: 'dental clinic' }, want: /services|appointment|hours|insurance/i, forbid: /delivery|return policy|demo|menu|courses|listings/i },
  { name: 'DEMO consultant', profile: { businessType: 'consulting' }, want: /consultation|services|pricing|quote/i, forbid: /delivery|return policy|demo|menu|courses|listings|integrations/i },
  { name: 'DEMO SaaS', profile: { businessType: 'saas' }, want: /pricing or plans/i, forbid: /delivery|return policy|appointment|menu/i },
  { name: 'DEMO ecommerce pet', profile: { businessType: 'ecommerce', industry: 'pet supplies' }, want: /product|delivery|return|stock/i, forbid: /demo|appointment|menu|courses/i },
  { name: 'DEMO restaurant', profile: { businessType: 'restaurant' }, want: /menu|reservation|table|hours/i, forbid: /demo|return policy|appointment|courses|listings|products do you offer/i },
  { name: 'DEMO clinic', profile: { businessType: 'clinic' }, want: /services|appointment|hours|insurance/i, forbid: /delivery|return policy|demo|menu/i },
  { name: 'DEMO education', profile: { businessType: 'education' }, want: /course|fees|admission|counselling/i, forbid: /demo|delivery|return policy|menu|listings|products do you offer/i },
  { name: 'DEMO real estate', profile: { businessType: 'real estate' }, want: /propert|listing|viewing|rent/i, forbid: /demo|delivery|return policy|menu|courses|products do you offer/i },
] as const;

describe('DEMO placeholder per vertical 1726', () => {
  for (const c of CASES) {
    it(`${c.name} placeholder`, () => {
      widget = new ChatWidget({ apiUrl: 'http://test', greeting: 'Hi!', businessProfile: c.profile as any });
      widget.mount();
      widget.toggle();
      const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
      const rotation: string[] = (widget as any).placeholders;
      console.log(`[${c.name}] placeholders=${rotation.join(' | ')}`);
      expect(input.placeholder).toMatch(c.want);
      expect(rotation.length).toBeGreaterThanOrEqual(3);
      // Whole rotation, not just the first frame: the leak was in
      // later frames ("Book a demo..." on a restaurant).
      for (const ph of rotation) expect(ph).not.toMatch(c.forbid);
    });
  }
});
