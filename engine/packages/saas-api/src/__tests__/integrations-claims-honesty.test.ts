import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Claims honesty (P0 #21/#22): BurFlow has no native HubSpot/Salesforce/
 * Zapier/Intercom/Calendly/Shopify integration, no in-chat add-to-cart /
 * checkout / order-status, booking is a request the team confirms with
 * email reminders only for confirmed bookings with consent (no SMS),
 * and WhatsApp is operator-configured for a
 * single tenant. Public copy and evaluator baseResponses must not claim
 * otherwise. Honest negations ("no native X") are fine; the banned strings
 * below are the exact false claims that used to ship.
 */
const ROOT = join(__dirname, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const PUBLIC_FILES = [
  'frontend/src/pages/integrations/IntegrationsHub.tsx',
  'frontend/src/pages/integrations/IntegrationArticle.tsx',
  'frontend/src/pages/docs/IntegrationsPage.tsx',
  'frontend/src/pages/guides/DefinitiveGuide.tsx',
  'frontend/src/pages/comparison/ComparisonArticle.tsx',
  'frontend/src/pages/demo/DemoPage.tsx',
  'frontend/src/config/pricing.config.ts',
  'frontend/src/config/landing-content.ts',
  'frontend/src/pages/admin/settings/SettingsPage.tsx',
  'frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx',
  'engine/packages/conversation-evaluator/src/conversation-scripts.ts',
  'engine/packages/conversation-orchestrator/src/conversation-personality.ts',
];

const BANNED_CLAIMS = [
  'Click "Connect HubSpot"',
  'Settings → Integrations',
  'Settings \\u2192 Integrations',
  'Search for "BurFlow" in Zapier',
  '5,000+ apps',
  'We have a Zapier integration',
  'connect via the native Shopify app',
  'install our Shopify app',
  'integrates directly with Shopify',
  'via the Shopify Admin API',
  'Built-in calendar integration',
  'Calendly URL',
  'Embed Calendly booking',
  'Daily summary of conversation activity',
  'automated reminders via SMS',
  'SMS reminders can go live',
  'We have a native Confluence integration',
  'integrate with OpenTable',
  'integrate natively with Toast',
  'order status inquiries, product questions, size recommendations, return processing',
  'pulls tracking data automatically',
  'conversation.created',
  'escalation.created',
  'feedback.received',
];

describe('integrations/booking/commerce claims honesty', () => {
  it('public copy and evaluator scripts contain no false integration claims', () => {
    for (const file of PUBLIC_FILES) {
      const text = read(file);
      for (const claim of BANNED_CLAIMS) {
        expect(text, `${file} must not claim: ${claim}`).not.toContain(claim);
      }
    }
  });

  it('integrations pages label the webhook route honestly', () => {
    const hub = read('frontend/src/pages/integrations/IntegrationsHub.tsx');
    expect(hub).toContain('via webhook');
    expect(hub).toContain('no native HubSpot');
    const article = read('frontend/src/pages/integrations/IntegrationArticle.tsx');
    expect(article).toContain('lead.captured');
    expect(article).toContain('Email reminders are sent automatically');
    expect(article).toContain('no SMS reminders');
  });
});
