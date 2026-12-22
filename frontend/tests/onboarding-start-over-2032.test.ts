// Run: node --test tests/onboarding-start-over-2032.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Button audit (dash2032, Set up page — the nav page after Results):
// "Start Over" only jumped to step 1 (goToStep(1)) and kept every
// completed tick, knowledge entry, embed token and verified flag, so
// an owner who clicked it to start fresh walked the steps again on
// stale state and gates passed on the old setup. The button must do
// what its label says: confirm, then reset the local onboarding
// progress (resetOnboarding — the same reset Step 9 uses). Server
// data (workspace, imported knowledge) is not deleted, and the
// confirmation must say so.
const page = readFileSync(
  new URL('../src/pages/admin/onboarding/OnboardingPage.tsx', import.meta.url),
  'utf8',
);

test('Start Over resets onboarding progress instead of only jumping to step 1', () => {
  assert.ok(!page.includes('onClick={() => state.goToStep(1)}'),
    'Start Over must not be a bare goToStep(1)');
  assert.match(page, /Start Over/);
  assert.match(page, /state\.resetOnboarding\(\)/);
});

test('Start Over confirms first and is honest that server data stays', () => {
  assert.match(page, /window\.confirm\(/);
  assert.match(page, /not deleted|stays|remain/i);
});
