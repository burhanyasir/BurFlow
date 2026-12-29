// Run: node --test tests/dash1953-proactive-rate-honesty.test.ts   (from frontend/)
// dash1953 frontend twin: pctLabel treated an explicit server null
// as "no server value" (`??` fallback) and recomputed a capped
// 100%, so even a server that refuses the rate would still render
// one; the dismissed row never had a server rate at all and always
// capped. Counts stay, the fabricated percent goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proactiveHelpSummary } from '../src/lib/visitor-insights-core.ts';

test('server null rate is honoured, not recomputed as capped 100%', () => {
  const summary = proactiveHelpSummary(
    { shown: 2, clicked: 3, dismissed: 3, clickRatePct: null, dismissRatePct: null } as any,
    false,
  );
  assert.ok(summary);
  assert.equal(summary.rows[1].display, '3');
  assert.equal(summary.rows[2].display, '3');
});

test('legacy payload without server rates still never caps past shown', () => {
  const summary = proactiveHelpSummary(
    { shown: 2, clicked: 3, dismissed: 3 },
    false,
  );
  assert.ok(summary);
  assert.equal(summary.rows[1].display, '3');
  assert.equal(summary.rows[2].display, '3');
});

test('ordinary rates still render', () => {
  const summary = proactiveHelpSummary(
    { shown: 4, clicked: 1, dismissed: 2, clickRatePct: 25, dismissRatePct: 50 } as any,
    false,
  );
  assert.ok(summary);
  assert.equal(summary.rows[1].display, '1 · 25%');
  assert.equal(summary.rows[2].display, '2 · 50%');
});

test('variant note omits a refused rate but keeps counts', () => {
  const summary = proactiveHelpSummary(
    {
      shown: 60, clicked: 46, dismissed: 31, clickRatePct: null, dismissRatePct: null,
      variants: [
        { variant: 'a', shown: 30, clicked: 31, dismissed: 31, clickRatePct: null, dismissRatePct: null },
        { variant: 'b', shown: 30, clicked: 15, dismissed: 0, clickRatePct: 50, dismissRatePct: 0 },
      ],
      leadingVariant: null,
    } as any,
    false,
  );
  assert.ok(summary);
  assert.ok(summary.variantNote);
  assert.match(summary.variantNote, /Version A: 30 shown · 31 opened · 31 dismissed/);
  assert.doesNotMatch(summary.variantNote, /100%/);
  assert.match(summary.variantNote, /Version B: 30 shown · 15 opened \(50%\)/);
});
