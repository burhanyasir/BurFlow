// Run: node --test tests/widget-snippet.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWidgetSnippet } from '../src/lib/widget-snippet.ts';

// P2-2 (sell-gate hunt 2026-12-20): snippets must not hardcode the widget
// colour — a data-primary-color froze it at install time and dashboard
// colour changes never reached the site. The widget fetches the owner's
// colour at runtime; legacy attributes are fallback only.
test('no platform snippet hardcodes a primary colour', () => {
  for (const platform of ['vanilla', 'react', 'wordpress', 'shopify', 'webflow']) {
    const snippet = buildWidgetSnippet(platform, {
      tenantId: 'acme-123abc',
      primaryColor: '#a8244b',
      position: 'right',
    });
    assert.ok(!snippet.includes('data-primary-color'), `${platform} snippet carries data-primary-color`);
    assert.ok(!snippet.includes('primaryColor'), `${platform} snippet carries primaryColor`);
    assert.ok(!snippet.includes('#a8244b'), `${platform} snippet carries the colour value`);
    assert.ok(snippet.includes('acme-123abc'), `${platform} snippet lost the tenant slug`);
  }
});
