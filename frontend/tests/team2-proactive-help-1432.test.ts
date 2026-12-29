// Run: node --test tests/team2-proactive-help-1432.test.ts   (from frontend/)
//
// Team 2 2026-12-24 14:32 PKT — visitor/bought audit, next gap.
// The visitor-funnel API returns proactive help-prompt results
// (shown / clicked / dismissed + A/B variants + leading variant)
// for every business kind, but VisitorInsights never rendered
// them: the owner could not see whether BurFlow's pop-up prompts
// help or annoy visitors. Reproduces below before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proactiveHelpSummary } from '../src/lib/visitor-insights-core.ts';

const proactive = {
  shown: 40,
  clicked: 6,
  dismissed: 10,
  clickRatePct: 15,
  variants: [
    { variant: 'a' as const, shown: 20, clicked: 2, dismissed: 7, clickRatePct: 10, dismissRatePct: 35 },
    { variant: 'b' as const, shown: 20, clicked: 4, dismissed: 3, clickRatePct: 20, dismissRatePct: 15 },
  ],
  leadingVariant: 'b' as const,
  minShownForLeader: 20,
};

test('compact Home shows prompt shown/clicked/dismissed with rates', () => {
  const s = proactiveHelpSummary(proactive, true);
  assert.ok(s, 'summary exists when prompts were shown');
  // dash2053: this fixture carries prompt events only (no distinct
  // visitor counts), so rows label prompts, never visitors.
  assert.deepEqual(s.rows, [
    { label: 'Help prompts shown', value: 40, display: '40' },
    { label: 'Help prompts opened', value: 6, display: '6 · 15%' },
    { label: 'Help prompts dismissed', value: 10, display: '10 · 25%' },
  ]);
  // Compact keeps the totals; the A/B split is a full-report extra.
  assert.equal(s.variantNote, null);
});

test('full report adds the A/B split and the server-named leader only', () => {
  const s = proactiveHelpSummary(proactive, false);
  assert.ok(s);
  assert.match(s.variantNote ?? '', /Version A: 20 shown · 2 opened \(10%\) · 7 dismissed \(35%\)/);
  assert.match(s.variantNote ?? '', /Version B: 20 shown · 4 opened \(20%\) · 3 dismissed \(15%\)/);
  assert.match(s.variantNote ?? '', /Version B is getting more opens so far\./);
});

test('no leader is invented below the server threshold', () => {
  const s = proactiveHelpSummary(
    { ...proactive, leadingVariant: null },
    false,
  );
  assert.ok(s);
  assert.doesNotMatch(s.variantNote ?? '', /getting more opens/);
  assert.match(s.variantNote ?? '', /not enough prompts yet/i);
});

test('nothing recorded renders nothing, never fake zero prompts', () => {
  assert.equal(proactiveHelpSummary(undefined, true), null);
  assert.equal(proactiveHelpSummary(null, false), null);
  assert.equal(
    proactiveHelpSummary(
      { shown: 0, clicked: 0, dismissed: 0, clickRatePct: null, variants: [], leadingVariant: null },
      true,
    ),
    null,
  );
});

test('labels are kind-neutral: no buy/book/demo wording leaks to any type', () => {
  const s = proactiveHelpSummary(proactive, false);
  const text = [...(s?.rows.map((r) => r.label) ?? []), s?.variantNote ?? ''].join(' ');
  assert.doesNotMatch(text, /buy|cart|checkout|book|demo|order/i);
});

test('VisitorInsights wires it on compact, full and zero-visits branches', () => {
  const src = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(src.includes('proactiveHelpSummary'), 'panel uses the shared summary helper');
  assert.ok(src.includes('Help prompts'), 'section heading renders');
  assert.ok(
    (src.match(/\{proactive && \(/g) || []).length >= 2,
    'prompts also show when recorded but no visits counted yet',
  );
});
